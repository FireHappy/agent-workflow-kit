#!/usr/bin/env python3
"""awf sync-projects — 把工会（全局项目索引）项目列表同步到各客户端。

工会的唯一来源（source of truth）: ``~/.agents/projects.tsv``。
这里只新增各客户端缺失的项目，不删除客户端已有项目，不改工会本身。

同步对象:
  * DSH      — 优先调运行中的 DSH Web 的 ``workspace/create`` RPC；
                DSH 未运行时原子更新 ``~/.dsh/storages/workspace.json``。
  * OpenCode — 调本地 OpenCode API 的 project/session 接口；项目不存在时
                用临时 session 触发建项目，随后立即删除临时 session。
  * Codex    — 当前 Codex 桌面项目列表读 ``~/.codex/state_5.sqlite`` 的
               ``projects`` + ``project_roots``（旧 ``.codex-global-state.json``
               也兼容补齐）；另在 ``config.toml`` 追加信任条目
               ``[projects."<path>"]``。
  * Claude Code — 在 ``~/.claude.json`` 的 ``projects`` 映射中补缺失目录，
               并确保 ``~/.claude/projects/<编码路径>`` 目录存在。

只做项目登记同步：不改工会文件位置/列/格式，也不改各客户端其它数据。
"""
from __future__ import annotations

import argparse
import importlib.machinery
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import types
import urllib.parse
import uuid
from datetime import datetime, timezone
from pathlib import Path

CLIENTS = ("dsh", "opencode", "codex", "claude")


class SyncError(RuntimeError):
    pass


def _norm(path: str) -> str:
    return os.path.normcase(os.path.realpath(os.path.expanduser(str(path).strip())))


def agents_home() -> Path:
    return Path(os.environ.get("DSH_AGENTS_HOME") or (Path.home() / ".agents"))


def registry_file() -> Path:
    return agents_home() / "projects.tsv"


def read_union():
    """读取工会的 projects.tsv；返回 (projects, warnings)。

    projects 是规范化绝对路径列表（去重、只保留存在的目录）。
    """
    path = registry_file()
    if not path.is_file():
        raise SyncError(f"工会不存在或未登记任何项目：{path}")
    projects = []
    warnings = []
    seen = set()
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = [part.strip() for part in line.split("|")]
        if len(parts) < 3 or not parts[0] or not parts[2]:
            warnings.append(f"projects.tsv:{lineno}: 无法解析，已跳过")
            continue
        where = os.path.expanduser(parts[2])
        if not os.path.isabs(where):
            warnings.append(f"projects.tsv:{lineno}: 路径不是绝对路径，已跳过：{parts[2]}")
            continue
        if not os.path.isdir(where):
            warnings.append(f"projects.tsv:{lineno}: 目录不存在，已跳过：{parts[2]}")
            continue
        canonical = _norm(where)
        if canonical in seen:
            continue
        seen.add(canonical)
        projects.append(canonical)
    return projects, warnings


def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        try:
            os.chmod(tmp, path.stat().st_mode & 0o777)
        except OSError:
            pass
        os.replace(tmp, path)
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass


def _load_peer_module():
    """加载同技能库里的 awf-peer（只为复用 DSH Web 认证/RPC/端口发现）。"""
    here = Path(__file__).resolve()
    candidate = here.parents[2] / "agent-dispatch" / "scripts" / "awf-peer"
    if not candidate.is_file():
        return None
    name = "awf_peer_for_project_sync"
    module = types.ModuleType(name)
    module.__file__ = str(candidate)
    loader = importlib.machinery.SourceFileLoader(name, str(candidate))
    loader.exec_module(module)
    return module


# ------------------------------------------------------------------ DSH

def _dsh_workspace_file() -> Path:
    override = os.environ.get("AWF_DSH_WORKSPACE_FILE")
    if override:
        return Path(os.path.expanduser(override))
    return Path.home() / ".dsh" / "storages" / "workspace.json"


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _sync_dsh_via_rpc(projects, peer):
    api, _rows = peer.dsh_connect()
    added = []
    for path in projects:
        value = api.rpc("workspace/create", {"request": {"path": path}}, timeout=30)
        if isinstance(value, dict) and value.get("created"):
            added.append(path)
    return added


def _sync_dsh_offline(projects):
    store = _dsh_workspace_file()
    if not store.is_file():
        raise SyncError(f"DSH 未运行，且没有工作区存储文件：{store}")
    try:
        data = json.loads(store.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise SyncError(f"无法读取 DSH 工作区存储 {store}：{exc}")
    tables = data.get("tables") if isinstance(data, dict) else None
    workspaces = tables.get("workspaces") if isinstance(tables, dict) else None
    glob = data.get("global") if isinstance(data, dict) else None
    if not isinstance(workspaces, dict) or not isinstance(glob, dict):
        raise SyncError(f"DSH 工作区存储格式不认识：{store}")

    existing = set()
    for item in workspaces.values():
        if isinstance(item, dict) and item.get("path"):
            existing.add(_norm(item["path"]))
    order = glob.get("workspaceIds")
    if not isinstance(order, list):
        order = []
    added = []
    for path in projects:
        if path in existing:
            continue
        ident = str(uuid.uuid4())
        now = _utc_now()
        workspaces[ident] = {
            "path": path,
            "title": os.path.basename(path.rstrip(os.sep)) or path,
            "sessionIds": [],
            "createdAt": now,
            "updatedAt": now,
        }
        added.append(ident)
        existing.add(path)
    if added:
        glob["workspaceIds"] = added[::-1] + order
        glob["initialized"] = True
        _atomic_write_text(store, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    return added


def sync_dsh(projects):
    result = {"client": "dsh", "added": 0, "added_paths": [], "errors": [], "warnings": [], "mode": "rpc"}
    try:
        peer = _load_peer_module()
    except Exception as exc:  # noqa: BLE001 - 同步失败不应掩盖并仍可走离线
        peer = None
        result["warnings"].append(f"加载 awf-peer 失败：{exc}")
    if peer is not None:
        try:
            added = _sync_dsh_via_rpc(projects, peer)
            result["added"] = len(added)
            result["added_paths"] = added
            return result
        except Exception as exc:  # noqa: BLE001 - 连接不上就尝试离线文件
            if isinstance(exc, KeyboardInterrupt):
                raise
            result["rpc_error"] = str(exc)
            result["mode"] = "offline"
    try:
        added = _sync_dsh_offline(projects)
    except Exception as exc:  # noqa: BLE001
        # 未安装/未运行/从未创建过存储时安全跳过；存储损坏则仍报 error。
        store = _dsh_workspace_file()
        if not store.is_file():
            result["skipped"] = True
            result["mode"] = "unavailable"
            result["reason"] = "DSH 未运行，且没有工作区存储文件（可能未安装或未使用）"
            result.pop("rpc_error", None)
            return result
        result["errors"].append(str(exc))
        result["mode"] = "unavailable"
        return result
    result["mode"] = "workspace.json"
    result["added"] = len(added)
    result["added_paths"] = added
    return result


# ------------------------------------------------------------------ OpenCode

def opencode_bin():
    return os.environ.get("AWF_OPENCODE_BIN") or shutil.which("opencode")


def _run_opencode_api(method, endpoint, payload=None, timeout=30):
    binary = opencode_bin()
    if not binary:
        raise SyncError("找不到 opencode 命令")
    cmd = [binary, "api", method, endpoint]
    if payload is not None:
        cmd += ["--data", json.dumps(payload, ensure_ascii=False)]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError:
        raise SyncError("找不到 opencode 命令")
    except subprocess.TimeoutExpired:
        raise SyncError(f"opencode api 超时：{method} {endpoint}")
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip().replace("\n", " ")[:240]
        raise SyncError(f"opencode api 失败（{proc.returncode}）：{detail or method + ' ' + endpoint}")
    text = (proc.stdout or "").strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except ValueError:
        # 有些命令可能先打一行日志，再给最终 JSON。
        for candidate in reversed(text.splitlines()):
            candidate = candidate.strip()
            if not candidate:
                continue
            try:
                return json.loads(candidate)
            except ValueError:
                continue
    raise SyncError(f"opencode api 输出不是 JSON：{text[:200]}")


def _opencode_project_paths(value):
    if isinstance(value, dict):
        rows = value.get("data") if isinstance(value.get("data"), list) else None
    else:
        rows = value
    paths = set()
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, dict):
                for key in ("canonical", "directory", "path", "worktree"):
                    if row.get(key):
                        paths.add(_norm(row[key]))
                        break
    return paths


def sync_opencode(projects):
    result = {"client": "opencode", "added": 0, "added_paths": [], "errors": [], "warnings": [], "mode": "api"}
    if not opencode_bin():
        result["skipped"] = True
        result["reason"] = "找不到 opencode 命令"
        return result
    try:
        existing = _opencode_project_paths(_run_opencode_api("get", "/api/project"))
    except Exception as exc:  # noqa: BLE001
        result["skipped"] = True
        result["reason"] = f"OpenCode 未运行或 API 不可用：{exc}"
        return result
    missing = [path for path in projects if path not in existing]
    for path in missing:
        session_id = None
        try:
            value = _run_opencode_api("post", "/api/session", {
                "title": "awf 工会项目登记同步（临时）",
                "location": {"directory": path},
            })
            data = value.get("data") if isinstance(value, dict) else None
            session_id = data.get("id") if isinstance(data, dict) else None
            if not session_id and isinstance(value, dict):
                session_id = value.get("id")
            if not session_id:
                raise SyncError("创建临时 session 没有返回 session id")
            result["added"] += 1
            result["added_paths"].append(path)
        except Exception as exc:  # noqa: BLE001
            result["errors"].append(f"{path}: {exc}")
        finally:
            if session_id:
                try:
                    _run_opencode_api("delete", "/api/session/" + urllib.parse.quote(session_id, safe=""))
                except Exception as exc:  # noqa: BLE001
                    result["warnings"].append(f"临时 session {session_id} 清理失败：{exc}")
    return result


# ------------------------------------------------------------------ Codex

def codex_home() -> Path:
    return Path(os.environ.get("CODEX_HOME") or (Path.home() / ".codex"))


def codex_config_path() -> Path:
    return codex_home() / "config.toml"


def codex_state_path() -> Path:
    override = os.environ.get("AWF_CODEX_GLOBAL_STATE")
    if override:
        return Path(os.path.expanduser(override))
    return codex_home() / ".codex-global-state.json"


def codex_state_db_path() -> Path:
    override = os.environ.get("AWF_CODEX_STATE_DB")
    if override:
        return Path(os.path.expanduser(override))
    return codex_home() / "state_5.sqlite"


def _toml_key_to_path(key: str) -> str:
    key = key.strip()
    try:
        if key.startswith('"'):
            value = json.loads(key)
        elif key.startswith("'") and key.endswith("'"):
            value = key[1:-1]
        else:
            value = key
    except Exception:  # noqa: BLE001
        value = key.strip("\"'")
    return value


_TABLE_RE = re.compile(r'^\s*\[\s*projects\s*\.\s*("(?:\\.|[^"\\])*"|\'[^\']*\'|[^\]\s]+)\s*\]\s*(?:#.*)?$')


def _codex_existing_paths(text: str):
    paths = set()
    for line in text.splitlines():
        match = _TABLE_RE.match(line)
        if match:
            paths.add(_norm(_toml_key_to_path(match.group(1))))
    return paths


def _sync_codex_config(projects):
    """补 config.toml 里的 [projects.<path>] 信任条目。"""
    result = {"added": 0, "added_paths": [], "errors": []}
    config = codex_config_path()
    if not config.is_file():
        return result
    try:
        text = config.read_text(encoding="utf-8")
    except OSError as exc:
        result["errors"].append(f"读取 {config} 失败：{exc}")
        return result
    existing = _codex_existing_paths(text)
    missing = [path for path in projects if path not in existing]
    if not missing:
        return result
    chunks = []
    if text and not text.endswith("\n"):
        text += "\n"
    for path in missing:
        chunks.append(f'\n[projects.{json.dumps(path, ensure_ascii=False)}]\ntrust_level = "trusted"\n')
    try:
        _atomic_write_text(config, text + "".join(chunks))
    except OSError as exc:
        result["errors"].append(f"写入 {config} 失败：{exc}")
        return result
    result["added"] = len(missing)
    result["added_paths"] = missing
    return result


def _sync_codex_state(projects):
    """补 .codex-global-state.json 的 local-projects 与 project-order。"""
    result = {"added": 0, "added_paths": [], "errors": [], "warnings": []}
    state_file = codex_state_path()
    if not state_file.is_file():
        return result
    try:
        data = json.loads(state_file.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        result["errors"].append(f"读取 {state_file} 失败：{exc}")
        return result
    if not isinstance(data, dict):
        result["errors"].append(f"Codex 全局状态格式不认识：{state_file}")
        return result
    local = data.get("local-projects")
    if local is None:
        local = data["local-projects"] = {}
    if not isinstance(local, dict):
        result["errors"].append(f"Codex local-projects 不是对象：{state_file}")
        return result
    order = data.get("project-order")
    if order is None:
        order = data["project-order"] = []
    if not isinstance(order, list):
        result["errors"].append(f"Codex project-order 不是数组：{state_file}")
        return result

    existing = set()
    for item in local.values():
        if isinstance(item, dict):
            for root in item.get("rootPaths") or []:
                existing.add(_norm(root))
    missing = [path for path in projects if path not in existing]
    if not missing:
        return result

    import time
    now_ms = int(time.time() * 1000)
    for path in missing:
        ident = "local-" + uuid.uuid4().hex
        local[ident] = {
            "id": ident,
            "name": os.path.basename(path.rstrip(os.sep)) or path,
            "rootPaths": [path],
            "createdAt": now_ms,
            "updatedAt": now_ms,
        }
        if ident not in order:
            order.append(ident)
    try:
        _atomic_write_text(state_file, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    except OSError as exc:
        result["errors"].append(f"写入 {state_file} 失败：{exc}")
        return result
    result["added"] = len(missing)
    result["added_paths"] = missing
    return result


def _sync_codex_state_db(projects):
    """补当前 Codex 桌面项目列表：state_5.sqlite 的 projects + project_roots。"""
    result = {"added": 0, "added_paths": [], "errors": [], "warnings": []}
    db = codex_state_db_path()
    if not db.is_file():
        return result
    try:
        conn = sqlite3.connect(str(db), timeout=5)
        try:
            conn.execute("PRAGMA busy_timeout=5000")
            has_tables = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('projects','project_roots')"
            ).fetchall()
            if len(has_tables) < 2:
                result["errors"].append(f"Codex 项目表格式不认识（缺 projects/project_roots）：{db}")
                return result
            existing = set()
            for (root,) in conn.execute("SELECT path FROM project_roots"):
                if root:
                    existing.add(_norm(root))
            missing = [path for path in projects if path not in existing]
            if not missing:
                return result
            now_ms = int(time.time() * 1000)
            max_position = conn.execute(
                "SELECT COALESCE(MAX(position), 0) FROM projects"
            ).fetchone()[0]
            with conn:
                for offset, path in enumerate(missing, 1):
                    ident = str(uuid.uuid4())
                    name = os.path.basename(path.rstrip(os.sep)) or path
                    conn.execute(
                        "INSERT INTO projects (id, name, metadata, position, created_at_ms, updated_at_ms)"
                        " VALUES (?, ?, ?, ?, ?, ?)",
                        (ident, name, "{}", max_position + offset, now_ms, now_ms),
                    )
                    conn.execute(
                        "INSERT INTO project_roots (project_id, position, path) VALUES (?, ?, ?)",
                        (ident, 0, path),
                    )
        finally:
            conn.close()
    except sqlite3.Error as exc:
        result["errors"].append(f"读取/写入 Codex 项目表 {db} 失败：{exc}")
        return result
    result["added"] = len(missing)
    result["added_paths"] = missing
    return result


def sync_codex(projects):
    result = {"client": "codex", "added": 0, "added_paths": [], "errors": [], "warnings": []}
    config = codex_config_path()
    state_file = codex_state_path()
    state_db = codex_state_db_path()
    if not config.is_file() and not state_file.is_file() and not state_db.is_file():
        result["skipped"] = True
        result["reason"] = "未找到 Codex 项目配置、项目表或全局状态（可能未安装或未使用）"
        return result
    parts = [
        _sync_codex_config(projects),
        _sync_codex_state_db(projects),
        _sync_codex_state(projects),
    ]
    for part in parts:
        result["errors"].extend(part["errors"])
        result["warnings"].extend(part.get("warnings", []))
    added_paths = []
    for part in parts:
        for path in part["added_paths"]:
            if path not in added_paths:
                added_paths.append(path)
    result["added"] = len(added_paths)
    result["added_paths"] = added_paths
    result["db_added"] = parts[1]["added"]
    result["state_added"] = parts[2]["added"]
    result["config_added"] = parts[0]["added"]
    return result


# ------------------------------------------------------------------ Claude Code

def claude_config_path() -> Path:
    override = os.environ.get("AWF_CLAUDE_CONFIG")
    if override:
        return Path(os.path.expanduser(override))
    return Path.home() / ".claude.json"


def claude_projects_dir() -> Path:
    override = os.environ.get("AWF_CLAUDE_PROJECTS_DIR")
    if override:
        return Path(os.path.expanduser(override))
    return Path.home() / ".claude" / "projects"


def _claude_project_dirname(path: str) -> str:
    """Claude Code 的路径编码：非字母数字/连字符一律换成 '-'。"""
    return re.sub(r"[^A-Za-z0-9-]", "-", path)


def sync_claude(projects):
    """补 Claude Code 的 ~/.claude.json projects 映射与 ~/.claude/projects 目录。"""
    result = {
        "client": "claude", "added": 0, "added_paths": [],
        "errors": [], "warnings": [], "dirs_created": 0,
    }
    config = claude_config_path()
    if not config.is_file():
        result["skipped"] = True
        result["reason"] = "未找到 ~/.claude.json（Claude Code 未安装或未使用）"
        return result
    try:
        data = json.loads(config.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        result["errors"].append(f"读取 {config} 失败：{exc}")
        return result
    if not isinstance(data, dict) or not isinstance(data.get("projects"), dict):
        result["errors"].append(f"Claude 配置格式不认识（缺 projects 映射）：{config}")
        return result
    existing = set(_norm(path) for path in data["projects"])
    missing = [path for path in projects if path not in existing]
    if missing:
        for path in missing:
            data["projects"][path] = {}
        try:
            _atomic_write_text(config, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
        except OSError as exc:
            result["errors"].append(f"写入 {config} 失败：{exc}")
            return result
        result["added"] = len(missing)
        result["added_paths"] = missing
    # Claude Code 按“路径编码目录”存放项目会话；补上空的目录。
    projects_dir = claude_projects_dir()
    try:
        projects_dir.mkdir(parents=True, exist_ok=True)
        for path in projects:
            target = projects_dir / _claude_project_dirname(path)
            if target.is_dir():
                continue
            target.mkdir(parents=True, exist_ok=True)
            result["dirs_created"] += 1
    except OSError as exc:
        result["warnings"].append(f"创建 Claude 项目目录失败：{exc}")
    return result


# ------------------------------------------------------------------ CLI

def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="awf sync-projects",
        description="把工会（全局项目索引）同步登记到 DSH / OpenCode / Codex / Claude Code 的项目列表",
    )
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    parser.add_argument("--only", action="append", choices=CLIENTS,
                        help="只同步指定客户端，可重复：--only dsh --only opencode")
    args = parser.parse_args(argv)
    selected = args.only or list(CLIENTS)

    try:
        projects, warnings = read_union()
    except SyncError as exc:
        print(f"awf sync-projects: {exc}", file=sys.stderr)
        return 1

    result = {
        "registry": str(registry_file()),
        "total": len(projects),
        "warnings": warnings,
        "clients": {},
        "ok": True,
    }
    for client in selected:
        if client == "dsh":
            item = sync_dsh(projects)
        elif client == "opencode":
            item = sync_opencode(projects)
        elif client == "codex":
            item = sync_codex(projects)
        else:
            item = sync_claude(projects)
        result["clients"][client] = item
        if item.get("errors"):
            result["ok"] = False

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"工会 → 客户端项目列表（{len(projects)} 个项目）")
        for client in selected:
            item = result["clients"][client]
            if item.get("skipped"):
                print(f"  {client:<8} 跳过：{item.get('reason', '未安装/不可用')}")
            elif item.get("errors"):
                print(f"  {client:<8} 失败：{'；'.join(item['errors'])[:400]}")
            else:
                mode = item.get("mode")
                suffix = f"（{mode}）" if mode and mode != "api" else ""
                print(f"  {client:<8} +{item.get('added', 0)}{suffix}")
                if item.get("warnings"):
                    for warning in item["warnings"]:
                        print(f"           WARN: {warning}")
        if warnings:
            for warning in warnings:
                print(f"WARN  {warning}")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())

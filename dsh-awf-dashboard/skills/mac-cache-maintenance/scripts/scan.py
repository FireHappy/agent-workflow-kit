#!/usr/bin/env python3
"""Read-only macOS health and cache inventory scanner.

Phase 1 of mac-cache-maintenance: this script NEVER deletes, moves, writes,
or changes permissions. It only reads metadata (and runs read-only system
commands) to produce a report. Cleanup is a separate, human-confirmed step.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

HOME = Path.home()
ONE_GB = 1024 ** 3
ONE_MB = 1024 ** 2


# ---------------------------------------------------------------------------
# Safe, read-only system probes
# ---------------------------------------------------------------------------

def run(cmd: List[str], timeout: float = 8.0) -> str:
    """Run a fixed read-only command; never use shell=True."""
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=timeout,
            check=False,
        )
        return proc.stdout or ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def parse_size(text: str) -> int:
    """Parse values like '10240.00M' / '1.5G' into bytes."""
    m = re.match(r"^\s*([\d.]+)\s*([KMGT]?)", text.strip(), re.I)
    if not m:
        return 0
    value = float(m.group(1))
    unit = m.group(2).upper()
    mult = {"": 1, "K": 1024, "M": 1024 ** 2, "G": 1024 ** 3, "T": 1024 ** 4}[unit]
    return int(value * mult)


def disk_info() -> Dict[str, Any]:
    target = "/System/Volumes/Data"
    if not os.path.exists(target):
        target = "/"
    usage = shutil.disk_usage(target)
    return {
        "target": target,
        "total": usage.total,
        "used": usage.used,
        "free": usage.free,
        "percent_used": round(usage.used / usage.total * 100, 1) if usage.total else 0,
    }


def swap_info() -> Dict[str, Any]:
    out = run(["sysctl", "vm.swapusage"])
    m = re.search(
        r"total\s*=\s*([\d.]+[KMGT]?)\s+used\s*=\s*([\d.]+[KMGT]?)\s+free\s*=\s*([\d.]+[KMGT]?)",
        out,
        re.I,
    )
    if not m:
        return {"total": 0, "used": 0, "free": 0, "used_percent": None}
    total, used, free = (parse_size(x) for x in m.groups())
    return {
        "total": total,
        "used": used,
        "free": free,
        "used_percent": round(used / total * 100, 1) if total else None,
    }


def memory_info() -> Dict[str, Any]:
    total = 0
    out = run(["sysctl", "-n", "hw.memsize"])
    if out.strip().isdigit():
        total = int(out.strip())

    # memory_pressure gives the same headline percentage Activity Monitor uses.
    pressure_pct = None
    mp = run(["memory_pressure"], timeout=6)
    m = re.search(r"System-wide memory free percentage:\s*(\d+)%", mp)
    if m:
        pressure_pct = int(m.group(1))

    swap = swap_info()
    return {
        "total": total,
        "free_percent": pressure_pct,
        "swap": swap,
    }


def top_memory_processes(limit: int = 10) -> List[Dict[str, Any]]:
    # `comm` is truncated when combined with numeric columns in one ps call
    # on macOS, so get full names first, then read stats per PID.
    out = run(["ps", "-Ao", "pid=,comm=", "-m"], timeout=6)
    rows: List[Dict[str, Any]] = []
    for line in out.splitlines():
        m = re.match(r"^\s*(\d+)\s+(.*)$", line)
        if not m:
            continue
        pid, comm = m.groups()
        comm = comm.strip()
        stats = run(["ps", "-p", pid, "-o", "%mem=,%cpu="], timeout=2).strip()
        sm = re.match(r"^([\d.]+)\s+([\d.]+)", stats)
        if not sm:
            continue
        mem, cpu = sm.groups()
        name = os.path.basename(comm) or comm
        rows.append({
            "pid": int(pid),
            "name": name,
            "command": comm,
            "mem_percent": float(mem),
            "cpu_percent": float(cpu),
        })
        if len(rows) >= limit:
            break
    return rows


def running_process_names() -> List[str]:
    out = run(["ps", "-Ao", "comm="], timeout=6)
    names = []
    for line in out.splitlines():
        base = os.path.basename(line.strip()).lower()
        if base:
            names.append(base)
    return names


# ---------------------------------------------------------------------------
# Cache inventory
# ---------------------------------------------------------------------------

@dataclass
class SizeInfo:
    path: str
    size: int = 0
    files: int = 0
    newest_mtime: float = 0.0
    truncated: bool = False
    errors: int = 0

    def as_dict(self) -> Dict[str, Any]:
        return {
            "path": self.path,
            "size": self.size,
            "files": self.files,
            "newest_mtime": self.newest_mtime,
            "truncated": self.truncated,
            "errors": self.errors,
        }


@dataclass
class CacheItem:
    path: str
    label: str
    category: str  # green / yellow / red
    size: int = 0
    files: int = 0
    newest_mtime: float = 0.0
    truncated: bool = False
    running: Optional[bool] = None
    process_hint: str = ""
    note: str = ""
    old_log_bytes: int = 0
    old_log_files: int = 0

    def as_dict(self) -> Dict[str, Any]:
        return {
            "path": self.path,
            "label": self.label,
            "category": self.category,
            "size": self.size,
            "files": self.files,
            "newest_mtime": self.newest_mtime,
            "truncated": self.truncated,
            "running": self.running,
            "process_hint": self.process_hint,
            "note": self.note,
            "old_log_bytes": self.old_log_bytes,
            "old_log_files": self.old_log_files,
        }


# Explicit known-safe / known-review paths. Unknown caches default to yellow.
CACHE_SPECS: List[Dict[str, Any]] = [
    {"path": "Library/Caches/Homebrew", "label": "Homebrew 下载缓存", "category": "green", "processes": ["brew"]},
    {"path": "Library/Caches/pip", "label": "pip 缓存", "category": "green", "processes": ["pip", "python"]},
    {"path": "Library/Caches/CocoaPods", "label": "CocoaPods 缓存", "category": "green", "processes": ["pod"]},
    {"path": "Library/Caches/org.swift.swiftpm", "label": "SwiftPM 缓存", "category": "green", "processes": ["swift"]},
    {"path": "Library/Caches/com.apple.dt.Xcode", "label": "Xcode 缓存", "category": "green", "processes": ["xcode", "swift"]},
    {"path": "Library/Developer/Xcode/DerivedData", "label": "Xcode DerivedData", "category": "green", "processes": ["xcode"]},
    {"path": "Library/Developer/CoreSimulator/Caches", "label": "CoreSimulator 缓存", "category": "green", "processes": ["simulator", "coresimulator"]},
    {"path": ".npm/_cacache", "label": "npm 缓存", "category": "green", "processes": ["node", "npm"]},
    {"path": ".cache/pip", "label": "pip 用户缓存", "category": "green", "processes": ["pip", "python"]},
    {"path": ".gradle/caches", "label": "Gradle 缓存", "category": "green", "processes": ["gradle", "java"]},
    {"path": ".m2/repository", "label": "Maven 本地仓库", "category": "green", "processes": ["maven", "java"]},
    {"path": ".cargo/registry/cache", "label": "Cargo registry 缓存", "category": "green", "processes": ["cargo", "rustc"]},
    {"path": "Library/Caches/ms-playwright", "label": "Playwright 浏览器缓存", "category": "green", "processes": ["playwright", "node"]},
    {"path": "Library/Caches/Cypress", "label": "Cypress 缓存", "category": "green", "processes": ["cypress", "node"]},
]

BROWSER_CACHE_NAMES = (
    "safari", "google/chrome", "microsoft edge", "firefox", "arc", "brave",
)

RED_PATH_PREFIXES = (
    "/System",
    "/Library",
    "/private/var",
    "/usr",
    "/bin",
    "/sbin",
    "/etc",
    "/var",
)


def is_red_path(path: Path) -> bool:
    resolved = str(path.resolve())
    return any(resolved == p or resolved.startswith(p + "/") for p in RED_PATH_PREFIXES)


def measure(path: Path, deadline: float) -> SizeInfo:
    """Recursively sum regular files without following symlinks.

    Stops when the monotonic deadline is reached; the returned size is then a
    lower bound and `truncated` is True.
    """
    info = SizeInfo(path=str(path))
    if not path.exists():
        return info
    stack = [path]
    while stack:
        if time.monotonic() >= deadline:
            info.truncated = True
            break
        current = stack.pop()
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    if time.monotonic() >= deadline:
                        info.truncated = True
                        break
                    try:
                        st = entry.stat(follow_symlinks=False)
                    except OSError:
                        info.errors += 1
                        continue
                    if entry.is_symlink():
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        stack.append(Path(entry.path))
                    elif entry.is_file(follow_symlinks=False):
                        info.size += st.st_size
                        info.files += 1
                        if st.st_mtime > info.newest_mtime:
                            info.newest_mtime = st.st_mtime
        except OSError:
            info.errors += 1
    return info


def measure_old_logs(path: Path, older_than_days: int, deadline: float) -> SizeInfo:
    """Measure files older than N days under a log directory."""
    info = SizeInfo(path=str(path))
    cutoff = time.time() - older_than_days * 86400
    if not path.exists():
        return info
    stack = [path]
    while stack:
        if time.monotonic() >= deadline:
            info.truncated = True
            break
        current = stack.pop()
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    if time.monotonic() >= deadline:
                        info.truncated = True
                        break
                    try:
                        st = entry.stat(follow_symlinks=False)
                    except OSError:
                        info.errors += 1
                        continue
                    if entry.is_symlink():
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        stack.append(Path(entry.path))
                    elif entry.is_file(follow_symlinks=False):
                        if st.st_mtime < cutoff:
                            info.size += st.st_size
                            info.files += 1
                        if st.st_mtime > info.newest_mtime:
                            info.newest_mtime = st.st_mtime
        except OSError:
            info.errors += 1
    return info


def process_running(processes: List[str], running: List[str]) -> Optional[bool]:
    if not processes:
        return None
    hints = [p.lower() for p in processes]
    return any(any(h in name for name in running) for h in hints)


def classify_cache_name(name: str) -> Tuple[str, str]:
    low = name.lower()
    if any(b in low for b in BROWSER_CACHE_NAMES):
        return "yellow", "浏览器缓存（退出浏览器后可清，仍走隔离区）"
    if any(k in low for k in ("homebrew", "pip", "cocoapods", "swiftpm", "xcode", "npm", "yarn", "pnpm", "gradle", "maven", "cargo", "playwright", "cypress")):
        return "green", "开发工具缓存（可再生）"
    if low.startswith("com.apple."):
        return "yellow", "Apple 应用缓存（默认不清）"
    return "yellow", "未知应用缓存（默认不清，需逐个确认）"


def collect_caches(home: Path, deadline: float, running: List[str]) -> Tuple[List[CacheItem], bool]:
    items: List[CacheItem] = []
    global_truncated = False
    covered: List[Path] = []

    # 1) Explicit known paths first (fast, high signal).
    for spec in CACHE_SPECS:
        p = home / spec["path"]
        covered.append(p)
        if not p.exists():
            continue
        per_deadline = min(deadline, time.monotonic() + 4.0)
        info = measure(p, per_deadline)
        item = CacheItem(
            path=str(p),
            label=spec["label"],
            category=spec["category"],
            size=info.size,
            files=info.files,
            newest_mtime=info.newest_mtime,
            truncated=info.truncated,
            running=process_running(spec.get("processes", []), running),
            process_hint=", ".join(spec.get("processes", [])),
            note="仅开发工具缓存；清理前确认对应进程已退出",
        )
        items.append(item)

    # 2) Top-level ~/Library/Caches entries, bounded per directory.
    caches_root = home / "Library/Caches"
    if caches_root.is_dir():
        try:
            children = sorted([p for p in caches_root.iterdir() if p.is_dir()], key=lambda p: p.name.lower())
        except OSError:
            children = []
        for child in children:
            if time.monotonic() >= deadline:
                global_truncated = True
                break
            if any(child == c or c in child.parents for c in covered):
                continue
            per_deadline = min(deadline, time.monotonic() + 2.0)
            info = measure(child, per_deadline)
            category, note = classify_cache_name(child.name)
            hint = ""
            running_state: Optional[bool] = None
            if category == "yellow" and any(b in child.name.lower() for b in BROWSER_CACHE_NAMES):
                hint = "Safari, Google Chrome, Microsoft Edge, Firefox, Arc, Brave"
                running_state = process_running(hint.split(", "), running)
            items.append(CacheItem(
                path=str(child),
                label=child.name,
                category=category,
                size=info.size,
                files=info.files,
                newest_mtime=info.newest_mtime,
                truncated=info.truncated,
                running=running_state,
                process_hint=hint,
                note=note,
            ))

    # 3) Logs older than 30 days (not all logs).
    logs_root = home / "Library/Logs"
    if logs_root.is_dir() and time.monotonic() < deadline:
        per_deadline = min(deadline, time.monotonic() + 5.0)
        info = measure_old_logs(logs_root, 30, per_deadline)
        items.append(CacheItem(
            path=str(logs_root),
            label="30 天前的日志",
            category="green",
            size=info.size,
            files=info.files,
            newest_mtime=info.newest_mtime,
            truncated=info.truncated,
            running=None,
            note="仅统计 30 天前的 .log 类文件；不清理最近日志",
            old_log_bytes=info.size,
            old_log_files=info.files,
        ))

    # 4) Trash (explicit user review; never automatic).
    trash = home / ".Trash"
    if trash.is_dir() and time.monotonic() < deadline:
        per_deadline = min(deadline, time.monotonic() + 3.0)
        info = measure(trash, per_deadline)
        items.append(CacheItem(
            path=str(trash),
            label="废纸篓",
            category="yellow",
            size=info.size,
            files=info.files,
            newest_mtime=info.newest_mtime,
            truncated=info.truncated,
            running=None,
            note="清空废纸篓不可恢复；必须用户逐次确认",
        ))

    items.sort(key=lambda x: (x.category != "green", -x.size))
    return items, global_truncated


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------

def human_size(n: int) -> str:
    if n >= ONE_GB:
        return f"{n / ONE_GB:.2f} GB"
    if n >= ONE_MB:
        return f"{n / ONE_MB:.1f} MB"
    if n >= 1024:
        return f"{n / 1024:.1f} KB"
    return f"{n} B"


def iso_time(ts: float) -> str:
    if not ts:
        return "-"
    return datetime.fromtimestamp(ts).astimezone().strftime("%Y-%m-%d %H:%M")


def build_report(data: Dict[str, Any], top_caches: int = 30) -> str:
    disk = data["system"]["disk"]
    mem = data["system"]["memory"]
    swap = mem["swap"]
    top = data["top_memory"]
    all_caches = [CacheItem(**c) if isinstance(c, dict) else c for c in data["caches"]]
    green = [c for c in all_caches if c.category == "green"]
    yellow = [c for c in all_caches if c.category == "yellow"]
    yellow_slots = max(0, top_caches - len(green))
    caches = green + yellow[:yellow_slots]
    lines: List[str] = []
    lines.append("# Mac 每日体检（只读）")
    lines.append("")
    lines.append(f"生成时间：{data['generated_at']}")
    lines.append("")
    lines.append("## 结论")
    lines.append("")
    if disk["free"] >= 80 * ONE_GB and (disk["percent_used"] or 0) < 85:
        lines.append(f"- 磁盘不紧张：可用 {human_size(disk['free'])}（已用 {disk['percent_used']}%），**不建议为了“流畅”清缓存**。")
    else:
        lines.append(f"- 磁盘偏紧：可用 {human_size(disk['free'])}（已用 {disk['percent_used']}%），可考虑绿类缓存隔离清理。")
    if swap.get("used_percent") is not None and swap["used_percent"] >= 50:
        lines.append(f"- 内存/swap 压力偏高：swap 已用 {swap['used_percent']}%（{human_size(swap['used'])} / {human_size(swap['total'])}）。优先关闭 Top 内存应用或重启，清缓存帮助有限。")
    elif mem.get("free_percent") is not None and mem["free_percent"] < 20:
        lines.append(f"- 内存空闲偏低（{mem['free_percent']}%）：优先看 Top 内存应用，清缓存帮助有限。")
    else:
        lines.append("- 内存压力未明显偏高；继续观察 Top 内存应用即可。")
    if data.get("truncated"):
        lines.append("- 缓存统计因时间预算未全部完成，表格中“≥”表示下限；可单独针对某目录复扫。")
    lines.append("")
    lines.append("## 磁盘与内存")
    lines.append("")
    lines.append("| 项目 | 数值 |")
    lines.append("|------|------|")
    lines.append(f"| 磁盘总量 | {human_size(disk['total'])} |")
    lines.append(f"| 磁盘可用 | {human_size(disk['free'])} |")
    lines.append(f"| 磁盘已用 | {human_size(disk['used'])}（{disk['percent_used']}%） |")
    if mem.get("total"):
        lines.append(f"| 物理内存 | {human_size(mem['total'])} |")
    if mem.get("free_percent") is not None:
        lines.append(f"| 系统空闲内存 | {mem['free_percent']}% |")
    lines.append(f"| Swap 已用 | {human_size(swap.get('used', 0))} / {human_size(swap.get('total', 0))} |")
    lines.append("")
    lines.append("## 内存占用 Top")
    lines.append("")
    if top:
        lines.append("| PID | 进程 | 内存% | CPU% |")
        lines.append("|-----|------|-------|------|")
        for row in top:
            lines.append(f"| {row['pid']} | {row['name']} | {row['mem_percent']:.1f} | {row['cpu_percent']:.1f} |")
        lines.append("")
        lines.append("建议：这些进程由你判断是否关闭；本报告不会杀进程。")
    else:
        lines.append("（未采集到进程信息）")
    lines.append("")
    lines.append("## 缓存候选（按类别与大小）")
    lines.append("")
    if caches:
        if len(caches) < len(all_caches):
            lines.append(f"显示 {len(caches)} / {len(all_caches)} 项（绿类全部 + 黄类按大小前 {max(0, top_caches - len(green))} 项）。")
            lines.append("")
        lines.append("| 类别 | 路径 | 大小 | 文件数 | 最近修改 | 进程在跑 | 说明 |")
        lines.append("|------|------|------|--------|----------|----------|------|")
        for item in caches:
            size = ("≥ " if item.truncated else "") + human_size(item.size)
            run = "是" if item.running is True else ("否" if item.running is False else "未知")
            home_prefix = data.get("home", str(HOME))
            path = item.path.replace(home_prefix, "~", 1) if item.path.startswith(home_prefix) else item.path
            lines.append(f"| {item.category} | {path} | {size} | {item.files} | {iso_time(item.newest_mtime)} | {run} | {item.note} |")
    else:
        lines.append("（未发现可统计的缓存目录）")
    lines.append("")
    lines.append("## 安全说明")
    lines.append("")
    lines.append("- 本报告只读：没有删除、移动、写入任何文件，也没有杀进程。")
    lines.append("- 清理必须在另一个明确确认的步骤里执行；默认只清绿类，且先移动到隔离区（可 restore）。")
    lines.append("- 系统目录、`~/Library/Application Support`、`~/Library/Containers`、钥匙串、邮件/照片等永不进入清理候选。")
    lines.append("")
    return "\n".join(lines)


def collect(home: Optional[Path] = None, budget: float = 45.0, top: int = 10) -> Dict[str, Any]:
    home = Path(home) if home is not None else HOME
    deadline = time.monotonic() + max(1.0, budget)
    running = running_process_names()
    caches, truncated = collect_caches(home, deadline, running)
    truncated = truncated or any(c.truncated for c in caches)
    data: Dict[str, Any] = {
        "generated_at": datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S %Z"),
        "home": str(home),
        "system": {
            "disk": disk_info(),
            "memory": memory_info(),
        },
        "top_memory": top_memory_processes(top),
        "caches": [c.as_dict() for c in caches],
        "truncated": truncated,
    }
    return data


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Read-only macOS health and cache scanner")
    parser.add_argument("--home", default=str(HOME), help="home directory to scan (tests use a temp dir)")
    parser.add_argument("--format", choices=["markdown", "json"], default="markdown")
    parser.add_argument("--time-budget", type=float, default=45.0, help="total scan budget in seconds")
    parser.add_argument("--top", type=int, default=10, help="number of top memory processes")
    parser.add_argument("--top-caches", type=int, default=30, help="max cache rows in markdown report")
    args = parser.parse_args(argv)

    data = collect(home=Path(args.home), budget=args.time_budget, top=args.top)
    if args.format == "json":
        print(json.dumps(data, ensure_ascii=False, indent=2))
    else:
        print(build_report(data, top_caches=args.top_caches))
    return 0


if __name__ == "__main__":
    sys.exit(main())

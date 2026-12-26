// awf-peer — 轻量跨客户端派发 CLI 的结构与端到端测试（模拟 OpenCode / DSH / Codex）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, rmSync, existsSync, readFileSync, realpathSync, symlinkSync, utimesSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const script = join(root, 'skills', 'agent-dispatch', 'scripts', 'awf-peer')
const awfScript = join(root, 'skills', 'agent-workflow-scaffold', 'bin', 'awf')

function runPeer(args, env, cwd) {
  return new Promise((resolve) => {
    const child = spawn('python3', [script, ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function runAwf(args, env, cwd) {
  return new Promise((resolve) => {
    const child = spawn('bash', [awfScript, ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function readCodexDb(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return {
      projects: db.prepare('SELECT * FROM projects ORDER BY position').all(),
      roots: db.prepare('SELECT * FROM project_roots ORDER BY path').all(),
    }
  } finally {
    db.close()
  }
}

async function makeFixture() {
  const base = mkdtempSync(join(tmpdir(), 'awf-peer-test-'))
  const home = join(base, 'home')
  const project = join(base, 'project')
  const bin = join(base, 'bin')
  const stateDir = join(home, '.agents', '.awf-peer')
  mkdirSync(home, { recursive: true })
  mkdirSync(project, { recursive: true })
  mkdirSync(bin, { recursive: true })
  // DEV-263：角色门禁以发起方 cwd 项目的 worker_role 为准。测试 fixture 默认是
  // Manager 项目（可派发）；角色负向用例再改写本文件为 worker / trigger / 未填。
  mkdirSync(join(project, 'agent-workflow'), { recursive: true })
  writeFileSync(join(project, 'agent-workflow', 'project.yaml'), 'worker_role: manager\nrole: test manager\n')

  // fake opencode
  const ocState = join(base, 'opencode-state.json')
  writeFileSync(ocState, JSON.stringify({
    messages: [
      { type: 'user', content: [{ type: 'text', text: 'opencode old task' }], time: { created: 1000 } },
      { type: 'assistant', content: [{ type: 'text', text: 'opencode old reply' }], time: { created: 2000 } },
    ],
  }))
  const fakeOpencode = join(bin, 'opencode')
  writeFileSync(fakeOpencode, `#!/usr/bin/env python3
import json, os, sys, time
state_path = os.environ["FAKE_OC_STATE"]
def load():
    try:
        return json.load(open(state_path))
    except Exception:
        return {"messages": []}
def save(d):
    open(state_path, "w").write(json.dumps(d))
args = sys.argv[1:]
if args[:2] == ["service", "start"]:
    marker = os.environ.get("FAKE_OC_STARTED")
    if marker:
        with open(marker, "a") as fh:
            fh.write("start\\n")
    print("service started")
    sys.exit(0)
if os.environ.get("FAKE_OC_NEEDS_START") == "1":
    marker = os.environ.get("FAKE_OC_STARTED", "")
    if not marker or not os.path.exists(marker):
        sys.exit(3)
if args[:2] == ["api", "get"] and args[2] == "/api/project":
    print(json.dumps(load().get("projects", [])))
    sys.exit(0)
if args[:2] == ["api", "get"] and args[2].split("?")[0] == "/api/session":
    from urllib.parse import urlparse, parse_qs
    st = load()
    q = parse_qs(urlparse(args[2]).query)
    directory = (q.get("directory") or [None])[0]
    rows = st.get("sessions", [])
    if directory:
        rows = [r for r in rows if (r.get("directory") or (r.get("location") or {}).get("directory")) == directory]
    if q.get("archived"):
        want = q["archived"][0] == "true"
        rows = [r for r in rows if bool((r.get("time") or {}).get("archived")) == want]
    limit = int((q.get("limit") or ["100"])[0])
    cursor = (q.get("cursor") or [""])[0]
    start = 0
    if cursor.startswith("idx:"):
        start = int(cursor.split(":", 1)[1])
    page = rows[start:start + limit]
    next_offset = start + limit
    next_cursor = ("idx:" + str(next_offset)) if next_offset < len(rows) else ""
    print(json.dumps({"data": page, "cursor": {"previous": "idx:" + str(start), "next": next_cursor}}))
    sys.exit(0)
if args[:2] == ["api", "get"] and args[2].startswith("/api/experimental/session/") and args[2].endswith("/context/usage"):
    sid = args[2].split("/")[4]
    st = load()
    usage = (st.get("context_usage") or {}).get(sid)
    if not usage:
        sys.exit(2)
    print(json.dumps({"data": {"sessionID": sid, "estimatedTotal": usage.get("estimatedTotal", 0), "window": {"limit": usage.get("limit", 200000)}}}))
    sys.exit(0)
if args[:2] == ["api", "post"] and args[2] == "/api/session":
    data = {}
    if "--data" in args:
        data = json.loads(args[args.index("--data") + 1])
    path = ((data.get("location") or {}).get("directory"))
    st = load()
    await_projects = st.setdefault("projects", [])
    await_sessions = st.setdefault("sync_sessions", [])
    sid = "ses_sync_" + str(len(await_sessions) + 1)
    await_sessions.append({"id": sid, "directory": path})
    st.setdefault("sessions", []).append({
        "id": sid, "title": data.get("title") or "new session", "directory": path,
        "time": {"created": 9000, "updated": 9000},
    })
    if not any(p.get("canonical") == path for p in await_projects):
        await_projects.append({"id": "proj_sync_" + str(len(await_projects) + 1), "canonical": path})
    save(st)
    print(json.dumps({"data": {"id": sid}}))
    sys.exit(0)
if args[:2] == ["api", "delete"] and args[2].startswith("/api/session/"):
    st = load()
    st.setdefault("deleted_sessions", []).append(args[2].rsplit("/", 1)[-1])
    save(st)
    sys.exit(0)
if args[:2] == ["api", "patch"] and args[2].startswith("/api/session/"):
    data = {}
    if "--data" in args:
        data = json.loads(args[args.index("--data") + 1])
    st = load()
    sid = args[2].rsplit("/", 1)[-1]
    st.setdefault("session_titles", {})[sid] = data.get("title")
    for row in st.get("sessions", []):
        if row.get("id") == sid:
            if data.get("title") is not None:
                row["title"] = data.get("title")
            if "archived" in data:
                row.setdefault("time", {})["archived"] = int(time.time() * 1000) if data.get("archived") else 0
    save(st)
    print(json.dumps({"data": {"id": sid, "title": data.get("title")}}))
    sys.exit(0)
if args[:2] == ["session", "list"]:
    st = load()
    title = st.get("session_titles", {}).get("ses_test", "pet-worker OpenCode")
    print(json.dumps([{"id": "ses_test", "title": title, "updated": 3000, "created": 1000, "directory": os.environ["FAKE_PROJECT"]}]))
elif args[:2] == ["api", "post"]:
    data = {}
    if "--data" in args:
        data = json.loads(args[args.index("--data") + 1])
    st = load()
    st.setdefault("callbacks", []).append({"path": args[2], "data": data})
    save(st)
    print(json.dumps({"data": {"id": data.get("id", "msg_reply_ok")}}))
elif args[:2] == ["api", "get"] and args[2] == "/api/session/active":
    print(json.dumps({"data": load().get("active", {})}))
elif args[:2] == ["api", "get"] and "/message?" in args[2]:
    limit = 100
    if "limit=" in args[2]:
        limit = int(args[2].split("limit=")[1].split("&")[0])
    data = load()["messages"][-limit:]
    print(json.dumps({"data": list(reversed(data))}))
elif args[:1] == ["run"]:
    sid = args[args.index("--session") + 1]
    message = args[-1]
    delay = float(os.environ.get("FAKE_OC_RUN_DELAY", "0") or "0")
    if delay:
        time.sleep(delay)
    if os.environ.get("FAKE_OC_RUN_FAIL") == "1":
        print("fake opencode failure", file=sys.stderr)
        sys.exit(1)
    data = load()
    data["messages"].append({"type": "assistant", "id": "msg_reply", "content": [{"type": "text", "text": "opencode reply: " + message}], "time": {"created": int(time.time() * 1000)}})
    save(data)
else:
    sys.exit(2)
`)
  chmodSync(fakeOpencode, 0o755)

  // fake codex CLI
  const fakeCodex = join(bin, 'codex')
  writeFileSync(fakeCodex, `#!/usr/bin/env python3
import json, os, sqlite3, sys, time
args = sys.argv[1:]
if args[:2] == ["exec", "resume"]:
    message = args[-1]
    if "-o" in args:
        out = args[args.index("-o") + 1]
        open(out, "w").write("codex reply: " + message)
    else:
        reply_log = __import__("os").environ.get("FAKE_CODEX_REPLY_LOG")
        if reply_log:
            with open(reply_log, "a") as fh:
                fh.write(args[args.index("--all") + 1] + "\\n" + message + "\\n")
    sys.stdout.write("{}")
    sys.exit(0)
if args[:1] == ["app-server"]:
    def db():
        home = os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex")
        return sqlite3.connect(os.path.join(home, "state_5.sqlite"))
    for line in sys.stdin:
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        rid = msg.get("id")
        if rid is None:
            continue
        method = msg.get("method")
        params = msg.get("params") or {}
        if method == "initialize":
            print(json.dumps({"jsonrpc": "2.0", "id": rid, "result": {"serverInfo": {"name": "fake-codex", "version": "0.1"}}}), flush=True)
        elif method == "thread/name/set":
            try:
                conn = db()
                conn.execute("UPDATE threads SET name = ? WHERE id = ?", (params.get("name"), params.get("threadId")))
                conn.commit()
                conn.close()
                print(json.dumps({"jsonrpc": "2.0", "id": rid, "result": {}}), flush=True)
            except Exception as error:
                print(json.dumps({"jsonrpc": "2.0", "id": rid, "error": {"message": str(error)}}), flush=True)
        elif method == "thread/start":
            sid = "01a2b3c4-0000-7000-8000-" + "%012x" % (int(time.time() * 1000) % (1 << 48))
            cwd = params.get("cwd") or ""
            home = os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex")
            day = os.path.join(home, "sessions", "2026", "12", "26")
            os.makedirs(day, exist_ok=True)
            rollout = os.path.join(day, "rollout-2026-12-26T00-00-00-" + sid + ".jsonl")
            with open(rollout, "w") as fh:
                fh.write(json.dumps({"type": "session_meta", "payload": {"session_id": sid, "id": sid, "cwd": cwd, "runtime_workspace_roots": [cwd], "timestamp": "2026-12-26T00:00:00Z"}}) + "\\n")
                fh.write(json.dumps({"type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "[awf] new thread"}]}}) + "\\n")
            try:
                conn = db()
                conn.execute("INSERT INTO threads (id, name, cwd, archived, rollout_path, updated_at) VALUES (?, ?, ?, 0, ?, ?)", (sid, "", cwd, rollout, int(time.time())))
                conn.commit()
                conn.close()
            except Exception as error:
                print(json.dumps({"jsonrpc": "2.0", "id": rid, "error": {"message": str(error)}}), flush=True)
                continue
            print(json.dumps({"jsonrpc": "2.0", "id": rid, "result": {"thread": {"id": sid}}}), flush=True)
        else:
            print(json.dumps({"jsonrpc": "2.0", "id": rid, "error": {"message": "unsupported method: " + str(method)}}), flush=True)
    sys.exit(0)
if args[:1] == ["archive"]:
    home = os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex")
    conn = sqlite3.connect(os.path.join(home, "state_5.sqlite"))
    conn.execute("UPDATE threads SET archived = 1 WHERE id = ?", (args[1] if len(args) > 1 else "",))
    conn.commit()
    conn.close()
    sys.exit(0)
sys.exit(2)
`)
  chmodSync(fakeCodex, 0o755)

  // fake Claude Code CLI（bg 会话：agents/stop/rm/--bg --name/--bg --resume）
  const fakeClaude = join(bin, 'claude')
  const claudeState = join(base, 'claude-state.json')
  writeFileSync(claudeState, JSON.stringify({ agents: [], calls: [] }))
  writeFileSync(fakeClaude, `#!/usr/bin/env python3
import fcntl, json, os, sys, time, uuid
state_path = os.environ["FAKE_CLAUDE_STATE"]
home = os.environ.get("AWF_CLAUDE_HOME") or os.path.join(os.path.expanduser("~"), ".claude")
# 多个 fake claude 进程（agents 查询与 --bg 写转录）会并发读写同一个 state 文件；
# 整个进程持有排他锁，避免 load/save 互相覆盖导致偶发丢调用记录。
_state_lock = open(state_path + ".lock", "w")
fcntl.flock(_state_lock, fcntl.LOCK_EX)

def load():
    try:
        return json.load(open(state_path))
    except Exception:
        return {"agents": [], "calls": []}

def save(st):
    open(state_path, "w").write(json.dumps(st))

def record_call(args):
    st = load()
    st.setdefault("calls", []).append(args)
    save(st)

def find_path(sid):
    root = os.path.join(home, "projects")
    if not os.path.isdir(root):
        return None
    for name in os.listdir(root):
        path = os.path.join(root, name, sid + ".jsonl")
        if os.path.exists(path):
            return path
    return None

def new_path(sid, cwd):
    root = os.path.join(home, "projects", cwd.strip("/").replace("/", "-") or "root")
    os.makedirs(root, exist_ok=True)
    return os.path.join(root, sid + ".jsonl")

def append(path, rec):
    with open(path, "a") as fh:
        fh.write(json.dumps(rec) + "\\n")

args = sys.argv[1:]
record_call(args)
if args[:1] == ["--version"]:
    print("2.1.358 (Claude Code)")
    sys.exit(0)
if args[:1] == ["agents"]:
    print(json.dumps(load().get("agents", [])))
    sys.exit(0)
if args[:1] == ["stop"]:
    target = args[1] if len(args) > 1 else ""
    st = load()
    for item in st.get("agents", []):
        if item.get("id") == target or item.get("sessionId") == target:
            item["state"] = "stopped"
            item["status"] = None
            item["pid"] = None
    save(st)
    print("stopped " + target)
    sys.exit(0)
if args[:1] == ["rm"]:
    target = args[1] if len(args) > 1 else ""
    st = load()
    st["agents"] = [item for item in st.get("agents", [])
                    if item.get("id") != target and item.get("sessionId") != target]
    save(st)
    print("removed " + target)
    sys.exit(0)
if args[:1] == ["--bg"]:
    resume = None
    name = None
    positional = []
    i = 1
    while i < len(args):
        arg = args[i]
        if arg in ("--resume", "-r"):
            resume = args[i + 1] if i + 1 < len(args) else ""
            i += 2
        elif arg == "--name":
            name = args[i + 1] if i + 1 < len(args) else ""
            i += 2
        elif arg == "--bg":
            i += 1
        elif arg.startswith("-"):
            i += 1
        else:
            positional.append(arg)
            i += 1
    message = positional[-1] if positional else ""
    st = load()
    if not resume:
        sid = str(uuid.uuid4())
        path = new_path(sid, os.getcwd())
        append(path, {"type": "custom-title", "customTitle": name or "", "sessionId": sid, "cwd": os.getcwd()})
        st.setdefault("agents", []).append({
            "id": sid[:8], "sessionId": sid, "name": name or "", "status": "idle",
            "state": "blocked", "pid": None, "cwd": os.getcwd(), "kind": "background",
        })
        save(st)
        print("backgrounded · " + sid[:8] + " · " + (name or ""))
        sys.exit(0)
    path = find_path(resume)
    if not path:
        sys.stderr.write("No conversation found with session ID: " + resume + "\\n")
        sys.exit(1)
    entry = None
    for item in st.get("agents", []):
        if item.get("sessionId") == resume or item.get("id") == resume:
            entry = item
    if entry and entry.get("status") == "busy":
        sys.stderr.write("session is busy\\n")
        sys.exit(1)
    sid = resume
    title = name or (entry or {}).get("name") or ""
    if name:
        append(path, {"type": "custom-title", "customTitle": name, "sessionId": sid, "cwd": os.getcwd()})
    append(path, {"type": "user", "cwd": os.getcwd(), "sessionId": sid,
                  "message": {"role": "user", "content": message},
                  "timestamp": "2026-12-26T01:00:00Z"})
    if "OVERFLOW_TRIGGER" in message and os.environ.get("FAKE_CLAUDE_OVERFLOW_SESSION") == sid:
        append(path, {"type": "assistant", "cwd": os.getcwd(), "sessionId": sid,
                      "isApiErrorMessage": True,
                      "message": {"role": "assistant", "model": "<synthetic>",
                                  "content": [{"type": "text", "text": "API Error: prompt is too long — context length exceeded"}]},
                      "timestamp": "2026-12-26T01:00:01Z"})
    else:
        append(path, {"type": "assistant", "cwd": os.getcwd(), "sessionId": sid,
                      "message": {"role": "assistant", "model": "claude-sonnet-4-5",
                                  "content": [{"type": "text", "text": "claude reply: " + message}],
                                  "usage": {"input_tokens": 200, "cache_read_input_tokens": 100,
                                            "cache_creation_input_tokens": 0, "output_tokens": 10}},
                      "timestamp": "2026-12-26T01:00:01Z"})
    if entry is None:
        entry = {"id": sid[:8], "sessionId": sid, "name": title, "cwd": os.getcwd(),
                 "kind": "background"}
        st.setdefault("agents", []).append(entry)
    entry["name"] = title
    entry["status"] = "idle"
    entry["state"] = "blocked"
    entry["pid"] = None
    save(st)
    print("note: woke session " + sid + " with its saved options (--name, --model).")
    print("backgrounded · " + sid[:8] + " · " + title)
    sys.exit(0)
sys.exit(2)
`)
  chmodSync(fakeClaude, 0o755)

  // 隔离真实机上的 lsof，避免测试里 DSH 端口发现穿透到真实 DSH GUI
  const fakeLsof = join(bin, 'lsof')
  writeFileSync(fakeLsof, '#!/bin/sh\nexit 1\n')
  chmodSync(fakeLsof, 0o755)

  // codex rollout fixture
  const codexHome = join(home, '.codex')
  const rolloutDir = join(codexHome, 'sessions', '2026', '12', '24')
  mkdirSync(rolloutDir, { recursive: true })
  const codexSession = '01a2b3c4-d5e6-7f80-9a0b-1c2d3e4f5a6b'
  const rolloutLines = [
    { type: 'session_meta', payload: { session_id: codexSession, id: codexSession, cwd: project, runtime_workspace_roots: [project], timestamp: '2026-12-24T10:00:00Z' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'pet-worker codex old task' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'codex old reply' }] } },
    { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'codex old reply' } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n'
  writeFileSync(join(rolloutDir, `rollout-2026-12-24T10-00-00-${codexSession}.jsonl`), rolloutLines)
  const codexConfig = join(codexHome, 'config.toml')
  writeFileSync(codexConfig, 'model = "test-model"\n')
  const codexGlobalState = join(codexHome, '.codex-global-state.json')
  writeFileSync(codexGlobalState, JSON.stringify({ 'local-projects': {}, 'project-order': [] }))
  const claudeConfig = join(home, '.claude.json')
  writeFileSync(claudeConfig, JSON.stringify({ projects: { '/sentinel/not-a-path': {} } }))
  const claudeHome = join(home, '.claude')
  const claudeSession = '5c1a0de0-0000-4000-8000-000000000001'
  const claudeProjectDir = join(claudeHome, 'projects', '-fixture-project')
  mkdirSync(claudeProjectDir, { recursive: true })
  const claudeTranscript = join(claudeProjectDir, `${claudeSession}.jsonl`)
  const claudeProjectCwd = realpathSync(project)
  writeFileSync(claudeTranscript, [
    { type: 'user', cwd: claudeProjectCwd, sessionId: claudeSession, message: { role: 'user', content: 'claude old task' }, timestamp: '2026-12-25T10:00:00Z' },
    { type: 'custom-title', customTitle: 'pet-worker claude', sessionId: claudeSession, cwd: claudeProjectCwd },
    { type: 'assistant', cwd: claudeProjectCwd, sessionId: claudeSession, message: { role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: 'claude old reply' }], usage: { input_tokens: 2000, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, output_tokens: 20 } }, timestamp: '2026-12-25T10:00:01Z' },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n')
  const codexStateDb = join(codexHome, 'state_5.sqlite')
  {
    const db = new DatabaseSync(codexStateDb)
    db.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}',
        position INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE project_roots (
        project_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        path TEXT NOT NULL,
        PRIMARY KEY (project_id, position)
      );
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        name TEXT,
        cwd TEXT,
        archived INTEGER NOT NULL DEFAULT 0,
        rollout_path TEXT,
        updated_at INTEGER NOT NULL DEFAULT 0,
        thread_source TEXT
      );
    `)
    db.prepare('INSERT INTO projects (id, name, metadata, position, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run('sentinel-project', 'sentinel', '{}', 1, 1, 1)
    db.prepare('INSERT INTO project_roots (project_id, position, path) VALUES (?, ?, ?)')
      .run('sentinel-project', 0, '/sentinel/not-a-path')
    db.prepare('INSERT INTO threads (id, name, cwd, archived, rollout_path, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(codexSession, null, project, 0,
        join(rolloutDir, `rollout-2026-12-24T10-00-00-${codexSession}.jsonl`), 1700000000)
    db.close()
  }

  // credentials for DSH cookie mint
  const cred = join(base, 'credentials.yaml')
  writeFileSync(cred, 'client-connection/browser-session:\n  secret: ' + Buffer.alloc(32, 7).toString('base64url') + '\n')

  // fake DSH server
  const dshState = {
    running: false,
    polls: 0,
    pending: null,
    messages: [
      { role: 'user', text: 'dsh old task' },
      { role: 'assistant', text: 'dsh old reply' },
    ],
  }
  const dshGate = { needsStart: false, startedPath: join(base, 'dsh-started') }
  const dshServer = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      let method = ''
      try { method = JSON.parse(body).method } catch { /* ignore */ }
      const send = (value) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ result: { ok: true, value } }))
      }
      if (method === 'session/list' && dshGate.needsStart && !existsSync(dshGate.startedPath)) {
        res.writeHead(503, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'starting' }))
        return
      }
      if (method === 'session/list') {
        // DEV-253: 多会话池模式（dshState.pool.sessions）用于项目级 [awf] 复用池测试
        if (dshState.pool) {
          for (const s of dshState.pool.sessions) {
            if (s.running && s.autoReply) {
              s.replyPolls = (s.replyPolls || 0) + 1
              if (s.replyPolls >= 2) {
                s.running = false
                s.messages = (s.messages || []).concat({ role: 'assistant', text: 'auto reply' })
              }
            }
            if (s.running && s.overflowAfterPrompt && !s.overflowed) {
              s.overflowed = true
              s.running = false
              s.messages = (s.messages || []).concat({
                role: 'event',
                event: { type: 'turn/end', data: { reason: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: '400: Input exceeds the context limit' } } },
              })
            }
          }
          return send({
            items: dshState.pool.sessions.map((s) => ({
              sessionId: s.sessionId,
              cwd: s.cwd,
              running: Boolean(s.running),
              updatedAt: s.updatedAt || 0,
              projections: { asOfSeq: (s.messages || []).length, values: { title: s.title } },
            })),
          })
        }
        if (dshState.running) {
          dshState.polls += 1
          if (dshState.polls >= (dshState.finishAfterPolls || 2)) {
            dshState.running = false
            dshState.messages.push({ role: 'assistant', text: 'dsh reply: ' + dshState.pending })
            dshState.pending = null
          }
        }
        return send({
          items: [{
            sessionId: 'session-dsh-1',
            cwd: project,
            running: dshState.running,
            updatedAt: dshState.running ? 5000 : 4000,
            projections: { asOfSeq: dshState.messages.length, values: { title: dshState.title || 'pet-worker DSH' } },
          }],
        })
      }
      if (method === 'session/page') {
        const req = (JSON.parse(body).payload.args || {}).request || {}
        const poolSession = dshState.pool
          ? dshState.pool.sessions.find((s) => s.sessionId === (req.address || {}).sessionId)
          : null
        const pageMessages = dshState.pool ? ((poolSession && poolSession.messages) || []) : dshState.messages
        const through = Number.isInteger(req.throughSeq) ? req.throughSeq : pageMessages.length
        const records = pageMessages.slice(0, through).map((m, index) => ({
          seq: index + 1,
          event: m.event || {
            type: m.role === 'user' ? 'user/message' : 'assistant/message',
            data: { content: [{ type: 'text', text: m.text }] },
          },
        }))
        return send({ records })
      }
      if (method === 'session/prompt') {
        const request = (JSON.parse(body).payload.args || {}).request || {}
        const content = request.content || []
        if (dshState.pool) {
          const target = dshState.pool.sessions.find((s) => s.sessionId === request.sessionId)
          if (!target) {
            res.writeHead(404, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ result: { ok: false, error: { message: 'unknown session' } } }))
            return
          }
          const text = (content[0] && content[0].text) || ''
          target.messages = target.messages || []
          target.messages.push({ role: 'user', text })
          if (!dshState.pool.stayIdleOnPrompt) target.running = true
          dshState.pool.prompts = (dshState.pool.prompts || []).concat({ sessionId: request.sessionId, text })
          return send({})
        }
        dshState.pending = (content[0] && content[0].text) || ''
        dshState.prompts = (dshState.prompts || []).concat({
          sessionId: request.sessionId,
          text: dshState.pending,
        })
        dshState.messages.push({ role: 'user', text: dshState.pending })
        dshState.running = true
        dshState.polls = 0
        return send({})
      }
      if (method === 'session/rename') {
        const request = (JSON.parse(body).payload.args || {}).request || {}
        if (dshState.pool) {
          const target = dshState.pool.sessions.find((s) => s.sessionId === request.sessionId)
          if (target) target.title = request.title
        } else {
          dshState.title = request.title
        }
        dshState.renames = (dshState.renames || []).concat({ sessionId: request.sessionId, title: request.title })
        return send({ title: request.title, seq: 100 })
      }
      if (method === 'session/projections') {
        const request = (JSON.parse(body).payload.args || {}).request || {}
        const target = dshState.pool ? dshState.pool.sessions.find((s) => s.sessionId === request.sessionId) : null
        const pressure = (target && target.contextPressure) || (dshState.contextPressure && dshState.contextPressure[request.sessionId]) || null
        dshState.projectionRequests = (dshState.projectionRequests || []).concat(request.sessionId)
        return send({
          asOfSeq: (target && (target.messages || []).length) || 0,
          values: pressure ? { contextPressure: pressure } : {},
        })
      }
      if (method === 'workspace/archiveSession') {
        const request = (JSON.parse(body).payload.args || {}).request || {}
        const sid = request.sessionId
        const dir = join(home, '.dsh', 'storages')
        mkdirSync(dir, { recursive: true })
        const file = join(dir, 'workspace.json')
        let state = {}
        try { state = JSON.parse(readFileSync(file, 'utf8')) } catch { state = {} }
        const ids = new Set((state.global && state.global.archivedSessionIds) || [])
        ids.add(sid)
        state.global = { ...(state.global || {}), archivedSessionIds: [...ids] }
        writeFileSync(file, JSON.stringify(state))
        dshState.archivedRequests = (dshState.archivedRequests || []).concat(sid)
        if (dshState.pool) {
          const target = dshState.pool.sessions.find((s) => s.sessionId === sid)
          if (target) target.running = false
        }
        return send({ archivedSessionIds: [sid] })
      }
      if (method === 'session/create') {
        const request = (JSON.parse(body).payload.args || {}).request || {}
        dshState.createRequests = (dshState.createRequests || []).concat(request)
        if (!dshState.pool) dshState.pool = { sessions: [] }
        const count = dshState.pool.sessions.filter((s) => String(s.sessionId).startsWith('session-created-')).length + 1
        const ws = Object.values(dshState.workspaces || {}).find((w) => w.workspaceId === request.workspaceId)
        const createdSession = {
          sessionId: 'session-created-' + count,
          title: '',
          cwd: (ws && ws.path) || project,
          updatedAt: 5000 + count,
          running: false,
          autoReply: true,
          messages: [],
        }
        dshState.pool.sessions.push(createdSession)
        if (ws) ws.sessionIds = (ws.sessionIds || []).concat(createdSession.sessionId)
        return send({ sessionId: createdSession.sessionId })
      }
      if (method === 'workspace/create') {
        const request = (JSON.parse(body).payload.args || {}).request || {}
        const workspacePath = request.path
        dshState.workspaceRequests = (dshState.workspaceRequests || []).concat(workspacePath)
        dshState.workspaces = dshState.workspaces || {}
        let existing = Object.entries(dshState.workspaces).find(([, item]) => item.path === workspacePath)
        let created = false
        if (!existing) {
          const workspaceId = 'workspace-test-' + (Object.keys(dshState.workspaces).length + 1)
          dshState.workspaces[workspaceId] = {
            workspaceId, path: workspacePath, title: workspacePath.split('/').pop(), sessionIds: [],
          }
          existing = [workspaceId, dshState.workspaces[workspaceId]]
          created = true
        }
        return send({ workspace: existing[1], created })
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ result: { ok: false, error: { message: 'not found' } } }))
    })
  })
  await new Promise((resolve) => dshServer.listen(0, '127.0.0.1', resolve))
  const port = dshServer.address().port

  const env = {
    ...process.env,
    HOME: home,
    DSH_HOME: join(home, '.dsh'),
    DSH_AGENTS_HOME: join(home, '.agents'),
    AWF_PEER_HOME: stateDir,
    PATH: `${bin}:${process.env.PATH}`,
    AWF_OPENCODE_BIN: fakeOpencode,
    AWF_CODEX_BIN: fakeCodex,
    AWF_CLAUDE_BIN: fakeClaude,
    AWF_CLAUDE_HOME: claudeHome,
    FAKE_CLAUDE_STATE: claudeState,
    FAKE_OC_STATE: ocState,
    FAKE_PROJECT: project,
    CODEX_HOME: codexHome,
    DSH_CREDENTIALS: cred,
    DSH_WEB_URL: `http://127.0.0.1:${port}`,
    DSH_COOKIE_DB: join(base, 'no-cookies.db'),
    AWF_DSH_WORKSPACE_FILE: join(base, 'dsh-workspace.json'),
    AWF_CLAUDE_CONFIG: claudeConfig,
    FAKE_CODEX_REPLY_LOG: join(base, 'codex-reply.log'),
  }
  // 测试必须隔离真实会话身份，否则会自动回传到当前开发会话
  for (const key of [
    'DSH_SESSION_ID', 'DSH_AGENT_ID', 'OPENCODE_SESSION_ID', 'OPENCODE',
    'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'AWF_PEER_CALLER', 'AWF_PEER_REPLY_TO',
    'CLAUDECODE', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CONFIG_DIR',
  ]) delete env[key]
  env.AWF_PEER_AUTOSTART = '0'
  env.AWF_PEER_WATCH_TIMEOUT = '5'
  env.AWF_PEER_LATE_WATCH_TIMEOUT = '0'
  env.AWF_PROJECT_SYNC = '0'
  return {
    base, project, env, codexSession, dshServer, dshState, dshGate, ocState, fakeLsof,
    codexConfig, codexGlobalState, codexStateDb, codexHome, claudeConfig,
    claudeHome, claudeState, claudeSession, claudeTranscript,
  }
}

function seedDshWorkspace(fixture) {
  fixture.dshState.workspaces = {
    'workspace-test-1': {
      workspaceId: 'workspace-test-1',
      path: realpathSync(fixture.project),
      title: 'project',
      sessionIds: ['session-dsh-1'],
    },
  }
}

test('awf-peer: list / read 跨 OpenCode、DSH、Codex 聚合会话', async () => {
  const fixture = await makeFixture()
  try {
    const listed = await runPeer(['list', '--project', fixture.project, '--json'], fixture.env, fixture.project)
    assert.equal(listed.code, 0, listed.stderr)
    const sessions = JSON.parse(listed.stdout)
    const byClient = Object.fromEntries(sessions.map((s) => [s.client, s]))
    assert.equal(byClient.opencode.session_id, 'ses_test')
    assert.equal(byClient.opencode.status, 'idle')
    assert.equal(byClient.opencode.title, 'pet-worker OpenCode')
    assert.equal(byClient.dsh.session_id, 'session-dsh-1')
    assert.equal(byClient.dsh.title, 'pet-worker DSH')
    assert.equal(byClient.codex.session_id, fixture.codexSession)
    assert.equal(byClient.codex.title, 'pet-worker codex old task')

    for (const target of [
      'opencode:ses_test',
      'dsh:session-dsh-1',
      `codex:${fixture.codexSession}`,
    ]) {
      const read = await runPeer(['read', target, '--project', fixture.project, '--last', '2', '--json'], fixture.env, fixture.project)
      assert.equal(read.code, 0, read.stderr)
      const messages = JSON.parse(read.stdout)
      assert.ok(messages.some((m) => m.role === 'user'), `read ${target} 应含 user`)
      assert.ok(messages.some((m) => m.role === 'assistant'), `read ${target} 应含 assistant`)
    }
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: send / wait 直发三个客户端会话并取回结果', async () => {
  const fixture = await makeFixture()
  seedDshWorkspace(fixture)
  try {
    // opencode：异步 send + wait
    const sentOc = await runPeer(['send', 'opencode:ses_test', 'fix oc', '--project', fixture.project, '--json'], fixture.env, fixture.project)
    assert.equal(sentOc.code, 0, sentOc.stderr)
    const ocTask = JSON.parse(sentOc.stdout)
    assert.equal(ocTask.client, 'opencode')
    const waitedOc = await runPeer(['wait', ocTask.task_id, '--timeout', '10', '--json'], fixture.env, fixture.project)
    assert.equal(waitedOc.code, 0, waitedOc.stderr)
    const ocDone = JSON.parse(waitedOc.stdout)
    assert.equal(ocDone.status, 'done')
    assert.match(ocDone.result, /opencode reply: fix oc/)

    // codex：send --wait
    const sentCx = await runPeer(['send', `codex:${fixture.codexSession}`, 'fix cx', '--project', fixture.project, '--wait', '--timeout', '10', '--json'], fixture.env, fixture.project)
    assert.equal(sentCx.code, 0, sentCx.stderr)
    const cxDone = JSON.parse(sentCx.stdout)
    assert.equal(cxDone.status, 'done')
    assert.match(cxDone.result, /codex reply: fix cx/)

    // dsh：send --wait（服务端第一次 list 返回 running，第二次才给回复）
    const sentDsh = await runPeer(['send', 'dsh:session-dsh-1', 'fix dsh', '--project', fixture.project, '--wait', '--timeout', '10', '--json'], fixture.env, fixture.project)
    assert.equal(sentDsh.code, 0, sentDsh.stderr)
    const dshDone = JSON.parse(sentDsh.stdout)
    assert.equal(dshDone.status, 'done')
    assert.match(dshDone.result, /dsh reply: fix dsh/)

    // status 能列出任务
    const status = await runPeer(['status', '--json'], fixture.env, fixture.project)
    assert.equal(status.code, 0, status.stderr)
    const tasks = JSON.parse(status.stdout)
    assert.ok(tasks.length >= 3)
    assert.ok(tasks.every((t) => t.status === 'done'))
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})


test('awf-peer: --worker 按客户端优先级选会话（当前客户端优先，Codex 最低）', async () => {
  const fixture = await makeFixture()
  seedDshWorkspace(fixture)
  try {
    // OpenCode 发起：OpenCode > DSH > Codex，优先 OpenCode 的 pet-worker
    const ocRoute = await runPeer(
      ['send', '--worker', 'pet-worker', 'route from opencode', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      { ...fixture.env, AWF_PEER_CALLER: 'opencode' },
      fixture.project,
    )
    assert.equal(ocRoute.code, 0, ocRoute.stderr)
    const ocDone = JSON.parse(ocRoute.stdout)
    assert.equal(ocDone.client, 'opencode')
    assert.equal(ocDone.session_id, 'ses_test')
    assert.equal(ocDone.worker, 'pet-worker')
    assert.match(ocDone.result, /opencode reply: route from opencode/)

    // DSH 发起：DSH > OpenCode > Codex，优先 DSH 的 pet-worker
    const dshRoute = await runPeer(
      ['send', '--worker', 'pet-worker', 'route from dsh', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      { ...fixture.env, AWF_PEER_CALLER: 'dsh' },
      fixture.project,
    )
    assert.equal(dshRoute.code, 0, dshRoute.stderr)
    const dshDone = JSON.parse(dshRoute.stdout)
    assert.equal(dshDone.client, 'dsh')
    assert.equal(dshDone.session_id, 'session-dsh-1')
    assert.match(dshDone.result, /dsh reply: route from dsh/)

    // OpenCode / DSH 都没有该 Worker 时才落到 Codex
    const cxRoute = await runPeer(
      ['send', '--worker', 'pet-worker-codex', 'route to codex', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      { ...fixture.env, AWF_PEER_CALLER: 'dsh' },
      fixture.project,
    )
    assert.equal(cxRoute.code, 0, cxRoute.stderr)
    const cxDone = JSON.parse(cxRoute.stdout)
    assert.equal(cxDone.client, 'codex')
    assert.equal(cxDone.session_id, fixture.codexSession)
    assert.match(cxDone.result, /codex reply: route to codex/)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: --title 复用 Worker 会话时先更新 OpenCode / DSH 会话标题再派发', async () => {
  const fixture = await makeFixture()
  seedDshWorkspace(fixture)
  try {
    const ocTitle = '[awf] agent-manager DEV-005 opencode-worker'
    const sentOc = await runPeer(
      ['send', '--worker', 'pet-worker', 'retitle oc', '--title', ocTitle, '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      { ...fixture.env, AWF_PEER_CALLER: 'opencode' }, fixture.project,
    )
    assert.equal(sentOc.code, 0, sentOc.stderr)
    const ocDone = JSON.parse(sentOc.stdout)
    assert.equal(ocDone.title, ocTitle)
    assert.match(ocDone.result, /opencode reply: retitle oc/)
    const ocState = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    assert.equal(ocState.session_titles.ses_test, ocTitle)

    const dshTitle = '[awf] agent-manager DEV-005 dsh-worker'
    const sentDsh = await runPeer(
      ['send', '--worker', 'pet-worker', 'retitle dsh', '--title', dshTitle, '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      { ...fixture.env, AWF_PEER_CALLER: 'dsh' }, fixture.project,
    )
    assert.equal(sentDsh.code, 0, sentDsh.stderr)
    const dshDone = JSON.parse(sentDsh.stdout)
    assert.equal(dshDone.title, dshTitle)
    assert.equal(fixture.dshState.title, dshTitle)
    assert.deepEqual(fixture.dshState.renames.at(-1), { sessionId: 'session-dsh-1', title: dshTitle })
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 未归入 DSH 项目工作区的会话拒绝派发，不碰 workspace.json', async () => {
  const fixture = await makeFixture()
  try {
    const before = fixture.dshState.messages.length
    const sent = await runPeer(
      ['send', 'dsh:session-dsh-1', 'should stay ungrouped', '--project', fixture.project, '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(sent.code, 1)
    assert.match(sent.stderr, /未分组/)
    assert.match(sent.stderr, /无法通过 RPC 归组/)
    assert.equal(fixture.dshState.messages.length, before)
    assert.equal(existsSync(fixture.env.AWF_DSH_WORKSPACE_FILE), false)
    const status = await runPeer(['status', '--json'], fixture.env, fixture.project)
    assert.deepEqual(JSON.parse(status.stdout), [])
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function opencodeCallbacks(fixture) {
  return JSON.parse(readFileSync(fixture.ocState, 'utf8')).callbacks || []
}

test('awf-peer: --worker 自动启动没在运行的 OpenCode，就绪后派发且不重复启动', async () => {
  const fixture = await makeFixture()
  try {
    const started = join(fixture.base, 'opencode-started')
    const env = {
      ...fixture.env,
      AWF_PEER_AUTOSTART: '1',
      AWF_PEER_CALLER: 'opencode',
      FAKE_OC_NEEDS_START: '1',
      FAKE_OC_STARTED: started,
    }
    const first = await runPeer(
      ['send', '--worker', 'pet-worker', 'auto start oc', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      env, fixture.project,
    )
    assert.equal(first.code, 0, first.stderr)
    const done = JSON.parse(first.stdout)
    assert.equal(done.client, 'opencode')
    assert.equal(done.auto_started, 'opencode')
    assert.match(done.result, /opencode reply: auto start oc/)
    assert.equal(readFileSync(started, 'utf8').trim().split('\n').length, 1)

    const second = await runPeer(
      ['send', '--worker', 'pet-worker', 'already started', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      env, fixture.project,
    )
    assert.equal(second.code, 0, second.stderr)
    assert.equal(JSON.parse(second.stdout).auto_started, undefined)
    assert.equal(readFileSync(started, 'utf8').trim().split('\n').length, 1)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: --worker 自动启动没在运行的 DSH，就绪后派发', async () => {
  const fixture = await makeFixture()
  seedDshWorkspace(fixture)
  try {
    const startScript = join(fixture.base, 'start-dsh.sh')
    writeFileSync(startScript, `#!/bin/sh\ntouch "${fixture.dshGate.startedPath}"\n`)
    chmodSync(startScript, 0o755)
    fixture.dshGate.needsStart = true
    const env = {
      ...fixture.env,
      AWF_PEER_AUTOSTART: '1',
      AWF_PEER_CALLER: 'dsh',
      AWF_PEER_DSH_START_CMD: startScript,
    }
    const sent = await runPeer(
      ['send', '--worker', 'pet-worker', 'auto start dsh', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const done = JSON.parse(sent.stdout)
    assert.equal(done.client, 'dsh')
    assert.equal(done.auto_started, 'dsh')
    assert.match(done.result, /dsh reply: auto start dsh/)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 结果精确回传到发起 OpenCode 会话，且同任务不重复回投', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller' }
    const sent = await runPeer(
      ['send', 'opencode:ses_test', 'callback sync task', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const done = JSON.parse(sent.stdout)
    assert.equal(done.reply.client, 'opencode')
    assert.equal(done.reply.session_id, 'ses_caller')
    assert.deepEqual(done.reply.sent_statuses, ['done'])
    const callbacks = opencodeCallbacks(fixture)
    assert.equal(callbacks.length, 1)
    assert.equal(callbacks[0].path, '/api/session/ses_caller/prompt')
    assert.match(callbacks[0].data.text, /callback sync task/)
    assert.match(callbacks[0].data.text, /done|完成/)
    assert.ok(callbacks[0].data.id.startsWith('msg_awf_peer_reply_'))
    assert.ok(!callbacks.some((item) => item.path.includes('ses_test')))
    const callbackTitles = JSON.parse(readFileSync(fixture.ocState, 'utf8')).session_titles || {}
    assert.ok(!('ses_caller' in callbackTitles), '自动回传不得改发起方标题')
    assert.ok(!('ses_test' in callbackTitles), '自动回传不得改目标任务标题')

    const again = await runPeer(['wait', done.task_id, '--timeout', '1', '--json'], env, fixture.project)
    assert.equal(again.code, 0, again.stderr)
    assert.equal(opencodeCallbacks(fixture).length, 1)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 异步 --worker 完成后 watcher 主动把结果回传发起会话', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller' }
    const sent = await runPeer(
      ['send', 'opencode:ses_test', 'callback async task', '--project', fixture.project, '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const task = JSON.parse(sent.stdout)
    assert.equal(task.reply.session_id, 'ses_caller')
    let callbacks = []
    for (let i = 0; i < 50; i += 1) {
      callbacks = opencodeCallbacks(fixture)
      if (callbacks.length) break
      await sleep(100)
    }
    assert.equal(callbacks.length, 1)
    assert.equal(callbacks[0].path, '/api/session/ses_caller/prompt')
    assert.match(callbacks[0].data.text, /callback async task/)
    assert.match(callbacks[0].data.text, new RegExp(task.task_id))
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 超时与失败也会精确回传发起 OpenCode 会话', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller' }
    const timedOut = await runPeer(
      ['send', 'opencode:ses_test', 'timeout task', '--project', fixture.project, '--wait', '--timeout', '1', '--json'],
      { ...env, FAKE_OC_RUN_DELAY: '2' }, fixture.project,
    )
    assert.equal(timedOut.code, 2, timedOut.stderr)
    let callbacks = opencodeCallbacks(fixture)
    assert.equal(callbacks.length, 1)
    assert.equal(callbacks[0].path, '/api/session/ses_caller/prompt')
    assert.match(callbacks[0].data.text, /等待超时/)

    const failed = await runPeer(
      ['send', 'opencode:ses_test', 'failed task', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      { ...env, FAKE_OC_RUN_FAIL: '1' }, fixture.project,
    )
    assert.equal(failed.code, 1, failed.stderr)
    callbacks = opencodeCallbacks(fixture)
    assert.equal(callbacks.length, 2)
    assert.equal(callbacks[1].path, '/api/session/ses_caller/prompt')
    assert.match(callbacks[1].data.text, /失败/)
    assert.ok(!callbacks.some((item) => item.path === '/api/session/ses_test/prompt'))
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 超时后 late-completion watcher 继续监视并补发最终完成回传', async () => {
  const fixture = await makeFixture()
  try {
    const env = {
      ...fixture.env,
      AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller',
      AWF_PEER_WATCH_TIMEOUT: '1', AWF_PEER_LATE_WATCH_TIMEOUT: '8',
      FAKE_OC_RUN_DELAY: '2',
    }
    const sent = await runPeer(
      ['send', 'opencode:ses_test', 'late async task', '--project', fixture.project, '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const task = JSON.parse(sent.stdout)
    let callbacks = []
    for (let i = 0; i < 100; i += 1) {
      callbacks = opencodeCallbacks(fixture)
      if (callbacks.length >= 2) break
      await sleep(100)
    }
    assert.equal(callbacks.length, 2, JSON.stringify(callbacks))
    assert.equal(callbacks[0].path, '/api/session/ses_caller/prompt')
    assert.match(callbacks[0].data.text, /等待超时/)
    assert.equal(callbacks[1].path, '/api/session/ses_caller/prompt')
    assert.match(callbacks[1].data.text, /完成/)
    assert.match(callbacks[1].data.text, /opencode reply: late async task/)
    assert.ok(!callbacks.some((item) => item.path === '/api/session/ses_test/prompt'))

    const viewed = await runPeer(['status', task.task_id, '--json'], fixture.env, fixture.project)
    assert.equal(viewed.code, 0, viewed.stderr)
    const view = JSON.parse(viewed.stdout)
    assert.equal(view.status, 'done')
    assert.deepEqual(view.reply.sent_statuses, ['wait_timeout', 'done'])
    assert.equal(view.late_completion.status, 'done')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 超时后 status/wait 更新 task.result 并补发完成回传', async () => {
  const fixture = await makeFixture()
  try {
    const env = {
      ...fixture.env,
      AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller',
      AWF_PEER_LATE_WATCH_TIMEOUT: '0',
      FAKE_OC_RUN_DELAY: '2',
    }
    const timedOut = await runPeer(
      ['send', 'opencode:ses_test', 'late status task', '--project', fixture.project, '--wait', '--timeout', '1', '--json'],
      env, fixture.project,
    )
    assert.equal(timedOut.code, 2, timedOut.stderr)
    const task = JSON.parse(timedOut.stdout)
    assert.equal(task.status, 'running')
    assert.equal(opencodeCallbacks(fixture).length, 1)

    let view = task
    for (let i = 0; i < 60; i += 1) {
      const viewed = await runPeer(['status', task.task_id, '--json'], fixture.env, fixture.project)
      assert.equal(viewed.code, 0, viewed.stderr)
      view = JSON.parse(viewed.stdout)
      if (view.status === 'done') break
      await sleep(100)
    }
    assert.equal(view.status, 'done')
    assert.match(view.result, /opencode reply: late status task/)
    assert.equal(view.late_completion.status, 'done')
    assert.deepEqual(view.reply.sent_statuses, ['wait_timeout', 'done'])
    const callbacks = opencodeCallbacks(fixture)
    assert.equal(callbacks.length, 2, JSON.stringify(callbacks))
    assert.match(callbacks[0].data.text, /等待超时/)
    assert.match(callbacks[1].data.text, /完成/)

    const waited = await runPeer(['wait', task.task_id, '--timeout', '5', '--json'], fixture.env, fixture.project)
    assert.equal(waited.code, 0, waited.stderr)
    assert.equal(JSON.parse(waited.stdout).status, 'done')
    assert.equal(opencodeCallbacks(fixture).length, 2, 'wait 不应重发已回传的 done')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 超时后真正失败回传 error 而不是完成', async () => {
  const fixture = await makeFixture()
  try {
    const env = {
      ...fixture.env,
      AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller',
      AWF_PEER_LATE_WATCH_TIMEOUT: '0',
      FAKE_OC_RUN_DELAY: '2', FAKE_OC_RUN_FAIL: '1',
    }
    const timedOut = await runPeer(
      ['send', 'opencode:ses_test', 'late fail task', '--project', fixture.project, '--wait', '--timeout', '1', '--json'],
      env, fixture.project,
    )
    assert.equal(timedOut.code, 2, timedOut.stderr)
    const task = JSON.parse(timedOut.stdout)
    assert.equal(task.status, 'running')

    const waited = await runPeer(['wait', task.task_id, '--timeout', '5', '--json'], fixture.env, fixture.project)
    assert.equal(waited.code, 1, waited.stderr)
    const view = JSON.parse(waited.stdout)
    assert.equal(view.status, 'error')
    assert.match(view.error, /OpenCode 执行失败/)
    assert.equal(view.result, null)
    assert.deepEqual(view.reply.sent_statuses, ['wait_timeout', 'error'])
    assert.equal(view.late_completion.status, 'error')
    const callbacks = opencodeCallbacks(fixture)
    assert.equal(callbacks.length, 2, JSON.stringify(callbacks))
    assert.match(callbacks[0].data.text, /等待超时/)
    assert.match(callbacks[1].data.text, /失败/)
    assert.ok(!/【awf-peer 自动回传】[^\n]*完成/.test(callbacks[1].data.text), '真正失败不得回传为完成')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 同步 --wait 超时后也起 late-completion watcher 补发最终完成', async () => {
  const fixture = await makeFixture()
  try {
    const env = {
      ...fixture.env,
      AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller',
      AWF_PEER_LATE_WATCH_TIMEOUT: '8',
      FAKE_OC_RUN_DELAY: '2',
    }
    const timedOut = await runPeer(
      ['send', 'opencode:ses_test', 'late wait task', '--project', fixture.project, '--wait', '--timeout', '1', '--json'],
      env, fixture.project,
    )
    assert.equal(timedOut.code, 2, timedOut.stderr)
    const task = JSON.parse(timedOut.stdout)
    let callbacks = []
    for (let i = 0; i < 100; i += 1) {
      callbacks = opencodeCallbacks(fixture)
      if (callbacks.length >= 2) break
      await sleep(100)
    }
    assert.equal(callbacks.length, 2, JSON.stringify(callbacks))
    assert.match(callbacks[0].data.text, /等待超时/)
    assert.match(callbacks[1].data.text, /完成/)
    const viewed = await runPeer(['status', task.task_id, '--json'], fixture.env, fixture.project)
    assert.equal(JSON.parse(viewed.stdout).status, 'done')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: DSH 发起 → OpenCode 目标，结果只回 DSH 发起会话', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'dsh', DSH_SESSION_ID: 'session-caller' }
    const sent = await runPeer(
      ['send', 'opencode:ses_test', 'dsh caller callback task', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const done = JSON.parse(sent.stdout)
    assert.equal(done.reply.client, 'dsh')
    assert.equal(done.reply.session_id, 'session-caller')
    assert.deepEqual(done.reply.sent_statuses, ['done'])
    assert.equal(opencodeCallbacks(fixture).length, 0, 'DSH 发起时不应误投 OpenCode')
    const callbacks = (fixture.dshState.prompts || []).filter((item) => item.sessionId === 'session-caller')
    assert.equal(callbacks.length, 1)
    assert.match(callbacks[0].text, /dsh caller callback task/)
    assert.match(callbacks[0].text, /done|完成/)
    assert.ok(!callbacks.some((item) => item.sessionId === 'session-dsh-1'), '不应回投到目标任务会话')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: OpenCode 发起 → DSH 目标，结果只回 OpenCode 发起会话', async () => {
  const fixture = await makeFixture()
  seedDshWorkspace(fixture)
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller' }
    const sent = await runPeer(
      ['send', 'dsh:session-dsh-1', 'opencode caller callback task', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const done = JSON.parse(sent.stdout)
    assert.equal(done.reply.client, 'opencode')
    assert.equal(done.reply.session_id, 'ses_caller')
    assert.deepEqual(done.reply.sent_statuses, ['done'])
    const callbacks = opencodeCallbacks(fixture)
    assert.equal(callbacks.length, 1)
    assert.equal(callbacks[0].path, '/api/session/ses_caller/prompt')
    assert.match(callbacks[0].data.text, /opencode caller callback task/)
    assert.match(callbacks[0].data.text, /done|完成/)
    const dshPrompts = (fixture.dshState.prompts || []).filter((item) => item.sessionId === 'session-dsh-1')
    assert.equal(dshPrompts.length, 1, 'DSH 目标只应收到任务本身，不应再收到回传')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: Codex 发起 → OpenCode 目标，结果回发原 Codex 发起会话', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'codex', CODEX_THREAD_ID: fixture.codexSession }
    const sent = await runPeer(
      ['send', 'opencode:ses_test', 'codex caller callback task', '--project', fixture.project, '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const done = JSON.parse(sent.stdout)
    assert.equal(done.reply.client, 'codex')
    assert.equal(done.reply.session_id, fixture.codexSession)
    assert.deepEqual(done.reply.sent_statuses, ['done'])
    assert.equal(done.reply.delivery, 'codex-resume')
    const replyLog = join(fixture.base, 'codex-reply.log')
    let replyText = ''
    for (let i = 0; i < 40; i += 1) {
      if (existsSync(replyLog)) {
        replyText = readFileSync(replyLog, 'utf8')
        if (replyText.includes('codex caller callback task')) break
      }
      await sleep(50)
    }
    assert.ok(replyText.includes(fixture.codexSession), '应把结果 resume 到原 Codex 发起会话')
    assert.match(replyText, /codex caller callback task/)
    assert.match(replyText, /done|完成/)
    assert.equal(opencodeCallbacks(fixture).length, 0, 'Codex 发起时不应误投 OpenCode')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: Codex Worker --title 通过 app-server thread/name/set 落地改名', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'dsh' }
    const sent = await runPeer(
      ['send', '--worker', 'pet-worker-codex', 'codex title', '--title', 'codex 新标题', '--project', fixture.project, '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const db = new DatabaseSync(fixture.codexStateDb, { readOnly: true })
    const row = db.prepare('SELECT name FROM threads WHERE id = ?').get(fixture.codexSession)
    db.close()
    assert.equal(row.name, 'codex 新标题')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: --worker 选中 Codex 后 --title 也能改名并派发', async () => {
  const fixture = await makeFixture()
  seedDshWorkspace(fixture)
  try {
    const sent = await runPeer(
      ['send', '--worker', 'pet-worker-codex', 'worker title rename', '--title', 'pet-worker codex 新名字',
        '--project', fixture.project, '--json'],
      { ...fixture.env, AWF_PEER_CALLER: 'dsh' },
      fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    assert.equal(JSON.parse(sent.stdout).session_id, fixture.codexSession)
    const db = new DatabaseSync(fixture.codexStateDb, { readOnly: true })
    const row = db.prepare('SELECT name FROM threads WHERE id = ?').get(fixture.codexSession)
    db.close()
    assert.equal(row.name, 'pet-worker codex 新名字')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 空 --title 明确报错，不静默当未传', async () => {
  const fixture = await makeFixture()
  try {
    const before = JSON.parse((await runPeer(['status', '--json'], fixture.env, fixture.project)).stdout).length
    const sent = await runPeer(
      ['send', 'opencode:ses_test', 'empty title', '--title', '', '--project', fixture.project, '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(sent.code, 1)
    assert.match(sent.stderr, /--title 不能为空/)
    const after = JSON.parse((await runPeer(['status', '--json'], fixture.env, fixture.project)).stdout).length
    assert.equal(after, before)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: --title 禁止用于回执/直接目标，且不改发起方或目标标题', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller' }
    const before = JSON.parse(readFileSync(fixture.ocState, 'utf8')).session_titles || {}
    const sent = await runPeer(
      ['send', 'opencode:ses_caller', '回执', '--title', 'DEV-259 完成回执', '--project', fixture.project, '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 1)
    assert.match(sent.stderr, /--title 仅用于向 Worker 派发/)
    const after = JSON.parse(readFileSync(fixture.ocState, 'utf8')).session_titles || {}
    assert.deepEqual(after, before, '被拒绝时不得改标题')
    assert.equal(opencodeCallbacks(fixture).length, 0, '被拒绝时不得派发任务或回传')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 非 DSH 目标也拒绝跨项目会话派发', async () => {
  const fixture = await makeFixture()
  const other = join(fixture.base, 'other-project')
  mkdirSync(other, { recursive: true })
  // 该用例验证「会话不属于 --project」这一层；发起方 other-project 须先过 DEV-263 角色门禁（标 manager）
  mkdirSync(join(other, 'agent-workflow'), { recursive: true })
  writeFileSync(join(other, 'agent-workflow', 'project.yaml'), 'worker_role: manager\nrole: other manager\n')
  try {
    const before = JSON.parse((await runPeer(['status', '--json'], fixture.env, fixture.project)).stdout).length
    const oc = await runPeer(
      ['send', 'opencode:ses_test', 'cross project oc', '--project', other, '--json'],
      fixture.env, other,
    )
    assert.equal(oc.code, 1)
    assert.match(oc.stderr, /OpenCode 会话 ses_test 不属于项目/)
    const cx = await runPeer(
      ['send', 'codex:' + fixture.codexSession, 'cross project cx', '--project', other, '--json'],
      fixture.env, other,
    )
    assert.equal(cx.code, 1)
    assert.match(cx.stderr, /Codex 会话 .* 不属于项目/)
    const after = JSON.parse((await runPeer(['status', '--json'], fixture.env, fixture.project)).stdout).length
    assert.equal(after, before, '跨项目拒绝要发生在落 task 前')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: OpenCode 发起 → Codex 目标，结果只回 OpenCode 发起会话', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller' }
    const sent = await runPeer(
      ['send', 'codex:' + fixture.codexSession, 'opencode to codex task', '--project', fixture.project,
        '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const done = JSON.parse(sent.stdout)
    assert.equal(done.client, 'codex')
    assert.equal(done.reply.client, 'opencode')
    assert.equal(done.reply.session_id, 'ses_caller')
    assert.deepEqual(done.reply.sent_statuses, ['done'])
    const callbacks = opencodeCallbacks(fixture)
    assert.equal(callbacks.length, 1)
    assert.equal(callbacks[0].path, '/api/session/ses_caller/prompt')
    assert.match(callbacks[0].data.text, /opencode to codex task/)
    assert.match(callbacks[0].data.text, /done|完成/)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: DSH 发起 → Codex 目标，结果只回 DSH 发起会话', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'dsh', DSH_SESSION_ID: 'session-caller' }
    const sent = await runPeer(
      ['send', 'codex:' + fixture.codexSession, 'dsh to codex task', '--project', fixture.project,
        '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const done = JSON.parse(sent.stdout)
    assert.equal(done.client, 'codex')
    assert.equal(done.reply.client, 'dsh')
    assert.equal(done.reply.session_id, 'session-caller')
    assert.deepEqual(done.reply.sent_statuses, ['done'])
    const callbacks = (fixture.dshState.prompts || []).filter((item) => item.sessionId === 'session-caller')
    assert.equal(callbacks.length, 1)
    assert.match(callbacks[0].text, /dsh to codex task/)
    assert.match(callbacks[0].text, /done|完成/)
    assert.ok(!callbacks.some((item) => item.sessionId === 'session-dsh-1'), 'DSH 目标任务会话不应收到回传')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 无发起会话身份时警告不会静默跳过回传', async () => {
  const fixture = await makeFixture()
  try {
    const sent = await runPeer(
      ['send', 'opencode:ses_test', 'no caller warning task', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    assert.match(sent.stderr, /未识别到发起会话/)
    assert.equal(JSON.parse(sent.stdout).reply, undefined)

    const silent = await runPeer(
      ['send', 'opencode:ses_test', 'no caller no-reply task', '--no-reply', '--project', fixture.project,
        '--wait', '--timeout', '10', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(silent.code, 0, silent.stderr)
    assert.doesNotMatch(silent.stderr, /未识别到发起会话/)
    assert.equal(JSON.parse(silent.stdout).reply, undefined)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf sync-projects: 把工会缺失项目补到 DSH / OpenCode / Codex，且幂等不删已有项', async () => {
  const fixture = await makeFixture()
  try {
    const extra = join(fixture.base, 'sync-extra')
    mkdirSync(extra)
    const agentsDir = join(fixture.env.HOME, '.agents')
    mkdirSync(agentsDir, { recursive: true })
    symlinkSync(join(root, 'skills'), join(agentsDir, 'skills'), 'dir')
    writeFileSync(join(agentsDir, 'projects.tsv'), [
      `project | project | ${fixture.project} | AGENTS.md`,
      `sync-extra | sync-extra | ${extra} | AGENTS.md`,
    ].join('\n') + '\n')

    const first = await runAwf(['sync-projects', '--json'], fixture.env, fixture.project)
    assert.equal(first.code, 0, first.stderr)
    const result = JSON.parse(first.stdout)
    assert.equal(result.total, 2)
    assert.equal(result.ok, true)
    assert.equal(result.clients.dsh.added, 2, JSON.stringify(result.clients.dsh))
    assert.equal(result.clients.dsh.mode, 'rpc')
    assert.equal(result.clients.opencode.added, 2)
    assert.equal(result.clients.codex.added, 2)
    assert.equal(result.clients.claude.added, 2)
    assert.equal(result.clients.codex.db_added, 2)
    assert.equal(result.clients.codex.config_added, 2)

    const canonical = [realpathSync(fixture.project), realpathSync(extra)]
    assert.deepEqual(Object.values(fixture.dshState.workspaces).map((w) => w.path).sort(), canonical.slice().sort())
    const ocState = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    assert.equal(ocState.projects.length, 2)
    assert.deepEqual(ocState.projects.map((p) => p.canonical).sort(), canonical.slice().sort())
    assert.equal(ocState.sync_sessions.length, 2)
    assert.equal(ocState.deleted_sessions.length, 2)
    const config = readFileSync(fixture.codexConfig, 'utf8')
    assert.match(config, /^model = "test-model"$/m)
    assert.ok(config.includes(`[projects.${JSON.stringify(canonical[0])}]`))
    assert.ok(config.includes('[projects.' + JSON.stringify(canonical[1]) + ']'))
    assert.equal((config.match(/trust_level = "trusted"/g) || []).length, 2)
    const codexState = JSON.parse(readFileSync(fixture.codexGlobalState, 'utf8'))
    assert.deepEqual(
      codexState['local-projects'] && Object.values(codexState['local-projects']).map((p) => p.rootPaths[0]).sort(),
      canonical.slice().sort(),
    )
    assert.equal(codexState['project-order'].length, 2)
    const codexDb = readCodexDb(fixture.codexStateDb)
    assert.equal(codexDb.projects.length, 3)
    assert.deepEqual(
      codexDb.projects.map((p) => p.name).sort(),
      ['project', 'sentinel', 'sync-extra'].sort(),
    )
    assert.deepEqual(codexDb.roots.map((r) => r.path).sort(), ['/sentinel/not-a-path', ...canonical].sort())
    assert.deepEqual(codexDb.projects.map((p) => p.position), [1, 2, 3])
    const claude = JSON.parse(readFileSync(fixture.claudeConfig, 'utf8')).projects
    assert.deepEqual(Object.keys(claude).sort(), ['/sentinel/not-a-path', ...canonical].sort())
    const claudeProjectsDir = join(fixture.env.HOME, '.claude', 'projects')
    assert.ok(existsSync(join(claudeProjectsDir, canonical[0].replace(/[^A-Za-z0-9-]/g, '-'))))
    assert.ok(existsSync(join(claudeProjectsDir, canonical[1].replace(/[^A-Za-z0-9-]/g, '-'))))

    const second = await runAwf(['sync-projects', '--json'], fixture.env, fixture.project)
    assert.equal(second.code, 0, second.stderr)
    const again = JSON.parse(second.stdout)
    assert.equal(again.clients.dsh.added, 0)
    assert.equal(again.clients.opencode.added, 0)
    assert.equal(again.clients.codex.added, 0)
    assert.equal(again.clients.claude.added, 0)
    assert.equal(again.clients.codex.db_added, 0)
    assert.equal(again.clients.codex.state_added, 0)
    assert.equal(again.clients.claude.dirs_created, 0)
    assert.equal(Object.keys(fixture.dshState.workspaces).length, 2)
    assert.equal(readFileSync(fixture.codexConfig, 'utf8'), config)
    assert.equal(JSON.parse(readFileSync(fixture.ocState, 'utf8')).projects.length, 2)
    assert.equal(readCodexDb(fixture.codexStateDb).projects.length, 3)
    assert.equal(readCodexDb(fixture.codexStateDb).roots.length, 3)
    assert.deepEqual(
      JSON.parse(readFileSync(fixture.claudeConfig, 'utf8')).projects,
      claude,
    )

    // 新增的工会项目经过 awf register 也会自动同步（AWF_PROJECT_SYNC 默认开启）。
    const auto = join(fixture.base, 'auto-project')
    const autoEnv = { ...fixture.env, AWF_PROJECT_SYNC: '1' }
    const init = await runAwf(['init', auto, '--name', '自动同步项目', '--id', 'auto-sync'], autoEnv, fixture.base)
    assert.equal(init.code, 0, init.stderr)
    const afterInit = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    assert.ok(afterInit.projects.some((p) => p.canonical === realpathSync(auto)), 'awf init 自动登记后 OpenCode 项目表应含新项目')
    assert.ok(Object.values(fixture.dshState.workspaces).some((w) => w.path === realpathSync(auto)), 'DSH 工作区表应含新项目')
    const afterConfig = readFileSync(fixture.codexConfig, 'utf8')
    assert.ok(afterConfig.includes(`[projects.${JSON.stringify(realpathSync(auto))}]`))
    const afterState = JSON.parse(readFileSync(fixture.codexGlobalState, 'utf8'))
    assert.ok(Object.values(afterState['local-projects']).some((p) => p.rootPaths[0] === realpathSync(auto)), 'Codex 项目列表应含新项目')
    assert.ok(
      readCodexDb(fixture.codexStateDb).roots.some((r) => r.path === realpathSync(auto)),
      'Codex state_5.sqlite 项目列表应含新项目',
    )
    assert.ok(Object.keys(JSON.parse(readFileSync(fixture.claudeConfig, 'utf8')).projects).includes(realpathSync(auto)), 'Claude Code 项目表应含新项目')
    assert.ok(existsSync(join(fixture.env.HOME, '.claude', 'projects', realpathSync(auto).replace(/[^A-Za-z0-9-]/g, '-'))), 'Claude Code 项目目录应含新项目')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

// ---------------------------------------------------------------------------
// DEV-253 / DEV-005：项目级 [awf] 会话复用池（idle 自动复用 / 忽略 running / 不重复占用）
// ---------------------------------------------------------------------------

function seedAwfPool(fixture, sessions, memberIds) {
  for (const item of sessions) {
    if (!item.cwd) item.cwd = realpathSync(fixture.project)
    if (!item.messages) {
      item.messages = [
        { role: 'user', text: 'old task' },
        { role: 'assistant', text: 'old reply' },
      ]
    }
  }
  fixture.dshState.pool = { sessions }
  fixture.dshState.workspaces = {
    'workspace-test-1': {
      workspaceId: 'workspace-test-1',
      path: realpathSync(fixture.project),
      title: 'project',
      sessionIds: memberIds || sessions.map((s) => s.sessionId),
    },
  }
}

test('awf-peer: pool 分类（idle/running/ungrouped/skipped-self），send --pool 复用 idle 会话改名派发并忽略 running', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-idle', title: '[awf] [im] [任务票据：kit 锚点迁移]', updatedAt: 1000 },
      { sessionId: 'session-awf-busy', title: '[awf] [uxrsample] [DEV-242 行拖动]', updatedAt: 3000, running: true },
      { sessionId: 'session-awf-ungrouped', title: '[awf] [rokidsystemcomponent] [AGENTS-001]', updatedAt: 5000 },
      { sessionId: 'session-awf-self', title: '[awf] [lead] [本会话]', updatedAt: 500 },
      { sessionId: 'session-normal', title: 'pet-worker DSH', updatedAt: 6000 },
      { sessionId: 'session-other', title: '[awf] [x] [other]', updatedAt: 7000, cwd: join(fixture.base, 'other-project') },
    ], ['session-dsh-1', 'session-awf-idle', 'session-awf-busy', 'session-awf-self', 'session-normal'])

    const env = { ...fixture.env, DSH_SESSION_ID: 'session-awf-self' }
    const pool = await runPeer(['pool', '--project', fixture.project, '--json'], env, fixture.project)
    assert.equal(pool.code, 0, pool.stderr)
    const snapshot = JSON.parse(pool.stdout)
    assert.equal(snapshot.pool_total, 4) // 未归档 [awf] 全部：idle+running+ungrouped+skipped_self
    assert.equal(snapshot.reusable_total, 2) // 可调度候选只算 idle+running+claimed
    assert.deepEqual(snapshot.idle.map((s) => s.session_id), ['session-awf-idle'])
    assert.deepEqual(snapshot.running.map((s) => s.session_id), ['session-awf-busy'])
    assert.deepEqual(snapshot.ungrouped.map((s) => s.session_id), ['session-awf-ungrouped'])
    assert.deepEqual(snapshot.skipped_self.map((s) => s.session_id), ['session-awf-self'])
    assert.equal(snapshot.idle[0].sender, 'im')
    assert.equal(snapshot.available, true)
    assert.equal(snapshot.workspace_id, 'workspace-test-1')
    assert.equal(snapshot.fallback, 'wait')
    assert.equal(snapshot.limit, 5)
    assert.equal(snapshot.thresholds.reclaim, 80)

    const sent = await runPeer(
      ['send', '--pool', '做个小任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const task = JSON.parse(sent.stdout)
    assert.equal(task.client, 'dsh')
    assert.equal(task.session_id, 'session-awf-idle')
    assert.equal(task.title, '[awf] [tester] [做个小任务]')
    assert.equal(task.pool.sender, 'tester')
    assert.equal(task.pool.previous_title, '[awf] [im] [任务票据：kit 锚点迁移]')
    assert.equal(fixture.dshState.renames.length, 1)
    assert.deepEqual(fixture.dshState.renames[0], { sessionId: 'session-awf-idle', title: '[awf] [tester] [做个小任务]' })
    assert.equal(fixture.dshState.pool.prompts[0].sessionId, 'session-awf-idle')
    assert.match(fixture.dshState.pool.prompts[0].text, /^做个小任务/)  // DEV-264: 尾部附治理提示 footer
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-awf-idle').running, true)
    // 只命中 idle 会话：running / ungrouped / 非 [awf] / 别的项目 都不能收到 prompt 或被改名
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-awf-busy').title, '[awf] [uxrsample] [DEV-242 行拖动]')
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-awf-ungrouped').title, '[awf] [rokidsystemcomponent] [AGENTS-001]')

    // 全忙 + 池到上限（池内可复用 idle+running = 2，把上限压到 2）：返回 no-idle 候选清单，不占 running、不新建
    const busyEnv = { ...env, AWF_PEER_POOL_LIMIT: '2' }
    const busy = await runPeer(
      ['send', '--pool', '第二个任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json', '--pool-wait', '0'],
      busyEnv, fixture.project,
    )
    assert.equal(busy.code, 1)
    const refused = JSON.parse(busy.stdout)
    assert.equal(refused.ok, false)
    assert.equal(refused.reason, 'no-idle')
    assert.deepEqual(refused.pool.idle, [])
    assert.equal(refused.pool.running.length, 2)
    assert.ok(refused.pool.running.some((s) => s.session_id === 'session-awf-busy'))
    assert.match(busy.stderr, /等待超时/)
    assert.match(busy.stderr, /session-awf-busy/)
    assert.equal(fixture.dshState.pool.prompts.length, 1)
    assert.equal(fixture.dshState.renames.length, 1)
    assert.equal(fixture.dshState.pool.sessions.length, 6)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 全忙但池未满 5 时自动新建 [awf] 会话；满 5 才等待；归档会话不计入上限', async () => {
  const fixture = await makeFixture()
  try {
    fixture.dshState.pool = {
      sessions: [{ sessionId: 'session-plain', cwd: realpathSync(fixture.project), title: '普通会话', running: false, updatedAt: 1, messages: [] }],
    }
    const noPool = await runPeer(['pool', '--project', fixture.project, '--json'], fixture.env, fixture.project)
    assert.equal(noPool.code, 0, noPool.stderr)
    const snapshot = JSON.parse(noPool.stdout)
    assert.equal(snapshot.pool_total, 0)
    assert.equal(snapshot.reusable_total, 0)
    assert.equal(snapshot.available, false)

    // 池空（可复用 0 < 5）→ 新建第一个 [awf] 会话（归入项目 workspace）并派发
    const empty = await runPeer(['send', '--pool', '第一个任务', '--project', fixture.project, '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(empty.code, 0, empty.stderr)
    const emptyBody = JSON.parse(empty.stdout)
    assert.equal(emptyBody.session_id, 'session-created-1')
    assert.equal(emptyBody.pool.created, true)
    assert.equal(fixture.dshState.createRequests.length, 1)
    assert.equal(fixture.dshState.createRequests[0].workspaceId, 'workspace-test-1')
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-created-1').title, '[awf] [project] [第一个任务]')
    assert.deepEqual(fixture.dshState.pool.prompts.map((p) => p.sessionId), ['session-created-1'])

    // 新建的会话保持 running（全忙），避免 autoReply 把它变回 idle
    const created1 = fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-created-1')
    created1.autoReply = false
    created1.running = true

    // 唯一 [awf] 会话 running（全忙）但可复用池 1 < 5 → 仍新建第 2 个，不等待
    const second = await runPeer(['send', '--pool', '第二个任务', '--project', fixture.project, '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(second.code, 0, second.stderr)
    const secondBody = JSON.parse(second.stdout)
    assert.equal(secondBody.session_id, 'session-created-2')
    assert.equal(secondBody.pool.created, true)
    assert.equal(fixture.dshState.createRequests.length, 2)
    for (const s of fixture.dshState.pool.sessions.filter((x) => String(x.sessionId).startsWith('session-created-'))) {
      s.autoReply = false
      s.running = true
    }

    // 2 个非归档 [awf] 会话都 running，把上限压到 2（= 满 5 的等价场景）→ 等待超时、不新建第 3 个
    const fullEnv = { ...fixture.env, AWF_PEER_POOL_LIMIT: '2' }
    const full = await runPeer(['send', '--pool', '第三个任务', '--project', fixture.project, '--no-reply', '--json', '--pool-wait', '0'], fullEnv, fixture.project)
    assert.equal(full.code, 1)
    const fullBody = JSON.parse(full.stdout)
    assert.equal(fullBody.reason, 'no-idle')
    assert.equal(fullBody.pool.reusable_total, 2)
    assert.equal(fullBody.pool.pool_total, 2)
    assert.equal(fullBody.pool.running.length, 2)
    assert.equal(fixture.dshState.createRequests.length, 2)
    assert.equal(fixture.dshState.pool.prompts.length, 2)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 未归档池 5 个全是 ungrouped → 返回 ungrouped/blocked 原因，不新建第 6 个', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-u1', title: '[awf] [im] [未归组 1]', updatedAt: 5000 },
      { sessionId: 'session-awf-u2', title: '[awf] [im] [未归组 2]', updatedAt: 4000 },
      { sessionId: 'session-awf-u3', title: '[awf] [im] [未归组 3]', updatedAt: 3000 },
      { sessionId: 'session-awf-u4', title: '[awf] [im] [未归组 4]', updatedAt: 2000 },
      { sessionId: 'session-awf-u5', title: '[awf] [im] [未归组 5]', updatedAt: 1000 },
    ], ['session-dsh-1'])
    const env = { ...fixture.env, DSH_SESSION_ID: 'session-dsh-1' }
    const snap = await runPeer(['pool', '--project', fixture.project, '--json'], env, fixture.project)
    assert.equal(snap.code, 0, snap.stderr)
    const snapBody = JSON.parse(snap.stdout)
    assert.equal(snapBody.pool_total, 5) // 未归档全算（含 ungrouped）
    assert.equal(snapBody.reusable_total, 0)
    assert.equal(snapBody.ungrouped.length, 5)
    const refused = await runPeer(['send', '--pool', '没空闲池', '--project', fixture.project, '--no-reply', '--json', '--pool-wait', '0'], env, fixture.project)
    assert.equal(refused.code, 1)
    const body = JSON.parse(refused.stdout)
    assert.equal(body.reason, 'ungrouped')
    assert.match(body.message, /ungrouped/)
    assert.match(body.message, /blocked/)
    assert.equal(fixture.dshState.createRequests, undefined)
    assert.equal(fixture.dshState.pool.prompts, undefined)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: send --pool 连续派发各取一个 idle 会话、不重复占用（第三次失败）', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-a', title: '[awf] [im] [旧任务 A]', updatedAt: 2000 },
      { sessionId: 'session-awf-b', title: '[awf] [im] [旧任务 B]', updatedAt: 1000 },
    ])
    const env = { ...fixture.env, AWF_PEER_POOL_LIMIT: '2' }
    const first = await runPeer(['send', '--pool', 'A 任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], env, fixture.project)
    assert.equal(first.code, 0, first.stderr)
    assert.equal(JSON.parse(first.stdout).session_id, 'session-awf-a')
    const second = await runPeer(['send', '--pool', 'B 任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], env, fixture.project)
    assert.equal(second.code, 0, second.stderr)
    assert.equal(JSON.parse(second.stdout).session_id, 'session-awf-b')
    const third = await runPeer(['send', '--pool', 'C 任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json', '--pool-wait', '0'], env, fixture.project)
    assert.equal(third.code, 1)
    assert.match(third.stderr, /没有可用的 \[awf\] 空闲会话/)
    assert.deepEqual(fixture.dshState.pool.prompts.map((p) => p.sessionId), ['session-awf-a', 'session-awf-b'])
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-awf-a').title, '[awf] [tester] [A 任务]')
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-awf-b').title, '[awf] [tester] [B 任务]')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: send --pool 在 DSH running 尚未翻转时写本地 claim，第二次选另一个，第三次列 claimed', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-c', title: '[awf] [im] [旧任务 C]', updatedAt: 2000 },
      { sessionId: 'session-awf-d', title: '[awf] [im] [旧任务 D]', updatedAt: 1000 },
    ])
    const env = { ...fixture.env, AWF_PEER_POOL_LIMIT: '2' }
    fixture.dshState.pool.stayIdleOnPrompt = true
    const first = await runPeer(['send', '--pool', 'C 任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], env, fixture.project)
    assert.equal(first.code, 0, first.stderr)
    const firstBody = JSON.parse(first.stdout)
    assert.equal(firstBody.session_id, 'session-awf-c')
    assert.equal(firstBody.pool.claim, 'local')
    const claimFile = JSON.parse(readFileSync(join(fixture.env.AWF_PEER_HOME, 'pool_claims.json'), 'utf8'))
    assert.ok(claimFile.claims['session-awf-c'])
    assert.equal(claimFile.claims['session-awf-c'].task_id, firstBody.task_id)

    // c 在 DSH 侧仍是 idle，但本地 claim 挡住 → 第二次应选 d
    const second = await runPeer(['send', '--pool', 'D 任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], env, fixture.project)
    assert.equal(second.code, 0, second.stderr)
    const secondBody = JSON.parse(second.stdout)
    assert.equal(secondBody.session_id, 'session-awf-d')
    assert.equal(secondBody.pool.claim, 'local')

    const third = await runPeer(['send', '--pool', 'E 任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json', '--pool-wait', '0'], env, fixture.project)
    assert.equal(third.code, 1)
    const refused = JSON.parse(third.stdout)
    assert.equal(refused.pool.claimed.length, 2)
    assert.deepEqual(refused.pool.claimed.map((s) => s.session_id).sort(), ['session-awf-c', 'session-awf-d'])
    assert.deepEqual(fixture.dshState.pool.prompts.map((p) => p.sessionId), ['session-awf-c', 'session-awf-d'])
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: send --pool 标题默认取票据「派发者/任务」行，--title 可覆盖，显式 [awf] 标题原样使用', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-t1', title: '[awf] [im] [旧 1]', updatedAt: 3000 },
      { sessionId: 'session-awf-t2', title: '[awf] [im] [旧 2]', updatedAt: 2000 },
      { sessionId: 'session-awf-t3', title: '[awf] [im] [旧 3]', updatedAt: 1000 },
    ])
    const ticket = '【agent-manager 派发 · DEV-005 恢复会话池】\n派发者：agent-manager\n任务：恢复 [awf] 会话复用池\n\n详细说明……'
    const first = await runPeer(['send', '--pool', ticket, '--project', fixture.project, '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(first.code, 0, first.stderr)
    const firstBody = JSON.parse(first.stdout)
    assert.equal(firstBody.session_id, 'session-awf-t1')
    assert.equal(firstBody.title, '[awf] [agent-manager] [恢复 awf 会话复用池]')

    const second = await runPeer(['send', '--pool', '随便一个任务', '--project', fixture.project, '--title', '自定义短标题', '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(second.code, 0, second.stderr)
    const secondBody = JSON.parse(second.stdout)
    assert.equal(secondBody.session_id, 'session-awf-t2')
    assert.equal(secondBody.title, '[awf] [project] [自定义短标题]')

    const third = await runPeer(['send', '--pool', '随便一个任务', '--project', fixture.project, '--title', '[awf] [x] [保持原样]', '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(third.code, 0, third.stderr)
    const thirdBody = JSON.parse(third.stdout)
    assert.equal(thirdBody.session_id, 'session-awf-t3')
    assert.equal(thirdBody.title, '[awf] [x] [保持原样]')

    // 派发后标题已写入 DSH（改名+派发顺序正确：renames 先于 prompt 的记录通过 title 体现）
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-awf-t1').title, '[awf] [agent-manager] [恢复 awf 会话复用池]')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

function markDshArchived(fixture, sessionIds) {
  const dir = join(fixture.env.DSH_HOME, 'storages')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'workspace.json'), JSON.stringify({ global: { archivedSessionIds: sessionIds } }))
}

test('awf-peer: 已归档的 [awf] 会话进 archived 桶，不进 idle、不被 --pool 选中', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-arch', title: '[awf] [im] [已归档的旧任务]', updatedAt: 3000 },
      { sessionId: 'session-awf-fresh', title: '[awf] [im] [能跑的旧任务]', updatedAt: 1000 },
    ])
    markDshArchived(fixture, ['session-awf-arch'])

    const pool = await runPeer(['pool', '--project', fixture.project, '--json'], fixture.env, fixture.project)
    assert.equal(pool.code, 0, pool.stderr)
    const snapshot = JSON.parse(pool.stdout)
    assert.equal(snapshot.pool_total, 1) // 已归档的 [awf] 会话只进 archived，不计入 pool_total 上限
    assert.equal(snapshot.reusable_total, 1)
    assert.deepEqual(snapshot.archived.map((s) => s.session_id), ['session-awf-arch'])
    assert.deepEqual(snapshot.idle.map((s) => s.session_id), ['session-awf-fresh'])
    assert.equal(snapshot.archived[0].status, 'archived')
    assert.equal(snapshot.available, true)

    const sent = await runPeer(['send', '--pool', '做个小任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(sent.code, 0, sent.stderr)
    const task = JSON.parse(sent.stdout)
    assert.equal(task.session_id, 'session-awf-fresh')
    assert.equal(fixture.dshState.pool.prompts.length, 1)
    assert.equal(fixture.dshState.pool.prompts[0].sessionId, 'session-awf-fresh')

    // 唯一会话已归档：归档不计入池上限/候选（reusable_total 0），可新建 [awf] 会话
    const secondFixture = await makeFixture()
    try {
      seedAwfPool(secondFixture, [
        { sessionId: 'session-awf-only-arch', title: '[awf] [im] [唯一但已归档]', updatedAt: 3000 },
      ])
      markDshArchived(secondFixture, ['session-awf-only-arch'])
      const env = { ...secondFixture.env, AWF_PEER_POOL_LIMIT: '1' }
      const snap2 = await runPeer(['pool', '--project', secondFixture.project, '--json'], env, secondFixture.project)
      assert.equal(snap2.code, 0, snap2.stderr)
      const snapBody = JSON.parse(snap2.stdout)
      assert.equal(snapBody.reusable_total, 0)
      assert.equal(snapBody.pool_total, 0) // 只有已归档 → 不计入上限
      assert.deepEqual(snapBody.archived.map((s) => s.session_id), ['session-awf-only-arch'])
      assert.equal(snapBody.available, false)
      const created = await runPeer(['send', '--pool', '做个小任务', '--project', secondFixture.project, '--sender', 'tester', '--no-reply', '--json'], env, secondFixture.project)
      assert.equal(created.code, 0, created.stderr)
      const body = JSON.parse(created.stdout)
      assert.equal(body.session_id, 'session-created-1')
      assert.equal(body.pool.created, true)
      assert.deepEqual(body.pool.archived, [])
      assert.equal(secondFixture.dshState.createRequests.length, 1)
      assert.deepEqual(secondFixture.dshState.pool.prompts.map((p) => p.sessionId), ['session-created-1'])
    } finally {
      secondFixture.dshServer.close()
      rmSync(secondFixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    }
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 上下文阈值（70% warn / 80% reclaim）→ 先复用 ok、再 warn，reclaim 的 idle 归档后新建', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-high', title: '[awf] [im] [过长会话]', updatedAt: 3000, contextPressure: { pressureTokens: 850000, projectedTokens: 850000, contextWindow: 1000000 } },
      { sessionId: 'session-awf-warn', title: '[awf] [im] [告警会话]', updatedAt: 2000, contextPressure: { pressureTokens: 700000, projectedTokens: 700000, contextWindow: 1000000 } },
      { sessionId: 'session-awf-ok', title: '[awf] [im] [健康会话]', updatedAt: 1000, contextPressure: { pressureTokens: 120000, projectedTokens: 120000, contextWindow: 1000000 } },
    ])
    const pool = await runPeer(['pool', '--project', fixture.project, '--json'], fixture.env, fixture.project)
    assert.equal(pool.code, 0, pool.stderr)
    const snapshot = JSON.parse(pool.stdout)
    const states = Object.fromEntries(snapshot.idle.map((item) => [item.session_id, item.context && item.context.state]))
    assert.equal(states['session-awf-high'], 'reclaim')
    assert.equal(states['session-awf-warn'], 'warn')
    assert.equal(states['session-awf-ok'], 'ok')
    const human = await runPeer(['pool', '--project', fixture.project], fixture.env, fixture.project)
    assert.equal(human.code, 0, human.stderr)
    assert.match(human.stdout, /ctx 85%!!/)
    assert.match(human.stdout, /ctx 70%!/)

    const first = await runPeer(['send', '--pool', '任务一', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(first.code, 0, first.stderr)
    assert.equal(JSON.parse(first.stdout).session_id, 'session-awf-ok')
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-awf-ok').title, '[awf] [tester] [任务一]')

    const second = await runPeer(['send', '--pool', '任务二', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(second.code, 0, second.stderr)
    assert.equal(JSON.parse(second.stdout).session_id, 'session-awf-warn')

    const third = await runPeer(['send', '--pool', '任务三', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(third.code, 0, third.stderr)
    const thirdBody = JSON.parse(third.stdout)
    assert.equal(thirdBody.session_id, 'session-created-1')
    assert.equal(thirdBody.pool.created, true)
    assert.deepEqual(fixture.dshState.archivedRequests, ['session-awf-high'])
    assert.equal(fixture.dshState.createRequests.length, 1)
    assert.equal(fixture.dshState.createRequests[0].workspaceId, 'workspace-test-1')
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-created-1').title, '[awf] [tester] [任务三]')
    assert.deepEqual(fixture.dshState.pool.prompts.map((p) => p.sessionId), ['session-awf-ok', 'session-awf-warn', 'session-created-1'])
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: projectedTokens + 任务包超过安全余量线（默认 15%）判 reclaim', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-proj', title: '[awf] [im] [预计超线]', updatedAt: 1000, contextPressure: { pressureTokens: 700000, projectedTokens: 900000, contextWindow: 1000000 } },
    ])
    const pool = await runPeer(['pool', '--project', fixture.project, '--json'], fixture.env, fixture.project)
    assert.equal(pool.code, 0, pool.stderr)
    assert.equal(JSON.parse(pool.stdout).idle[0].context.state, 'reclaim')
    const relaxed = await runPeer(['pool', '--project', fixture.project, '--json'], { ...fixture.env, AWF_PEER_CONTEXT_SAFETY_MARGIN: '0.001' }, fixture.project)
    assert.equal(relaxed.code, 0, relaxed.stderr)
    assert.equal(JSON.parse(relaxed.stdout).idle[0].context.state, 'warn')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 任务包预估计入安全余量 → 65% idle + 大任务包判 reclaim，归档并新建派发', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-65', title: '[awf] [im] [六五会话]', updatedAt: 1000, contextPressure: { pressureTokens: 65000, projectedTokens: 65000, contextWindow: 100000 } },
    ])
    const pool = await runPeer(['pool', '--project', fixture.project, '--json'], fixture.env, fixture.project)
    assert.equal(pool.code, 0, pool.stderr)
    const idle = JSON.parse(pool.stdout).idle[0]
    assert.equal(idle.context.state, 'ok')
    assert.equal(idle.context.taskTokens, 0)

    // 仅 65% < 80%：没有任务包时 ok。20000 个 CJK 字 ≈ 20000 token，
    // projected(65000) + task(20000) = 85000 >= 100000 × (1 - 15%) → reclaim。
    const big = '任'.repeat(20000)
    const sent = await runPeer(['send', '--pool', big, '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(sent.code, 0, sent.stderr)
    const body = JSON.parse(sent.stdout)
    assert.equal(body.session_id, 'session-created-1')
    assert.equal(body.pool.created, true)
    assert.deepEqual(fixture.dshState.archivedRequests, ['session-awf-65'])
    assert.deepEqual(fixture.dshState.pool.prompts.map((p) => p.sessionId), ['session-created-1'])
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 池可复用数超过上限 5 时先归档最旧 idle 再复用', async () => {
  const fixture = await makeFixture()
  try {
    const sessions = []
    for (let i = 1; i <= 6; i++) {
      sessions.push({ sessionId: 'session-awf-' + i, title: '[awf] [im] [旧' + i + ']', updatedAt: i * 100 })
    }
    seedAwfPool(fixture, sessions)
    const sent = await runPeer(['send', '--pool', '新任务', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json'], fixture.env, fixture.project)
    assert.equal(sent.code, 0, sent.stderr)
    const body = JSON.parse(sent.stdout)
    assert.deepEqual(fixture.dshState.archivedRequests, ['session-awf-1'])
    assert.equal(body.session_id, 'session-awf-6')
    assert.equal(fixture.dshState.pool.sessions.find((s) => s.sessionId === 'session-awf-6').title, '[awf] [tester] [新任务]')
    assert.equal(fixture.dshState.createRequests, undefined)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 池全 busy 时 --pool-wait 等待空闲后复用（不新建、不占用 running）', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-wait', title: '[awf] [im] [等空闲]', updatedAt: 100, running: true, autoReply: true },
    ])
    const env = { ...fixture.env, AWF_PEER_POOL_LIMIT: '1' }
    const sent = await runPeer(['send', '--pool', '等空闲', '--project', fixture.project, '--sender', 'tester', '--no-reply', '--json', '--pool-wait', '15'], env, fixture.project)
    assert.equal(sent.code, 0, sent.stderr)
    const body = JSON.parse(sent.stdout)
    assert.equal(body.session_id, 'session-awf-wait')
    assert.equal((fixture.dshState.createRequests || []).length, 0)
    assert.equal(fixture.dshState.pool.sessions[0].title, '[awf] [tester] [等空闲]')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 池任务上下文超限 → 自动归档旧会话、新建 [awf] 会话并重试一次成功', async () => {
  const fixture = await makeFixture()
  try {
    seedAwfPool(fixture, [
      { sessionId: 'session-awf-ov', title: '[awf] [im] [超限任务]', updatedAt: 1000, overflowAfterPrompt: true,
        contextPressure: { pressureTokens: 500000, projectedTokens: 500000, contextWindow: 1000000 } },
    ])
    const sent = await runPeer(['send', '--pool', '超限任务', '--project', fixture.project, '--sender', 'tester', '--wait', '--timeout', '25', '--json'], fixture.env, fixture.project)
    assert.equal(sent.code, 0, sent.stderr)
    const body = JSON.parse(sent.stdout)
    assert.equal(body.session_id, 'session-created-1')
    assert.equal(body.overflow_retry.from, 'session-awf-ov')
    assert.deepEqual(fixture.dshState.archivedRequests, ['session-awf-ov'])
    assert.match(body.result || '', /auto reply/)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: OpenCode 池：idle/running/archived/skipped-self 分类，--pool 改名派发并只占 idle', async () => {
  const fixture = await makeFixture()
  try {
    const other = join(fixture.base, 'other-project-oc')
    mkdirSync(other, { recursive: true })
    const st = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    const pdir = realpathSync(fixture.project)
    st.sessions = [
      { id: 'ses_awf_idle', title: '[awf] [im] [旧任务]', directory: pdir, time: { created: 100, updated: 5000 } },
      { id: 'ses_awf_busy', title: '[awf] [uxrsample] [忙]', directory: pdir, time: { created: 100, updated: 6000 } },
      { id: 'ses_awf_archived', title: '[awf] [im] [已归档]', directory: pdir, time: { created: 100, updated: 7000, archived: 7000 } },
      { id: 'ses_awf_self', title: '[awf] [lead] [本会话]', directory: pdir, time: { created: 100, updated: 8000 } },
      { id: 'ses_plain', title: '普通会话', directory: pdir, time: { created: 100, updated: 9000 } },
      { id: 'ses_child', title: '[awf] [im] [子会话]', directory: pdir, parentID: 'ses_awf_idle', time: { created: 100, updated: 9500 } },
      { id: 'ses_other', title: '[awf] [im] [别的项目]', directory: other, time: { created: 100, updated: 9600 } },
    ]
    st.active = { ses_awf_busy: { type: 'running' } }
    st.context_usage = { ses_awf_idle: { estimatedTotal: 10000, limit: 100000 } }
    writeFileSync(fixture.ocState, JSON.stringify(st))

    const env = { ...fixture.env, OPENCODE_SESSION_ID: 'ses_awf_self' }
    const pool = await runPeer(['pool', '--client', 'opencode', '--project', fixture.project, '--json'], env, fixture.project)
    assert.equal(pool.code, 0, pool.stderr)
    const snapshot = JSON.parse(pool.stdout)
    assert.equal(snapshot.client, 'opencode')
    assert.deepEqual(snapshot.idle.map((s) => s.session_id), ['ses_awf_idle'])
    assert.deepEqual(snapshot.running.map((s) => s.session_id), ['ses_awf_busy'])
    assert.deepEqual(snapshot.archived.map((s) => s.session_id), ['ses_awf_archived'])
    assert.deepEqual(snapshot.skipped_self.map((s) => s.session_id), ['ses_awf_self'])
    assert.equal(snapshot.pool_total, 3)
    assert.equal(snapshot.reusable_total, 2)
    assert.equal(snapshot.idle[0].context.percent, 10)
    assert.equal(snapshot.idle[0].context.state, 'ok')

    const sent = await runPeer(
      ['send', '--pool', '做个小任务', '--project', fixture.project, '--client', 'opencode',
        '--sender', 'tester', '--no-reply', '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const task = JSON.parse(sent.stdout)
    assert.equal(task.client, 'opencode')
    assert.equal(task.session_id, 'ses_awf_idle')
    assert.equal(task.title, '[awf] [tester] [做个小任务]')
    assert.equal(task.pool.previous_title, '[awf] [im] [旧任务]')
    assert.match(task.result || '', /opencode reply: 做个小任务/)
    const after = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    assert.equal(after.sessions.find((s) => s.id === 'ses_awf_idle').title, '[awf] [tester] [做个小任务]')
    assert.equal(after.sessions.find((s) => s.id === 'ses_awf_busy').title, '[awf] [uxrsample] [忙]')

    // 第二轮：把已完成的 idle 也标成 running（全忙）→ 全忙池未满 5 时新建；不占用 running
    const st2 = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    st2.active = { ses_awf_busy: { type: 'running' }, ses_awf_idle: { type: 'running' } }
    writeFileSync(fixture.ocState, JSON.stringify(st2))
    const second = await runPeer(
      ['send', '--pool', '第二个任务', '--project', fixture.project, '--client', 'opencode',
        '--sender', 'tester', '--no-reply', '--json'],
      env, fixture.project,
    )
    assert.equal(second.code, 0, second.stderr)
    const body2 = JSON.parse(second.stdout)
    assert.equal(body2.pool.created, true)
    assert.match(body2.session_id, /^ses_sync_/)
    assert.equal(body2.pool.previous_title, '[awf] [tester] [第二个任务]')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: Codex 池：threads 表分类、token_count 上下文、--pool 改名派发并排除 archived', async () => {
  const fixture = await makeFixture()
  try {
    const other = join(fixture.base, 'other-project-codex')
    mkdirSync(other, { recursive: true })
    const rollDir = join(fixture.codexHome, 'sessions', '2026', '12', '25')
    mkdirSync(rollDir, { recursive: true })
    const id = (n) => '01a2b3c4-0000-7000-8000-' + String(n).padStart(12, '0')
    const addThread = (sid, name, { cwd = fixture.project, archived = 0, updatedAt = 1700000000, events = [] } = {}) => {
      const path = join(rollDir, `rollout-2026-12-25T10-00-00-${sid}.jsonl`)
      const lines = [
        { type: 'session_meta', payload: { session_id: sid, id: sid, cwd, timestamp: '2026-12-25T10:00:00Z' } },
        { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: name }] } },
        ...events,
      ]
      writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
      return path
    }
    const insertThread = (sid, name, path, archived, updatedAt, cwd = fixture.project, source = 'user') => {
      const db = new DatabaseSync(fixture.codexStateDb)
      db.prepare('INSERT INTO threads (id, name, cwd, archived, rollout_path, updated_at, thread_source) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(sid, name, cwd, archived, path, updatedAt, source)
      db.close()
    }
    const idleId = id(1)
    const busyId = id(2)
    const archivedId = id(3)
    const selfId = id(4)
    const otherId = id(5)
    const plainId = id(6)
    const idlePath = addThread(idleId, '[awf] [im] [旧任务]', {
      updatedAt: 1700000001,
      events: [
        { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 10000 }, model_context_window: 100000 } } },
        { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'old' } },
      ],
    })
    insertThread(idleId, '[awf] [im] [旧任务]', idlePath, 0, 1700000001)
    const busyPath = addThread(busyId, '[awf] [uxrsample] [忙]', {
      updatedAt: 1700000002,
      events: [{ type: 'event_msg', payload: { type: 'task_started' } }],
    })
    insertThread(busyId, '[awf] [uxrsample] [忙]', busyPath, 0, 1700000002)
    const archivedPath = addThread(archivedId, '[awf] [im] [已归档]', { updatedAt: 1700000003 })
    insertThread(archivedId, '[awf] [im] [已归档]', archivedPath, 1, 1700000003)
    const selfPath = addThread(selfId, '[awf] [lead] [本会话]', { updatedAt: 1700000004 })
    insertThread(selfId, '[awf] [lead] [本会话]', selfPath, 0, 1700000004)
    const otherPath = addThread(otherId, '[awf] [im] [别的项目]', { cwd: other, updatedAt: 1700000005 })
    insertThread(otherId, '[awf] [im] [别的项目]', otherPath, 0, 1700000005, other)
    const plainPath = addThread(plainId, 'pet-worker codex', { updatedAt: 1700000006 })
    insertThread(plainId, 'pet-worker codex', plainPath, 0, 1700000006)
    // 子代理线程（thread_source=subagent）即使以 [awf] 开头也不得进入池（验收 1 要求跳过子会话）。
    const subagentId = id(7)
    const subagentPath = addThread(subagentId, '[awf] [im] [子代理]', { updatedAt: 1700000007 })
    insertThread(subagentId, '[awf] [im] [子代理]', subagentPath, 0, 1700000007, fixture.project, 'subagent')
    const guardianId = id(8)
    const guardianPath = addThread(guardianId, '[awf] [im] [guardian]', { updatedAt: 1700000008 })
    insertThread(guardianId, '[awf] [im] [guardian]', guardianPath, 0, 1700000008, fixture.project, 'guardian_review')

    const env = { ...fixture.env, CODEX_THREAD_ID: selfId }
    const pool = await runPeer(['pool', '--client', 'codex', '--project', fixture.project, '--json'], env, fixture.project)
    assert.equal(pool.code, 0, pool.stderr)
    const snapshot = JSON.parse(pool.stdout)
    assert.equal(snapshot.client, 'codex')
    assert.deepEqual(snapshot.idle.map((s) => s.session_id), [idleId])
    assert.deepEqual(snapshot.running.map((s) => s.session_id), [busyId])
    assert.deepEqual(snapshot.archived.map((s) => s.session_id), [archivedId])
    assert.deepEqual(snapshot.skipped_self.map((s) => s.session_id), [selfId])
    assert.equal(snapshot.pool_total, 3)
    assert.equal(snapshot.reusable_total, 2)
    assert.equal(snapshot.idle[0].context.percent, 10)
    assert.equal(snapshot.idle[0].context.state, 'ok')

    const sent = await runPeer(
      ['send', '--pool', '做个小任务', '--project', fixture.project, '--client', 'codex',
        '--sender', 'tester', '--no-reply', '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const task = JSON.parse(sent.stdout)
    assert.equal(task.client, 'codex')
    assert.equal(task.session_id, idleId)
    assert.equal(task.title, '[awf] [tester] [做个小任务]')
    assert.equal(task.pool.previous_title, '[awf] [im] [旧任务]')
    assert.match(task.result || '', /codex reply: 做个小任务/)
    const db = new DatabaseSync(fixture.codexStateDb, { readOnly: true })
    const row = db.prepare('SELECT name FROM threads WHERE id = ?').get(idleId)
    db.close()
    assert.equal(row.name, '[awf] [tester] [做个小任务]')
    const busyDb = new DatabaseSync(fixture.codexStateDb, { readOnly: true })
    assert.equal(busyDb.prepare('SELECT name FROM threads WHERE id = ?').get(busyId).name, '[awf] [uxrsample] [忙]')
    busyDb.close()
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: OpenCode 池满 5 全忙等待不新建；idle 上下文过线时归档并新建替换', async () => {
  const fixture = await makeFixture()
  try {
    const pdir = realpathSync(fixture.project)
    const st0 = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    const ids = Array.from({ length: 5 }, (_, i) => 'ses_oc_full_' + i)
    st0.sessions = ids.map((sid, i) => ({
      id: sid, title: `[awf] [im] [满池 ${i}]`, directory: pdir,
      time: { created: 100, updated: 9000 - i },
    }))
    st0.active = Object.fromEntries(ids.map((sid) => [sid, { type: 'running' }]))
    st0.context_usage = {}
    writeFileSync(fixture.ocState, JSON.stringify(st0))

    const env = { ...fixture.env, OPENCODE_SESSION_ID: 'ses_oc_self' }
    const refused = await runPeer(
      ['send', '--pool', '满池任务', '--project', fixture.project, '--client', 'opencode',
        '--sender', 'tester', '--no-reply', '--json', '--pool-wait', '0'],
      env, fixture.project,
    )
    assert.equal(refused.code, 1)
    const body = JSON.parse(refused.stdout)
    assert.equal(body.reason, 'no-idle')
    assert.equal(body.pool.pool_total, 5)
    assert.equal(body.pool.running.length, 5)
    const afterBusy = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    assert.equal(afterBusy.sessions.length, 5)
    assert.equal(afterBusy.sync_sessions, undefined)

    // 全部 idle 但上下文都过回收线（>80%）→ 归档全部过线 idle，再新建一个替换
    const st1 = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    st1.active = {}
    st1.context_usage = Object.fromEntries(ids.map((sid) => [sid, { estimatedTotal: 95000, limit: 100000 }]))
    writeFileSync(fixture.ocState, JSON.stringify(st1))
    const replaced = await runPeer(
      ['send', '--pool', '过线任务', '--project', fixture.project, '--client', 'opencode',
        '--sender', 'tester', '--no-reply', '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(replaced.code, 0, replaced.stderr)
    const body2 = JSON.parse(replaced.stdout)
    assert.equal(body2.pool.created, true)
    assert.match(body2.session_id, /^ses_sync_/)
    assert.equal(body2.pool.archived.length, 5)
    const after = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    const live = after.sessions.filter((s) => !(s.time || {}).archived)
    assert.equal(live.length, 1)
    assert.equal(live[0].id, body2.session_id)
    assert.equal(live[0].title, '[awf] [tester] [过线任务]')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: OpenCode 池跨页（cursor 为 {previous,next} 对象，>200 会话时查到第二页）', async () => {
  const fixture = await makeFixture()
  try {
    const pdir = realpathSync(fixture.project)
    const st = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    st.sessions = []
    for (let i = 0; i < 204; i++) {
      st.sessions.push({
        id: 'ses_page_plain_' + i, title: '普通 ' + i, directory: pdir,
        time: { created: 100, updated: i },
      })
    }
    st.sessions.push({
      id: 'ses_page_awf', title: '[awf] [im] [第二页]', directory: pdir,
      time: { created: 100, updated: 50000 },
    })
    st.active = {}
    st.context_usage = {}
    writeFileSync(fixture.ocState, JSON.stringify(st))
    const env = { ...fixture.env, OPENCODE_SESSION_ID: 'ses_page_self' }
    const pool = await runPeer(['pool', '--client', 'opencode', '--project', fixture.project, '--json'], env, fixture.project)
    assert.equal(pool.code, 0, pool.stderr)
    const snap = JSON.parse(pool.stdout)
    assert.equal(snap.pool_total, 1)
    assert.deepEqual(snap.idle.map((s) => s.session_id), ['ses_page_awf'])
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 池上限 5 是 per (client, project)：DSH 满 5 不挡 OpenCode，OpenCode 满 5 不挡 DSH，archived 不计入', async () => {
  const fixture = await makeFixture()
  try {
    const pdir = realpathSync(fixture.project)
    const dshIds = Array.from({ length: 5 }, (_, i) => 'session-dsh-full-' + i)
    seedAwfPool(fixture, dshIds.map((sid, i) => ({
      sessionId: sid, title: `[awf] [im] [DSH 满池 ${i}]`, updatedAt: 9000 - i, running: true,
    })).concat([{ sessionId: 'session-dsh-full-arch', title: '[awf] [im] [DSH 已归档]', updatedAt: 100 }]))
    markDshArchived(fixture, ['session-dsh-full-arch'])
    const st = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    st.sessions = [
      { id: 'ses_oc_indep_idle', title: '[awf] [im] [OC 自己的池]', directory: pdir, time: { created: 100, updated: 5000 } },
      { id: 'ses_oc_indep_archived', title: '[awf] [im] [OC 已归档]', directory: pdir, time: { created: 100, updated: 6000, archived: 6500 } },
    ]
    st.active = {}
    st.context_usage = {}
    writeFileSync(fixture.ocState, JSON.stringify(st))

    const env = { ...fixture.env, DSH_SESSION_ID: 'session-awf-self-x', OPENCODE_SESSION_ID: 'ses_oc_self_x' }

    // DSH: 同项目 5 个未归档 [awf] 全 running → pool_total=5，满 5 等待不新建
    const dshSnap = await runPeer(['pool', '--project', fixture.project, '--client', 'dsh', '--json'], env, fixture.project)
    assert.equal(dshSnap.code, 0, dshSnap.stderr)
    const dep = JSON.parse(dshSnap.stdout)
    assert.equal(dep.pool_total, 5) // 5 个未归档；另 1 个 archived 不计入（不是 6）
    assert.equal(dep.limit, 5)
    assert.equal(dep.running.length, 5)
    assert.equal(dep.archived.length, 1)

    const dshFull = await runPeer(
      ['send', '--pool', 'DSH 满池任务', '--project', fixture.project, '--client', 'dsh',
        '--sender', 'tester', '--no-reply', '--json', '--pool-wait', '0'],
      env, fixture.project,
    )
    assert.equal(dshFull.code, 1)
    const dshBody = JSON.parse(dshFull.stdout)
    assert.equal(dshBody.reason, 'no-idle')
    assert.equal(dshBody.pool.pool_total, 5)

    // OpenCode 的池只算它自己：1 idle + 1 archived（archived 不计入）；DSH 的 5 个不算进来
    const ocSnap = await runPeer(['pool', '--project', fixture.project, '--client', 'opencode', '--json'], env, fixture.project)
    assert.equal(ocSnap.code, 0, ocSnap.stderr)
    const ocs = JSON.parse(ocSnap.stdout)
    assert.equal(ocs.pool_total, 1)
    assert.equal(ocs.limit, 5)
    assert.equal(ocs.archived.length, 1)
    assert.deepEqual(ocs.idle.map((s) => s.session_id), ['ses_oc_indep_idle'])

    // DSH 已满 5 不挡 OpenCode：仍复用它的 idle（不新建）
    const sentOc = await runPeer(
      ['send', '--pool', 'OC 独立池任务', '--project', fixture.project, '--client', 'opencode',
        '--sender', 'tester', '--no-reply', '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(sentOc.code, 0, sentOc.stderr)
    const ocTask = JSON.parse(sentOc.stdout)
    assert.equal(ocTask.session_id, 'ses_oc_indep_idle')
    assert.notEqual(ocTask.pool.created, true)

    // DSH 仍满 5：OpenCode 池空（只剩 archived，不计入）→ 仍可自动新建，不因 DSH 满 5 被挡
    const st1 = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    st1.sessions = [{ id: 'ses_oc_indep_archived', title: '[awf] [im] [OC 已归档]', directory: pdir, time: { created: 100, updated: 6000, archived: 6500 } }]
    st1.active = {}
    writeFileSync(fixture.ocState, JSON.stringify(st1))
    const ocCreated = await runPeer(
      ['send', '--pool', 'OC 新建任务', '--project', fixture.project, '--client', 'opencode',
        '--sender', 'tester', '--no-reply', '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(ocCreated.code, 0, ocCreated.stderr)
    const ocTask2 = JSON.parse(ocCreated.stdout)
    assert.equal(ocTask2.pool.created, true)
    assert.match(ocTask2.session_id, /^ses_sync_/)
    assert.equal(ocTask2.pool.pool_total, 1) // 新建后 OpenCode 池只有 1 个（archived 不计入）

    // 反向：OpenCode 满 5（全 running）不挡 DSH 新建；DSH 池空 → pool_total<5 自动新建
    const st2 = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    const ocIds = Array.from({ length: 5 }, (_, i) => 'ses_oc_full_indep_' + i)
    st2.sessions = ocIds.map((sid, i) => ({
      id: sid, title: `[awf] [im] [OC 满池 ${i}]`, directory: pdir, time: { created: 100, updated: 9000 - i },
    }))
    st2.active = Object.fromEntries(ocIds.map((sid) => [sid, { type: 'running' }]))
    writeFileSync(fixture.ocState, JSON.stringify(st2))
    seedAwfPool(fixture, [], ['session-dsh-1'])

    const ocFullSnap = await runPeer(['pool', '--project', fixture.project, '--client', 'opencode', '--json'], env, fixture.project)
    assert.equal(JSON.parse(ocFullSnap.stdout).pool_total, 5)

    const dshCreated = await runPeer(
      ['send', '--pool', 'DSH 独立池任务', '--project', fixture.project, '--client', 'dsh',
        '--sender', 'tester', '--no-reply', '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(dshCreated.code, 0, dshCreated.stderr)
    const dshTask = JSON.parse(dshCreated.stdout)
    assert.equal(dshTask.pool.created, true)
    assert.match(dshTask.session_id, /^session-/)
    assert.equal(dshTask.pool.pool_total, 1) // 新建后 DSH 池只有 1 个，不是 5+1

    // OpenCode 仍满 5：模拟 DSH 首轮结束回到 idle → DSH 仍可复用自己这个 idle（不被 OpenCode 满池挡住）
    fixture.dshState.pool.sessions.find((s) => s.sessionId === dshTask.session_id).running = false
    const dshReuse = await runPeer(
      ['send', '--pool', 'DSH 独立池复用任务', '--project', fixture.project, '--client', 'dsh',
        '--sender', 'tester', '--no-reply', '--json'],
      env, fixture.project,
    )
    assert.equal(dshReuse.code, 0, dshReuse.stderr)
    const dshTask2 = JSON.parse(dshReuse.stdout)
    assert.equal(dshTask2.session_id, dshTask.session_id)
    assert.notEqual(dshTask2.pool.created, true)
    assert.equal(dshTask2.pool.pool_total, 1)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

function writeClaudeTranscript(fixture, sessionId, title, options = {}) {
  const cwd = options.cwd || realpathSync(fixture.project)
  const dir = join(fixture.claudeHome, 'projects', 'claude-tests')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${sessionId}.jsonl`)
  const usage = options.usage || { input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 10 }
  const lines = [
    { type: 'user', cwd, sessionId, message: { role: 'user', content: 'old claude task' }, timestamp: '2026-12-25T10:00:00Z' },
    { type: 'custom-title', customTitle: title, sessionId, cwd },
    { type: 'assistant', cwd, sessionId, message: { role: 'assistant', model: options.model || 'claude-sonnet-4-5', content: [{ type: 'text', text: 'old claude reply' }], usage }, timestamp: '2026-12-25T10:00:01Z' },
  ]
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
  if (options.mtimeMs) {
    const when = new Date(options.mtimeMs)
    utimesSync(path, when, when)
  }
  return path
}

test('awf-peer: Claude Code 直发 --wait：idle 先 stop 再同 sessionId resume，read 读转录', async () => {
  const fixture = await makeFixture()
  try {
    const st = JSON.parse(readFileSync(fixture.claudeState, 'utf8'))
    st.agents = [{
      id: fixture.claudeSession.slice(0, 8), sessionId: fixture.claudeSession,
      name: 'pet-worker claude', status: 'idle', state: 'blocked', pid: null,
      cwd: fixture.project, kind: 'background',
    }]
    writeFileSync(fixture.claudeState, JSON.stringify(st))
    const before = readFileSync(fixture.claudeTranscript, 'utf8').trim().split('\n').length
    const res = await runPeer(
      ['send', `claude:${fixture.claudeSession}`, 'fix claude', '--project', fixture.project,
        '--no-reply', '--wait', '--timeout', '10', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(res.code, 0, res.stderr)
    const done = JSON.parse(res.stdout)
    assert.equal(done.client, 'claude')
    assert.equal(done.session_id, fixture.claudeSession)
    assert.equal(done.status, 'done')
    assert.match(done.result, /claude reply: fix claude/)
    assert.equal(readFileSync(fixture.claudeTranscript, 'utf8').trim().split('\n').length, before + 2)
    const calls = JSON.parse(readFileSync(fixture.claudeState, 'utf8')).calls.map((call) => call.join(' '))
    assert.ok(calls.includes(`stop ${fixture.claudeSession.slice(0, 8)}`), calls.join('\n'))
    assert.ok(calls.some((call) => call.startsWith(`--bg --resume ${fixture.claudeSession} `)), calls.join('\n'))

    const read = await runPeer(
      ['read', `claude:${fixture.claudeSession}`, '--project', fixture.project, '--last', '2', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(read.code, 0, read.stderr)
    const messages = JSON.parse(read.stdout)
    assert.ok(messages.some((m) => m.role === 'assistant' && /claude reply: fix claude/.test(m.text)))
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: Claude Code busy 拒绝派发，不改转录', async () => {
  const fixture = await makeFixture()
  try {
    const st = JSON.parse(readFileSync(fixture.claudeState, 'utf8'))
    st.agents = [{
      id: fixture.claudeSession.slice(0, 8), sessionId: fixture.claudeSession,
      name: 'pet-worker claude', status: 'busy', state: 'working', pid: 1234,
      cwd: fixture.project, kind: 'background',
    }]
    writeFileSync(fixture.claudeState, JSON.stringify(st))
    const before = readFileSync(fixture.claudeTranscript, 'utf8')
    const res = await runPeer(
      ['send', `claude:${fixture.claudeSession}`, 'should not send', '--project', fixture.project,
        '--no-reply', '--wait', '--timeout', '2', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(res.code, 1)
    assert.match(res.stderr, /正在运行|busy/)
    assert.equal(readFileSync(fixture.claudeTranscript, 'utf8'), before)
    const calls = JSON.parse(readFileSync(fixture.claudeState, 'utf8')).calls
    assert.ok(!calls.some((call) => call[0] === '--bg'))
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: Claude Code list 发现 + 无回传能力时要求 --no-reply（--reply-to claude 被拒）', async () => {
  const fixture = await makeFixture()
  try {
    const listed = await runPeer(
      ['list', '--client', 'claude', '--project', fixture.project, '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(listed.code, 0, listed.stderr)
    const sessions = JSON.parse(listed.stdout)
    const claude = sessions.find((s) => s.session_id === fixture.claudeSession)
    assert.ok(claude, listed.stdout)
    assert.equal(claude.client, 'claude')
    assert.equal(claude.title, 'pet-worker claude')
    assert.equal(claude.status, 'idle')

    const before = readFileSync(fixture.claudeState, 'utf8')
    const fromClaude = { ...fixture.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: fixture.claudeSession }
    const missingNoReply = await runPeer(
      ['send', `claude:${fixture.claudeSession}`, 'must refuse', '--project', fixture.project, '--json'],
      fromClaude, fixture.project,
    )
    assert.equal(missingNoReply.code, 1)
    assert.match(missingNoReply.stderr, /--no-reply/)
    const badReply = await runPeer(
      ['send', `claude:${fixture.claudeSession}`, 'must refuse', '--project', fixture.project,
        '--reply-to', `claude:${fixture.claudeSession}`, '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(badReply.code, 1)
    assert.match(badReply.stderr, /--no-reply/)
    assert.equal(readFileSync(fixture.claudeState, 'utf8'), before)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: Claude Code 池：idle/running/archived/skipped-self 分类、estimated 上下文，--pool 复用并改标题', async () => {
  const fixture = await makeFixture()
  try {
    const ids = {
      idle: 'c1000000-0000-4000-8000-000000000001',
      busy: 'c1000000-0000-4000-8000-000000000002',
      archived: 'c1000000-0000-4000-8000-000000000003',
      self: 'c1000000-0000-4000-8000-000000000004',
      plain: 'c1000000-0000-4000-8000-000000000005',
      other: 'c1000000-0000-4000-8000-000000000006',
    }
    const other = join(fixture.base, 'other-project-claude')
    mkdirSync(other, { recursive: true })
    const idlePath = writeClaudeTranscript(fixture, ids.idle, '[awf] [im] [旧任务]', {
      usage: { input_tokens: 100000 }, model: 'glm-4.6', mtimeMs: Date.now() - 5000,
    })
    writeClaudeTranscript(fixture, ids.busy, '[awf] [uxrsample] [忙]', { mtimeMs: Date.now() - 4000 })
    writeClaudeTranscript(fixture, ids.archived, '[awf] [im] [已归档]', { mtimeMs: Date.now() - 3000 })
    writeClaudeTranscript(fixture, ids.self, '[awf] [lead] [本会话]', { mtimeMs: Date.now() - 2000 })
    writeClaudeTranscript(fixture, ids.plain, 'pet-worker claude', { mtimeMs: Date.now() - 1000 })
    writeClaudeTranscript(fixture, ids.other, '[awf] [im] [别的项目]', { cwd: other, mtimeMs: Date.now() })

    mkdirSync(fixture.env.AWF_PEER_HOME, { recursive: true })
    writeFileSync(join(fixture.env.AWF_PEER_HOME, 'claude-archived.json'), JSON.stringify({ [ids.archived]: 123 }))
    const st = JSON.parse(readFileSync(fixture.claudeState, 'utf8'))
    st.agents = [{
      id: ids.busy.slice(0, 8), sessionId: ids.busy, name: '[awf] [uxrsample] [忙]',
      status: 'busy', state: 'working', pid: 4242, cwd: fixture.project, kind: 'background',
    }]
    writeFileSync(fixture.claudeState, JSON.stringify(st))

    const env = { ...fixture.env, CLAUDE_SESSION_ID: ids.self }
    const pool = await runPeer(['pool', '--client', 'claude', '--project', fixture.project, '--json'], env, fixture.project)
    assert.equal(pool.code, 0, pool.stderr)
    const snapshot = JSON.parse(pool.stdout)
    assert.equal(snapshot.client, 'claude')
    assert.deepEqual(snapshot.idle.map((s) => s.session_id), [ids.idle])
    assert.deepEqual(snapshot.running.map((s) => s.session_id), [ids.busy])
    assert.deepEqual(snapshot.archived.map((s) => s.session_id), [ids.archived])
    assert.deepEqual(snapshot.skipped_self.map((s) => s.session_id), [ids.self])
    assert.equal(snapshot.pool_total, 3)
    assert.equal(snapshot.reusable_total, 2)
    assert.equal(snapshot.idle[0].context.percent, 10)
    assert.equal(snapshot.idle[0].context.contextWindow, 1000000)
    assert.equal(snapshot.idle[0].context.state, 'ok')
    assert.equal(snapshot.idle[0].context.estimated, true)

    const sent = await runPeer(
      ['send', '--pool', '做个小任务', '--project', fixture.project, '--client', 'claude',
        '--sender', 'tester', '--no-reply', '--wait', '--timeout', '15', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const task = JSON.parse(sent.stdout)
    assert.equal(task.client, 'claude')
    assert.equal(task.session_id, ids.idle)
    assert.equal(task.title, '[awf] [tester] [做个小任务]')
    assert.equal(task.pool.previous_title, '[awf] [im] [旧任务]')
    assert.equal(task.pool.created, false)
    assert.match(task.result || '', /claude reply: 做个小任务/)
    const titleRecords = readFileSync(idlePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      .filter((record) => record.type === 'custom-title').map((record) => record.customTitle)
    assert.ok(titleRecords.includes('[awf] [tester] [做个小任务]'))

    const after = JSON.parse(readFileSync(fixture.claudeState, 'utf8'))
    const idleAgent = after.agents.find((entry) => entry.sessionId === ids.idle)
    assert.ok(idleAgent, '复用 idle 后应留下 agents 行')
    assert.equal(idleAgent.name, '[awf] [tester] [做个小任务]')
    const again = await runPeer(['pool', '--client', 'claude', '--project', fixture.project, '--json'], env, fixture.project)
    assert.equal(again.code, 0, again.stderr)
    assert.equal(JSON.parse(again.stdout).idle[0].title, '[awf] [tester] [做个小任务]')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: Claude Code 池满 5 全忙等待不新建；上下文过线归档并新建替换', async () => {
  const fixture = await makeFixture()
  try {
    const ids = Array.from({ length: 5 }, (_, i) => `c2000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    for (const [i, sid] of ids.entries()) {
      writeClaudeTranscript(fixture, sid, `[awf] [im] [满池 ${i}]`, { mtimeMs: Date.now() - 5000 + i * 100 })
    }
    const st = JSON.parse(readFileSync(fixture.claudeState, 'utf8'))
    st.agents = ids.map((sid, i) => ({
      id: sid.slice(0, 8), sessionId: sid, name: `[awf] [im] [满池 ${i}]`,
      status: 'busy', state: 'working', pid: 5000 + i, cwd: fixture.project, kind: 'background',
    }))
    writeFileSync(fixture.claudeState, JSON.stringify(st))

    const env = { ...fixture.env, AWF_PEER_POOL_LIMIT: '5' }
    const refused = await runPeer(
      ['send', '--pool', '满池任务', '--project', fixture.project, '--client', 'claude',
        '--sender', 'tester', '--no-reply', '--json', '--pool-wait', '0'],
      env, fixture.project,
    )
    assert.equal(refused.code, 1)
    const body = JSON.parse(refused.stdout)
    assert.equal(body.reason, 'no-idle')
    assert.equal(body.pool.pool_total, 5)
    assert.equal(body.pool.running.length, 5)
    assert.equal(JSON.parse(readFileSync(fixture.claudeState, 'utf8')).calls.filter((call) => call[0] === '--bg').length, 0)

    // 全 idle 但上下文都过回收线（>80%）→ 归档全部过线 idle，再新建一个替换
    const st1 = JSON.parse(readFileSync(fixture.claudeState, 'utf8'))
    st1.agents = ids.map((sid, i) => ({
      id: sid.slice(0, 8), sessionId: sid, name: `[awf] [im] [满池 ${i}]`,
      status: 'idle', state: 'blocked', pid: null, cwd: fixture.project, kind: 'background',
    }))
    writeFileSync(fixture.claudeState, JSON.stringify(st1))
    for (const [i, sid] of ids.entries()) {
      writeClaudeTranscript(fixture, sid, `[awf] [im] [满池 ${i}]`, {
        usage: { input_tokens: 190000 }, mtimeMs: Date.now() - 5000 + i * 100,
      })
    }
    const replaced = await runPeer(
      ['send', '--pool', '过线任务', '--project', fixture.project, '--client', 'claude',
        '--sender', 'tester', '--no-reply', '--wait', '--timeout', '20', '--json'],
      env, fixture.project,
    )
    assert.equal(replaced.code, 0, replaced.stderr)
    const body2 = JSON.parse(replaced.stdout)
    assert.equal(body2.pool.created, true)
    assert.ok(!ids.includes(body2.session_id))
    assert.equal(body2.pool.archived.length, 5)
    const archived = JSON.parse(readFileSync(join(fixture.env.AWF_PEER_HOME, 'claude-archived.json'), 'utf8'))
    for (const sid of ids) assert.ok(archived[sid], `应本地归档 ${sid}`)
    assert.equal(body2.pool.pool_total, 1)
    const after = JSON.parse(readFileSync(fixture.claudeState, 'utf8'))
    const created = after.agents.find((entry) => entry.sessionId === body2.session_id)
    assert.equal(created.name, '[awf] [tester] [过线任务]')
    const archivedCalls = after.calls.map((call) => call.join(' '))
    assert.ok(archivedCalls.includes(`stop ${ids[0].slice(0, 8)}`), '归档 idle 应先 stop')
    assert.ok(archivedCalls.includes(`rm ${ids[0].slice(0, 8)}`), '归档 idle 应 rm')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: Claude Code 池任务上下文超限 → 自动归档旧、新建并重试一次成功', async () => {
  const fixture = await makeFixture()
  try {
    const oldId = 'c3000000-0000-4000-8000-000000000001'
    writeClaudeTranscript(fixture, oldId, '[awf] [im] [超限任务]', { mtimeMs: Date.now() - 1000 })
    const env = { ...fixture.env, FAKE_CLAUDE_OVERFLOW_SESSION: oldId }
    const sent = await runPeer(
      ['send', '--pool', 'OVERFLOW_TRIGGER 超限任务', '--project', fixture.project, '--client', 'claude',
        '--sender', 'tester', '--no-reply', '--wait', '--timeout', '25', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const body = JSON.parse(sent.stdout)
    assert.equal(body.overflow_retry.from, oldId)
    assert.notEqual(body.session_id, oldId)
    assert.match(body.result || '', /claude reply: OVERFLOW_TRIGGER 超限任务/)
    const archived = JSON.parse(readFileSync(join(fixture.env.AWF_PEER_HOME, 'claude-archived.json'), 'utf8'))
    assert.ok(archived[oldId])
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: DSH 超时后 status 主动探测发现完成并补发（lsof 耗时真实存在）', async () => {
  const fixture = await makeFixture()
  seedDshWorkspace(fixture)
  try {
    // 让 lsof 像真实环境一样有耗时；若 refresh_task 用极短 deadline 包住
    // dsh_connect，deadline 会在轮询前耗尽，DSH 超时任务就永远补不回来。
    writeFileSync(fixture.fakeLsof, '#!/bin/sh\nsleep 0.03\nexit 1\n')
    const env = {
      ...fixture.env,
      AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller',
      AWF_PEER_LATE_WATCH_TIMEOUT: '0',
    }
    fixture.dshState.finishAfterPolls = 1000
    const timedOut = await runPeer(
      ['send', 'dsh:session-dsh-1', 'dsh late status task', '--project', fixture.project,
        '--wait', '--timeout', '1', '--json'],
      env, fixture.project,
    )
    assert.equal(timedOut.code, 2, timedOut.stderr)
    const task = JSON.parse(timedOut.stdout)
    assert.equal(task.status, 'running')
    assert.equal(opencodeCallbacks(fixture).length, 1)

    // 下一次 session/list 才产出最终 assistant 回复，status 应主动探测并补发。
    fixture.dshState.finishAfterPolls = fixture.dshState.polls + 1
    const viewed = await runPeer(['status', task.task_id, '--json'], env, fixture.project)
    assert.equal(viewed.code, 0, viewed.stderr)
    const view = JSON.parse(viewed.stdout)
    assert.equal(view.status, 'done')
    assert.match(view.result, /dsh reply: dsh late status task/)
    assert.equal(view.late_completion.status, 'done')
    assert.deepEqual(view.reply.sent_statuses, ['wait_timeout', 'done'])
    const callbacks = opencodeCallbacks(fixture)
    assert.equal(callbacks.length, 2, JSON.stringify(callbacks))
    assert.match(callbacks[0].data.text, /等待超时/)
    assert.match(callbacks[1].data.text, /完成/)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 旧 timeout JSON 在 status 查询时迁移为 running 并保留等待记录', async () => {
  const home = mkdtempSync(join(tmpdir(), 'awf-peer-legacy-timeout-'))
  const env = { ...process.env, AWF_PEER_HOME: home }
  try {
    mkdirSync(join(home, 'tasks'), { recursive: true })
    writeFileSync(join(home, 'tasks', 'p-legacy.json'), JSON.stringify({
      task_id: 'p-legacy', client: 'unknown', session_id: 'ses_missing',
      project: process.cwd(), message: 'legacy', status: 'timeout',
      created_at: Date.now() - 1000, updated_at: Date.now() - 500,
      result: null, error: null,
    }))
    const viewed = await runPeer(['status', 'p-legacy', '--json'], env, process.cwd())
    assert.equal(viewed.code, 0, viewed.stderr)
    const body = JSON.parse(viewed.stdout)
    assert.equal(body.status, 'running')
    assert.equal(body.result, null)
    assert.equal(body.wait_timeout.seconds, 0)
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('awf-peer: 消息治理 cancel / supersede / TTL 过期 + 结构化回执解析与锚点', async () => {
  const home = mkdtempSync(join(tmpdir(), 'awf-peer-gov-'))
  const env = { ...process.env, AWF_PEER_HOME: home }
  const now = Date.now()
  mkdirSync(join(home, 'tasks'), { recursive: true })
  // DEV-263：send 会按发起方 cwd 的项目 worker_role 做角色门禁，这里发起方视作 Manager
  mkdirSync(join(home, 'agent-workflow'), { recursive: true })
  writeFileSync(join(home, 'agent-workflow', 'project.yaml'), 'worker_role: manager\n')
  const mk = (task) => writeFileSync(join(home, 'tasks', task.task_id + '.json'), JSON.stringify({
    client: 'dsh', session_id: 'ses', project: '/tmp/proj', message: 'do', status: 'running',
    created_at: now, updated_at: now, result: null, error: null, ...task,
  }))
  try {
    mk({ task_id: 'p-cancel', ticket: 'DEV-900' })
    const cancelled = await runPeer(['cancel', 'p-cancel', '--reason', '作废'], env, home)
    assert.equal(cancelled.code, 0, cancelled.stderr)
    const cBody = JSON.parse((await runPeer(['status', 'p-cancel', '--json'], env, home)).stdout)
    assert.equal(cBody.status, 'cancelled')
    assert.match(cBody.governance_detail, /已取消.*作废/)
    const started = Date.now()
    const waited = await runPeer(['wait', 'p-cancel', '--timeout', '10', '--json'], env, home)
    assert.equal(waited.code, 1)
    assert.ok(Date.now() - started < 5000, '取消后 wait 不应等满超时')
    assert.equal(JSON.parse(waited.stdout).status, 'cancelled')

    mk({ task_id: 'p-old' })
    mk({ task_id: 'p-new', status: 'done', result: 'new done' })
    const sup = await runPeer(['supersede', 'p-old', '--by', 'p-new'], env, home)
    assert.equal(sup.code, 0, sup.stderr)
    const oBody = JSON.parse((await runPeer(['status', 'p-old', '--json'], env, home)).stdout)
    assert.equal(oBody.status, 'superseded')
    assert.match(oBody.governance_detail, /p-new/)
    const nBody = JSON.parse((await runPeer(['status', 'p-new', '--json'], env, home)).stdout)
    assert.deepEqual(nBody.supersedes, ['p-old'])

    mk({ task_id: 'p-ttl', expires_at: now - 1000 })
    const tBody = JSON.parse((await runPeer(['status', 'p-ttl', '--json'], env, home)).stdout)
    assert.equal(tBody.status, 'expired')

    const receipt = {
      receipt_version: 1, target_task_id: 'DEV-264', branch: 'feat/DEV-264-x', worktree: '/tmp/wt',
      commit: 'abc1234', verification: [{ command: 'bash test/smoke.sh', exit_code: 0, output: 'all pass' }],
      unverified: ['无'], capability_boundary: ['无'],
    }
    mk({ task_id: 'p-receipt', status: 'done', result: '完成\n```json\n' + JSON.stringify(receipt) + '\n```\n' })
    const anchor = join(home, 'anchor.md')
    writeFileSync(anchor, '# 锚点\n')
    const rec = await runPeer(['receipt', 'p-receipt', '--anchor', anchor, '--json'], env, home)
    assert.equal(rec.code, 0, rec.stderr)
    const recBody = JSON.parse(rec.stdout)
    assert.equal(recBody.commit, 'abc1234')
    assert.deepEqual(recBody.missing, [])
    const anchorText = readFileSync(anchor, 'utf8')
    assert.match(anchorText, /awf:receipt:start task=p-receipt/)
    assert.match(anchorText, /目标项目任务 ID \| DEV-264/)
    assert.match(anchorText, /abc1234/)
    const anchorBefore = readFileSync(anchor, 'utf8')
    const anchorMtime = statSync(anchor).mtimeMs
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const rec2 = await runPeer(['receipt', 'p-receipt', '--anchor', anchor], env, home)
    assert.equal(rec2.code, 0, rec2.stderr)
    assert.match(rec2.stdout, /锚点未变化/, '内容一致的回执重放必须幂等（F1：updated_at 跨秒不得变）')
    assert.equal(readFileSync(anchor, 'utf8'), anchorBefore, '锚点区块不得重写')
    assert.equal(statSync(anchor).mtimeMs, anchorMtime, '锚点文件 mtime 不得变化')
    assert.equal((anchorBefore.match(/awf:receipt:start/g) || []).length, 1)

    // F9：锚点按 task= 匹配——别的任务区块不被覆盖，多块共存
    const otherAnchor = join(home, 'anchor-other.md')
    writeFileSync(otherAnchor, anchorText.replace('task=p-receipt', 'task=p-other'))
    await runPeer(['receipt', 'p-receipt', '--anchor', otherAnchor], env, home)
    const otherText = readFileSync(otherAnchor, 'utf8')
    assert.match(otherText, /awf:receipt:start task=p-other/)
    assert.equal((otherText.match(/awf:receipt:start task=p-receipt/g) || []).length, 1)

    // F6：--supersede 对不可取代的旧任务在 dispatch 之前就报错，不产生孤儿任务
    const badSup = await runPeer(
      ['send', 'dsh:ses', 'x', '--project', '/tmp/proj', '--supersede', 'p-cancel', '--no-reply', '--json'],
      env, home,
    )
    assert.equal(badSup.code, 1)
    assert.match(badSup.stderr, /已 cancelled/)

    const templ = JSON.parse((await runPeer(['receipt', '--template'], env, home)).stdout)
    assert.ok('target_task_id' in templ && 'verification' in templ && 'capability_boundary' in templ)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('awf-peer: 派发治理 footer / --ticket 去重 / --append 合并 / --supersede', async () => {
  const fixture = await makeFixture()
  seedDshWorkspace(fixture)
  try {
    const first = await runPeer(
      ['send', 'dsh:session-dsh-1', 'first part', '--project', fixture.project, '--ticket', 'DEV-900',
        '--ttl', '10m', '--no-reply', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(first.code, 0, first.stderr)
    const taskA = JSON.parse(first.stdout)
    assert.equal(taskA.ticket, 'DEV-900')
    assert.equal(taskA.ttl_seconds, 600)
    assert.equal(taskA.message, 'first part')
    assert.ok(taskA.expires, '应展示 expires')
    const promptA = fixture.dshState.prompts[fixture.dshState.prompts.length - 1].text
    assert.match(promptA, /\[awf-peer 派发消息治理\]/)
    assert.match(promptA, /ticket=DEV-900/)
    assert.match(promptA, /awf-peer status <task_id> --json/)

    const dup = await runPeer(
      ['send', 'dsh:session-dsh-1', 'again', '--project', fixture.project, '--ticket', 'DEV-900', '--no-reply', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(dup.code, 1)
    assert.match(dup.stderr, /已有在途任务/)

    const appended = await runPeer(
      ['send', '--append', '--ticket', 'DEV-900', 'second part', '--project', fixture.project, '--no-reply', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(appended.code, 0, appended.stderr)
    const taskB = JSON.parse(appended.stdout)
    assert.deepEqual(taskB.supersedes, [taskA.task_id])
    assert.match(taskB.message, /first part/)
    assert.match(taskB.message, /second part/)
    assert.match(taskB.message, /旧消息已标 superseded/)
    const aBody = JSON.parse((await runPeer(['status', taskA.task_id, '--json'], fixture.env, fixture.project)).stdout)
    assert.equal(aBody.status, 'superseded')
    const waited = await runPeer(['wait', taskB.task_id, '--timeout', '30', '--json'], fixture.env, fixture.project)
    assert.equal(waited.code, 0, waited.stderr)
    const done = JSON.parse(waited.stdout)
    assert.match(done.result, /dsh reply: first part/)

    const oldSend = await runPeer(
      ['send', 'dsh:session-dsh-1', 'old job', '--project', fixture.project, '--no-reply', '--json'],
      fixture.env, fixture.project,
    )
    const oldTask = JSON.parse(oldSend.stdout)
    const superseding = await runPeer(
      ['send', 'dsh:session-dsh-1', 'new job', '--project', fixture.project, '--supersede', oldTask.task_id,
        '--no-reply', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(superseding.code, 0, superseding.stderr)
    const newTask = JSON.parse(superseding.stdout)
    assert.deepEqual(newTask.supersedes, [oldTask.task_id])
    const oldBody = JSON.parse((await runPeer(['status', oldTask.task_id, '--json'], fixture.env, fixture.project)).stdout)
    assert.equal(oldBody.status, 'superseded')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('DEV-263 角色门禁：manager 放行；worker / trigger / 未填默认 worker / 非法被拒', async () => {
  const fixture = await makeFixture()
  try {
    const yaml = join(fixture.project, 'agent-workflow', 'project.yaml')
    // fixture 默认 worker_role: manager → 派发放行
    const allowed = await runPeer(
      ['send', 'opencode:ses_test', 'manager task', '--project', fixture.project, '--no-reply', '--wait', '--timeout', '10', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(allowed.code, 0, allowed.stderr)
    assert.equal(JSON.parse(allowed.stdout).status, 'done')

    writeFileSync(yaml, 'worker_role: worker\nrole: test worker\n')
    const worker = await runPeer(
      ['send', 'opencode:ses_test', 'should not dispatch', '--project', fixture.project, '--json'],
      fixture.env, fixture.project,
    )
    assert.notEqual(worker.code, 0)
    assert.match(worker.stderr, /角色校验拒绝派发/)
    assert.match(worker.stderr, /worker_role=worker/)
    assert.match(worker.stderr, /\[阻塞\]/)
    assert.match(worker.stderr, /--report/)
    assert.match(worker.stderr, /worker_role: manager/)

    writeFileSync(yaml, 'worker_role: trigger\nrole: test trigger\n')
    const trigger = await runPeer(
      ['send', 'opencode:ses_test', 'should not dispatch', '--project', fixture.project, '--json'],
      fixture.env, fixture.project,
    )
    assert.notEqual(trigger.code, 0)
    assert.match(trigger.stderr, /角色校验拒绝派发/)
    assert.match(trigger.stderr, /worker_role=trigger/)
    assert.match(trigger.stderr, /Trigger Worker/)
    assert.match(trigger.stderr, /trigger-proposal\.schema\.json/)

    // 未填 worker_role → 默认 worker（同样拒绝派发）
    writeFileSync(yaml, 'role: legacy worker\n')
    const legacy = await runPeer(
      ['send', 'opencode:ses_test', 'should not dispatch', '--project', fixture.project, '--json'],
      fixture.env, fixture.project,
    )
    assert.notEqual(legacy.code, 0)
    assert.match(legacy.stderr, /worker_role=worker/)

    // 非法值 → 角色校验失败
    writeFileSync(yaml, 'worker_role: boss\n')
    const invalid = await runPeer(
      ['send', 'opencode:ses_test', 'should not dispatch', '--project', fixture.project, '--json'],
      fixture.env, fixture.project,
    )
    assert.notEqual(invalid.code, 0)
    assert.match(invalid.stderr, /角色校验失败/)
    assert.match(invalid.stderr, /worker_role=boss/)

    // 被拒绝的 send 不得留下派发任务：全流程只产生上面 manager 那一条
    const status = await runPeer(['status', '--json'], fixture.env, fixture.project)
    assert.equal(status.code, 0, status.stderr)
    assert.equal(JSON.parse(status.stdout).length, 1)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('DEV-263 --report：worker 仅可向 manager 项目回报，不能伪装派发', async () => {
  const fixture = await makeFixture()
  try {
    const yaml = join(fixture.project, 'agent-workflow', 'project.yaml')
    writeFileSync(yaml, 'worker_role: worker\nreports_to: manager\nrole: test worker\n')

    // 向自己（worker 项目）--report → 拒绝，必须指向 manager 项目
    const wrong = await runPeer(
      ['send', '--report', '--no-reply', 'opencode:ses_test', '[阻塞] x', '--project', fixture.project, '--json'],
      fixture.env, fixture.project,
    )
    assert.notEqual(wrong.code, 0)
    assert.match(wrong.stderr, /--report 只能向 worker_role: manager 的项目回报/)
    assert.match(wrong.stderr, /worker_role: manager/)

    // 另建一个 manager 项目，并给它一个 OpenCode 会话（directory 归属 manager 项目）
    const managerDir = join(fixture.base, 'manager-project')
    mkdirSync(join(managerDir, 'agent-workflow'), { recursive: true })
    writeFileSync(join(managerDir, 'agent-workflow', 'project.yaml'), 'worker_role: manager\nrole: manager\n')
    const st = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    st.sessions = [{ id: 'ses_manager', title: '[awf] [test] manager', directory: managerDir, time: { created: 9000, updated: 9000 } }]
    writeFileSync(fixture.ocState, JSON.stringify(st))

    // --report 不能搭配 --worker / --pool：否则会绕过角色门禁变成真正派发
    for (const extra of [['--pool'], ['--worker', 'some-worker']]) {
      const bypass = await runPeer(
        ['send', '--report', '--no-reply', ...extra, '[阻塞] x', '--project', managerDir, '--json'],
        fixture.env, fixture.project,
      )
      assert.notEqual(bypass.code, 0)
      assert.match(bypass.stderr, /--report 只用于向 Manager 回报/)
    }

    const reported = await runPeer(
      ['send', '--report', '--no-reply', 'opencode:ses_manager', '[阻塞] 请 Manager 协调', '--project', managerDir, '--wait', '--timeout', '10', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(reported.code, 0, reported.stderr)
    assert.equal(JSON.parse(reported.stdout).status, 'done')

    // Trigger Worker 同样只能 --report 向 manager 项目提交提案
    writeFileSync(yaml, 'worker_role: trigger\nreports_to: manager\nrole: test trigger\n')
    const proposal = await runPeer(
      ['send', '--report', '--no-reply', 'opencode:ses_manager', 'Trigger 提案', '--project', managerDir, '--wait', '--timeout', '10', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(proposal.code, 0, proposal.stderr)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('DEV-263 awf-peer role：角色解析 / 发起方角色 / dispatch_allowed / 非法值', async () => {
  const fixture = await makeFixture()
  try {
    const yaml = join(fixture.project, 'agent-workflow', 'project.yaml')
    const manager = await runPeer(['role', '--json'], fixture.env, fixture.project)
    assert.equal(manager.code, 0, manager.stderr)
    const m = JSON.parse(manager.stdout)
    assert.equal(m.worker_role, 'manager')
    assert.equal(m.reports_to, 'manager')
    assert.equal(m.valid, true)
    assert.equal(m.caller_worker_role, 'manager')
    assert.equal(m.dispatch_allowed, true)
    assert.match(m.description, /Manager/)

    writeFileSync(yaml, 'worker_role: worker\nreports_to: manager\nrole: w\n')
    const worker = await runPeer(['role', '--json'], fixture.env, fixture.project)
    assert.equal(worker.code, 0, worker.stderr)
    const w = JSON.parse(worker.stdout)
    assert.equal(w.worker_role, 'worker')
    assert.equal(w.dispatch_allowed, false)
    assert.equal(w.report_allowed, false)

    writeFileSync(yaml, 'worker_role: boss\n')
    const invalid = await runPeer(['role', '--json'], fixture.env, fixture.project)
    assert.equal(invalid.code, 1)
    const b = JSON.parse(invalid.stdout)
    assert.equal(b.valid, false)
    assert.match(b.description, /未知角色/)
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('DEV-267 awf-peer inbox：只列可行动项 / digest 聚合 / ack 已读', async () => {
  const home = mkdtempSync(join(tmpdir(), 'awf-peer-inbox-'))
  const env = { ...process.env, AWF_PEER_HOME: home }
  const now = Date.now()
  mkdirSync(join(home, 'tasks'), { recursive: true })
  const mk = (task) => writeFileSync(join(home, 'tasks', task.task_id + '.json'), JSON.stringify({
    client: 'dsh', session_id: 'ses', project: '/tmp/proj', message: 'do', status: 'running',
    created_at: now, updated_at: now, result: null, error: null, ...task,
  }))
  try {
    mk({ task_id: 'p-done', status: 'done', result: 'all good', ticket: 'DEV-900' })
    mk({ task_id: 'p-err', status: 'error', error: 'boom' })
    mk({ task_id: 'p-to', status: 'timeout' })
    mk({ task_id: 'p-block', status: 'blocked', error: 'need boss' })
    mk({ task_id: 'p-run', status: 'running' })
    mk({ task_id: 'p-cancel', status: 'cancelled' })
    mk({ task_id: 'p-sup', status: 'superseded' })
    mk({ task_id: 'p-exp', status: 'expired' })

    const inbox = await runPeer(['inbox', '--json'], env, home)
    assert.equal(inbox.code, 0, inbox.stderr)
    const body = JSON.parse(inbox.stdout)
    assert.equal(body.total, 4)
    assert.deepEqual(body.counts, { final_receipt: 1, failure: 1, timeout: 1, needs_decision: 1 })
    assert.deepEqual(body.items.map((item) => item.task_id).sort(),
      ['p-block', 'p-done', 'p-err', 'p-to'])
    assert.ok(!body.items.some((item) => ['p-run', 'p-cancel', 'p-sup', 'p-exp'].includes(item.task_id)),
      '运行中/已取消/被取代/过期不得进 Manager 收件箱')
    assert.equal(body.pull.overview, 'awf overview [--json]')
    assert.equal(body.pull.gates, 'awf inbox')
    const doneItem = body.items.find((item) => item.task_id === 'p-done')
    assert.equal(doneItem.class, 'final_receipt')
    assert.equal(doneItem.ticket, 'DEV-900')

    const text = await runPeer(['inbox'], env, home)
    assert.equal(text.code, 0, text.stderr)
    assert.match(text.stdout, /awf-peer inbox · 待处理 4 项/)
    assert.match(text.stdout, /最终完成回执/)
    assert.match(text.stdout, /阻塞\/需决策/)
    assert.match(text.stdout, /awf-peer inbox --ack/)

    const digest = await runPeer(['inbox', '--digest'], env, home)
    assert.equal(digest.code, 0, digest.stderr)
    assert.match(digest.stdout, /待处理 4 项/)
    assert.match(digest.stdout, /\[最终完成回执\] 1 项/)
    assert.match(digest.stdout, /\[失败需处理\] 1 项/)
    assert.match(digest.stdout, /\[超时需处理\] 1 项/)
    assert.match(digest.stdout, /\[阻塞\/需决策\] 1 项/)
    assert.match(digest.stdout, /\/tmp\/proj/)

    // 已读/已处理 ack：同状态不再进收件箱；--all 仍可看到
    const ack = await runPeer(['inbox', '--ack', 'p-done'], env, home)
    assert.equal(ack.code, 0, ack.stderr)
    assert.match(ack.stdout, /p-done/)
    const after = JSON.parse((await runPeer(['inbox', '--json'], env, home)).stdout)
    assert.equal(after.total, 3)
    assert.ok(!after.items.some((item) => item.task_id === 'p-done'))
    const all = JSON.parse((await runPeer(['inbox', '--json', '--all'], env, home)).stdout)
    assert.equal(all.total, 4)
    const ackStore = JSON.parse(readFileSync(join(home, 'inbox-ack.json'), 'utf8'))
    assert.equal(ackStore['p-done'].status, 'done')

    const ackAll = await runPeer(['inbox', '--ack-all'], env, home)
    assert.equal(ackAll.code, 0, ackAll.stderr)
    assert.equal(JSON.parse((await runPeer(['inbox', '--json'], env, home)).stdout).total, 0)
    const empty = await runPeer(['inbox'], env, home)
    assert.match(empty.stdout, /无待处理项/)

    // --project 过滤：不匹配的项目不列
    const other = await runPeer(['inbox', '--json', '--all', '--project', '/tmp/other'], env, home)
    assert.equal(other.code, 0, other.stderr)
    assert.equal(JSON.parse(other.stdout).total, 0)

    // F5：--ack 只对收件箱里的可行动项生效；running 不进收件箱 → 报错，不静默记已读
    const ackRunning = await runPeer(['inbox', '--ack', 'p-run'], env, home)
    assert.equal(ackRunning.code, 1)
    assert.match(ackRunning.stderr, /不在收件箱/)

    // F2：needs_decision 显式标记可达：waiting 状态 + needs_decision=true → 进收件箱
    mk({ task_id: 'p-flag', status: 'waiting', needs_decision: true })
    const flagged = JSON.parse((await runPeer(['inbox', '--json'], env, home)).stdout)
    assert.equal(flagged.total, 1)
    assert.equal(flagged.items[0].class, 'needs_decision')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('DEV-267 ack 后同状态不再重复自动回传（ack-skip）', async () => {
  const fixture = await makeFixture()
  try {
    const env = { ...fixture.env, AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller' }
    const sent = await runPeer(
      ['send', 'opencode:ses_test', 'ack skip task', '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const done = JSON.parse(sent.stdout)
    assert.deepEqual(done.reply.sent_statuses, ['done'])
    assert.equal(opencodeCallbacks(fixture).length, 1)

    const ack = await runPeer(['inbox', '--ack', done.task_id], env, fixture.project)
    assert.equal(ack.code, 0, ack.stderr)

    // 模拟同一状态需要重发（清空 sent_statuses）：ack 之后应跳过回传，不再提醒 Manager
    const path = join(fixture.env.AWF_PEER_HOME, 'tasks', done.task_id + '.json')
    const task = JSON.parse(readFileSync(path, 'utf8'))
    task.reply.sent_statuses = []
    writeFileSync(path, JSON.stringify(task))

    const waited = await runPeer(['wait', done.task_id, '--timeout', '5', '--json'], env, fixture.project)
    assert.equal(waited.code, 0, waited.stderr)
    assert.equal(JSON.parse(waited.stdout).status, 'done')
    assert.equal(opencodeCallbacks(fixture).length, 1, 'ack 后同状态不得重复回传')
    const view = JSON.parse((await runPeer(['status', done.task_id, '--json'], env, fixture.project)).stdout)
    assert.equal(view.reply.acked_skip, 'done')
    assert.deepEqual(view.reply.sent_statuses || [], [])
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('DEV-267 --needs-decision 报告任务归 needs_decision，完成后仍保留到 ack（F2）', async () => {
  const fixture = await makeFixture()
  try {
    const sent = await runPeer(
      ['send', 'opencode:ses_test', '[阻塞] 等老板拍板', '--project', fixture.project,
        '--needs-decision', '--no-reply', '--wait', '--timeout', '10', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(sent.code, 0, sent.stderr)
    const task = JSON.parse(sent.stdout)
    assert.equal(task.needs_decision, true)
    assert.equal(task.status, 'done')
    const inbox = JSON.parse((await runPeer(['inbox', '--json'], fixture.env, fixture.project)).stdout)
    const item = inbox.items.find((entry) => entry.task_id === task.task_id)
    assert.ok(item, 'needs_decision 任务应在收件箱（done 后也保留）')
    assert.equal(item.class, 'needs_decision')
    const ack = await runPeer(['inbox', '--ack', task.task_id], fixture.env, fixture.project)
    assert.equal(ack.code, 0, ack.stderr)
    const after = JSON.parse((await runPeer(['inbox', '--json'], fixture.env, fixture.project)).stdout)
    assert.ok(!after.items.some((entry) => entry.task_id === task.task_id))
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('DEV-267 wait_timeout 进 Manager 收件箱并可 ack（DEV-266 running + wait_timeout，R1）', async () => {
  const fixture = await makeFixture()
  try {
    const env = {
      ...fixture.env,
      AWF_PEER_CALLER: 'opencode', OPENCODE_SESSION_ID: 'ses_caller',
      AWF_PEER_LATE_WATCH_TIMEOUT: '0',
      FAKE_OC_RUN_DELAY: '5',
    }
    const timedOut = await runPeer(
      ['send', 'opencode:ses_test', 'wait timeout inbox task', '--project', fixture.project,
        '--wait', '--timeout', '1', '--json'],
      env, fixture.project,
    )
    assert.equal(timedOut.code, 2, timedOut.stderr)
    const task = JSON.parse(timedOut.stdout)
    assert.equal(task.status, 'running')
    assert.ok(task.wait_timeout, '等待超时应保留 running + wait_timeout')

    const inbox = JSON.parse((await runPeer(['inbox', '--json'], env, fixture.project)).stdout)
    const item = inbox.items.find((entry) => entry.task_id === task.task_id)
    assert.ok(item, 'running + wait_timeout 必须进收件箱 timeout 桶')
    assert.equal(item.class, 'timeout')
    assert.equal(item.status, 'wait_timeout')

    const ack = await runPeer(['inbox', '--ack', task.task_id], env, fixture.project)
    assert.equal(ack.code, 0, ack.stderr)
    const store = JSON.parse(readFileSync(join(env.AWF_PEER_HOME, 'inbox-ack.json'), 'utf8'))
    assert.equal(store[task.task_id].status, 'wait_timeout')
    const after = JSON.parse((await runPeer(['inbox', '--json'], env, fixture.project)).stdout)
    assert.ok(!after.items.some((entry) => entry.task_id === task.task_id))

    // ack 后同一 wait_timeout 再次等待超时不得重复回传（ack-skip 要命中 wait_timeout）
    const path = join(env.AWF_PEER_HOME, 'tasks', task.task_id + '.json')
    const current = JSON.parse(readFileSync(path, 'utf8'))
    current.reply.sent_statuses = []
    writeFileSync(path, JSON.stringify(current))
    const again = await runPeer(['wait', task.task_id, '--timeout', '1', '--json'], env, fixture.project)
    assert.equal(again.code, 2, again.stderr)
    assert.equal(JSON.parse(again.stdout).reply.acked_skip, 'wait_timeout')
    assert.equal(opencodeCallbacks(fixture).length, 1, 'ack 后同一 wait_timeout 不得重复回传')

    // 之后真正完成：ack 只挡同状态，done 仍要作为 final_receipt 出现在收件箱
    let view = null
    for (let i = 0; i < 80; i += 1) {
      const viewed = await runPeer(['status', task.task_id, '--json'], env, fixture.project)
      assert.equal(viewed.code, 0, viewed.stderr)
      view = JSON.parse(viewed.stdout)
      if (view.status === 'done') break
      await sleep(100)
    }
    assert.equal(view.status, 'done')
    assert.equal(opencodeCallbacks(fixture).length, 2)
    const finalInbox = JSON.parse((await runPeer(['inbox', '--json'], env, fixture.project)).stdout)
    const finalItem = finalInbox.items.find((entry) => entry.task_id === task.task_id)
    assert.ok(finalItem, 'done 后应重新以 final_receipt 出现')
    assert.equal(finalItem.class, 'final_receipt')
    assert.equal(finalItem.status, 'done')
  } finally {
    fixture.dshServer.close()
    rmSync(fixture.base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

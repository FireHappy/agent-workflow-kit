// awf-peer — 轻量跨客户端派发 CLI 的结构与端到端测试（模拟 OpenCode / DSH / Codex）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, rmSync, existsSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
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
    print(json.dumps({"data": {}}))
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
import sys
args = sys.argv[1:]
if args[:2] == ["exec", "resume"]:
    out = args[args.index("-o") + 1]
    message = args[-1]
    open(out, "w").write("codex reply: " + message)
    sys.stdout.write("{}")
    sys.exit(0)
sys.exit(2)
`)
  chmodSync(fakeCodex, 0o755)

  // 隔离真实机上的 lsof，避免测试里 DSH 端口发现穿透到真实 DSH GUI
  const fakeLsof = join(bin, 'lsof')
  writeFileSync(fakeLsof, '#!/bin/sh\\nexit 1\\n')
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
    `)
    db.prepare('INSERT INTO projects (id, name, metadata, position, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .run('sentinel-project', 'sentinel', '{}', 1, 1, 1)
    db.prepare('INSERT INTO project_roots (project_id, position, path) VALUES (?, ?, ?)')
      .run('sentinel-project', 0, '/sentinel/not-a-path')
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
        if (dshState.running) {
          dshState.polls += 1
          if (dshState.polls >= 2) {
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
        const through = Number.isInteger(req.throughSeq) ? req.throughSeq : dshState.messages.length
        const records = dshState.messages.slice(0, through).map((m, index) => ({
          seq: index + 1,
          event: {
            type: m.role === 'user' ? 'user/message' : 'assistant/message',
            data: { content: [{ type: 'text', text: m.text }] },
          },
        }))
        return send({ records })
      }
      if (method === 'session/prompt') {
        const request = (JSON.parse(body).payload.args || {}).request || {}
        const content = request.content || []
        dshState.pending = (content[0] && content[0].text) || ''
        dshState.messages.push({ role: 'user', text: dshState.pending })
        dshState.running = true
        dshState.polls = 0
        return send({})
      }
      if (method === 'session/rename') {
        const request = (JSON.parse(body).payload.args || {}).request || {}
        dshState.title = request.title
        dshState.renames = (dshState.renames || []).concat({ sessionId: request.sessionId, title: request.title })
        return send({ title: request.title, seq: 100 })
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
    FAKE_OC_STATE: ocState,
    FAKE_PROJECT: project,
    CODEX_HOME: codexHome,
    DSH_CREDENTIALS: cred,
    DSH_WEB_URL: `http://127.0.0.1:${port}`,
    DSH_COOKIE_DB: join(base, 'no-cookies.db'),
    AWF_DSH_WORKSPACE_FILE: join(base, 'dsh-workspace.json'),
    AWF_CLAUDE_CONFIG: claudeConfig,
  }
  // 测试必须隔离真实会话身份，否则会自动回传到当前开发会话
  for (const key of [
    'DSH_SESSION_ID', 'DSH_AGENT_ID', 'OPENCODE_SESSION_ID', 'OPENCODE',
    'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'AWF_PEER_CALLER', 'AWF_PEER_REPLY_TO',
  ]) delete env[key]
  env.AWF_PEER_AUTOSTART = '0'
  env.AWF_PEER_WATCH_TIMEOUT = '5'
  env.AWF_PROJECT_SYNC = '0'
  return {
    base, project, env, codexSession, dshServer, dshState, dshGate, ocState,
    codexConfig, codexGlobalState, codexStateDb, claudeConfig,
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

test('awf-peer: --title 复用会话时先更新 OpenCode / DSH 会话标题再派发', async () => {
  const fixture = await makeFixture()
  seedDshWorkspace(fixture)
  try {
    const ocTitle = '[awf] agent-manager DEV-005 opencode-worker'
    const sentOc = await runPeer(
      ['send', 'opencode:ses_test', 'retitle oc', '--title', ocTitle, '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      fixture.env, fixture.project,
    )
    assert.equal(sentOc.code, 0, sentOc.stderr)
    const ocDone = JSON.parse(sentOc.stdout)
    assert.equal(ocDone.title, ocTitle)
    assert.match(ocDone.result, /opencode reply: retitle oc/)
    const ocState = JSON.parse(readFileSync(fixture.ocState, 'utf8'))
    assert.equal(ocState.session_titles.ses_test, ocTitle)

    const dshTitle = '[awf] agent-manager DEV-005 dsh-worker'
    const sentDsh = await runPeer(
      ['send', 'dsh:session-dsh-1', 'retitle dsh', '--title', dshTitle, '--project', fixture.project, '--wait', '--timeout', '10', '--json'],
      fixture.env, fixture.project,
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
    assert.match(callbacks[0].data.text, /超时/)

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

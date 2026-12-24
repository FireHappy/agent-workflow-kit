// awf-peer — 轻量跨客户端派发 CLI 的结构与端到端测试（模拟 OpenCode / DSH / Codex）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const script = join(root, 'skills', 'cross-project-dispatch', 'scripts', 'awf-peer')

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
if args[:2] == ["session", "list"]:
    print(json.dumps([{"id": "ses_test", "title": "pet-worker OpenCode", "updated": 3000, "created": 1000, "directory": os.environ["FAKE_PROJECT"]}]))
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
            projections: { asOfSeq: dshState.messages.length, values: { title: 'pet-worker DSH' } },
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
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ result: { ok: false, error: { message: 'not found' } } }))
    })
  })
  await new Promise((resolve) => dshServer.listen(0, '127.0.0.1', resolve))
  const port = dshServer.address().port

  const env = {
    ...process.env,
    HOME: home,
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
  }
  return { base, project, env, codexSession, dshServer, dshState }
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
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('awf-peer: send / wait 直发三个客户端会话并取回结果', async () => {
  const fixture = await makeFixture()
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
    rmSync(fixture.base, { recursive: true, force: true })
  }
})


test('awf-peer: --worker 按客户端优先级选会话（当前客户端优先，Codex 最低）', async () => {
  const fixture = await makeFixture()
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
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

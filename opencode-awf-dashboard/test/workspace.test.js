'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  joinPath,
  collectLedgerSnapshot,
  ledgerOf,
  readTaskDetail,
  clearFileCache,
} = require('../gui/workspace.js')

const CURRENT_BLOCK = `## [DEV-249] OpenCode 版工作流看板插件

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | active |
| Owner | lead |
| 协作模式 | single |
| 最近更新 | 2026-12-21 |

### 目标
完成 OpenCode Desktop 看板面板。

### 下一步
复核后归档。
`

/** 内存版 Workspace 服务：ListDirAsync / ReadFileAsync / StatAsync。 */
function createFakeWorkspace(fileMap) {
  clearFileCache()
  const files = new Map()
  for (const [path, value] of Object.entries(fileMap)) {
    if (typeof value === 'string') files.set(path, { content: value, mtime: 1000 })
    else files.set(path, { content: value.content, mtime: value.mtime || 1000 })
  }
  const reads = []

  function childrenOf(dir) {
    const prefix = dir.replace(/\/+$/, '') + '/'
    const seen = new Map()
    for (const path of files.keys()) {
      if (!path.startsWith(prefix)) continue
      const rest = path.slice(prefix.length)
      if (!rest) continue
      const parts = rest.split('/')
      const name = parts[0]
      const isDir = parts.length > 1
      if (!seen.has(name)) {
        seen.set(name, {
          name,
          path: `${prefix}${name}`,
          isDir,
          size: isDir ? 0 : files.get(path).content.length,
          modified: isDir ? 0 : files.get(path).mtime,
        })
      }
    }
    return Array.from(seen.values())
  }

  return {
    files,
    reads,
    setFile(path, content, mtime) {
      files.set(path, { content, mtime: mtime || Date.now() })
    },
    async ListDirAsync(dir) {
      const normalized = String(dir).replace(/\/+$/, '')
      if (files.has(normalized)) throw new Error('ENOTDIR')
      return childrenOf(normalized)
    },
    async ReadFileAsync(path) {
      reads.push(path)
      if (!files.has(path)) return { error: 'ENOENT' }
      return { text: files.get(path).content }
    },
    async StatAsync(path) {
      const normalized = String(path).replace(/\/+$/, '')
      if (files.has(normalized)) {
        return { exists: true, isDir: false, size: files.get(normalized).content.length, modified: files.get(normalized).mtime }
      }
      return { exists: childrenOf(normalized).length > 0, isDir: true, size: 0, modified: 0 }
    },
  }
}

const DIR_PROJECT = {
  '/work/proj/agent-workflow/project.yaml': 'id: proj\nname: 示例项目\npurpose: 验证 OpenCode 看板\n',
  '/work/proj/agent-workflow/FRAMEWORK_VERSION': '1.6.0\n',
  '/work/proj/agent-workflow/tasks/status.md': { content: '# status', mtime: 10000 },
  '/work/proj/agent-workflow/tasks/dev/current/DEV-249.md': { content: CURRENT_BLOCK, mtime: 9500 },
  '/work/proj/agent-workflow/tasks/dev/current/README.md': { content: '索引，不应被当任务读取', mtime: 9400 },
  '/work/proj/agent-workflow/tasks/dev/current.md': { content: '## [DEV-001] 旧文件残留', mtime: 9300 },
  '/work/proj/agent-workflow/tasks/dev/todo/DEV-003.md': {
    content: '## [DEV-003] 待办任务\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P2 |\n| 登记日期 | 2026-12-10 |\n\n### 验收标准\n- [ ] 待办\n',
    mtime: 9800,
  },
  '/work/proj/agent-workflow/tasks/dev/todo/README.md': { content: 'todo 索引', mtime: 9800 },
  '/work/proj/agent-workflow/tasks/dev/done/DEV-010.md': {
    content: '## [DEV-010] 已完成任务\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P1 |\n| 状态 | done |\n| 完成日期 | 2026-12-18 |\n',
    mtime: 9900,
  },
  '/work/proj/agent-workflow/tasks/debug/current/README.md': { content: 'debug current 索引', mtime: 9000 },
  '/work/proj/agent-workflow/tasks/debug/todo/README.md': { content: 'debug todo 索引', mtime: 9000 },
  '/work/proj/agent-workflow/tasks/debug/done/README.md': { content: 'debug done 索引', mtime: 9000 },
  '/work/proj/agent-workflow/tasks/docs/current/README.md': { content: 'docs current 索引', mtime: 9000 },
  '/work/proj/agent-workflow/tasks/docs/todo/README.md': { content: 'docs todo 索引', mtime: 9000 },
  '/work/proj/agent-workflow/tasks/docs/done/README.md': { content: 'docs done 索引', mtime: 9000 },
}

test('joinPath normalizes slashes without node:path', () => {
  assert.equal(joinPath('/a/b/', 'c', '/d/'), '/a/b/c/d')
  assert.equal(joinPath('/a', ''), '/a')
  assert.equal(joinPath('', 'x'), 'x')
  assert.equal(joinPath('/'), '/')
})

test('collectLedgerSnapshot reads directory ledgers through Workspace APIs', async () => {
  const ws = createFakeWorkspace(DIR_PROJECT)
  const snap = await collectLedgerSnapshot(ws, '/work/proj')
  assert.equal(snap.initialized, true)
  assert.equal(snap.project.frameworkVersion, '1.6.0')
  assert.equal(snap.project.yaml.includes('name: 示例项目'), true)
  assert.equal(snap.status.mtime, 10000)
  assert.equal(snap.tasks.dev.mode, 'dir')
  assert.deepEqual(snap.tasks.dev.current.files.map((f) => f.name), ['DEV-249.md'])
  assert.deepEqual(snap.tasks.dev.todo.files.map((f) => f.name), ['DEV-003.md'])
  assert.deepEqual(snap.tasks.dev.done.files.map((f) => f.name), ['DEV-010.md'])
  assert.equal(snap.tasks.dev.current.files[0].mtime, 9500)
})

test('ledgerOf builds the dashboard model from the Workspace snapshot', async () => {
  const ws = createFakeWorkspace(DIR_PROJECT)
  const data = await ledgerOf(ws, '/work/proj', '2026-12-21')
  assert.equal(data.initialized, true)
  assert.equal(data.project.name, '示例项目')
  assert.equal(data.project.purpose, '验证 OpenCode 看板')
  assert.equal(data.project.frameworkVersion, '1.6.0')
  assert.equal(data.status.fresh, true)
  assert.equal(data.current.length, 1)
  assert.equal(data.current[0].id, 'DEV-249')
  assert.equal(data.current[0].layout, 'dir')
  assert.equal(data.current[0].stale, false)
  assert.equal(data.current[0].overdue, false)
  assert.equal(data.todoRows.find((g) => g.type === 'dev').rows[0].id, 'DEV-003')
  assert.equal(data.todoRows.find((g) => g.type === 'dev').rows[0].desc, '待办任务')
  assert.deepEqual(data.recent.map((r) => r.id), ['DEV-010'])
  assert.equal(data.recent[0].layout, 'dir')
})

test('ledgerOf reports stale status when status.md is older than ledger files', async () => {
  const files = { ...DIR_PROJECT, '/work/proj/agent-workflow/tasks/status.md': { content: '# old', mtime: 1000 } }
  const data = await ledgerOf(createFakeWorkspace(files), '/work/proj', '2026-12-21')
  assert.equal(data.status.fresh, false)
})

test('missing project.yaml yields an uninitialized ledger instead of throwing', async () => {
  const ws = createFakeWorkspace({ '/work/empty/README.md': 'hi' })
  const snap = await collectLedgerSnapshot(ws, '/work/empty')
  assert.equal(snap.initialized, false)
  const data = await ledgerOf(ws, '/work/empty', '2026-12-21')
  assert.equal(data.initialized, false)
  assert.equal(data.project.name, 'empty')
})

test('collectLedgerSnapshot falls back to legacy large files', async () => {
  const files = {
    '/work/legacy/agent-workflow/project.yaml': 'name: legacy\n',
    '/work/legacy/agent-workflow/tasks/status.md': { content: '# status', mtime: 5000 },
    '/work/legacy/agent-workflow/tasks/dev/todo.md': {
      content: '| 任务ID | 优先级 | 描述 | 登记日期 |\n|---|---|---|---|\n| DEV-005 | P2 | 旧待办 | 2026-12-01 |\n',
      mtime: 4000,
    },
    '/work/legacy/agent-workflow/tasks/dev/current.md': { content: CURRENT_BLOCK, mtime: 4000 },
    '/work/legacy/agent-workflow/tasks/dev/done.md': {
      content: '| ID | P | 描述 | 完成日期 |\n|---|---|---|---|\n| DEV-001 | P2 | 旧完成 | 2026-12-02 |\n',
      mtime: 4000,
    },
  }
  const ws = createFakeWorkspace(files)
  const snap = await collectLedgerSnapshot(ws, '/work/legacy')
  assert.equal(snap.tasks.dev.mode, 'legacy')
  assert.equal(snap.tasks.dev.current.layout, 'legacy')
  const data = await ledgerOf(ws, '/work/legacy', '2026-12-21')
  assert.equal(data.current[0].layout, 'legacy')
  assert.equal(data.todoRows.find((g) => g.type === 'dev').layout, 'legacy')
  assert.equal(data.todoRows.find((g) => g.type === 'dev').rows[0].id, 'DEV-005')
  assert.equal(data.recent[0].id, 'DEV-001')
  assert.equal(data.recent[0].layout, 'legacy')
  assert.equal(data.status.fresh, true)
})

test('readTaskDetail reads a directory task file and auto-detects layout', async () => {
  const ws = createFakeWorkspace(DIR_PROJECT)
  const cur = await readTaskDetail(ws, '/work/proj', { type: 'dev', file: 'current', id: 'DEV-249' })
  assert.equal(cur.ok, true)
  assert.equal(cur.layout, 'dir')
  assert.equal(cur.missingBlock, false)
  assert.equal(cur.sourcePath, '/work/proj/agent-workflow/tasks/dev/current/DEV-249.md')
  assert.ok(cur.content.startsWith('## [DEV-249]'))
  assert.ok(cur.content.includes('### 下一步'))

  const done = await readTaskDetail(ws, '/work/proj', { type: 'dev', file: 'done', id: 'DEV-010', layout: 'dir' })
  assert.equal(done.ok, true)
  assert.ok(done.content.includes('## [DEV-010] 已完成任务'))

  const missing = await readTaskDetail(ws, '/work/proj', { type: 'dev', file: 'todo', id: 'DEV-999' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /找不到任务文件/)
})

test('readTaskDetail handles legacy files and archive rows without blocks', async () => {
  const files = {
    '/work/legacy/agent-workflow/tasks/dev/current.md': CURRENT_BLOCK,
    '/work/legacy/agent-workflow/tasks/dev/done.md': '| ID | P | 描述 | 完成日期 |\n|---|---|---|---|\n| DEV-001 | P2 | 旧完成 | 2026-12-02 |\n',
  }
  const ws = createFakeWorkspace(files)
  const cur = await readTaskDetail(ws, '/work/legacy', { type: 'dev', file: 'current', id: 'DEV-249' })
  assert.equal(cur.ok, true)
  assert.equal(cur.layout, 'legacy')
  assert.ok(cur.content.startsWith('## [DEV-249]'))

  const done = await readTaskDetail(ws, '/work/legacy', {
    type: 'dev',
    file: 'done',
    id: 'DEV-001',
    layout: 'legacy',
    desc: '旧完成',
    date: '2026-12-02',
    prio: 'P2',
  })
  assert.equal(done.ok, true)
  assert.equal(done.missingBlock, true)
  assert.ok(done.content.includes('仅摘要'))
  assert.ok(done.content.includes('| 完成日期 | 2026-12-02 |'))

  const notFound = await readTaskDetail(ws, '/work/legacy', { type: 'dev', file: 'current', id: 'DEV-999' })
  assert.equal(notFound.ok, false)

  const badRef = await readTaskDetail(ws, '/work/legacy', { type: 'dev', file: 'current', id: 'bad id' })
  assert.equal(badRef.ok, false)
})

test('readTaskDetail falls back to a summary for legacy todo rows', async () => {
  const ws = createFakeWorkspace({
    '/work/legacy/agent-workflow/tasks/dev/todo.md': '| 任务ID | 优先级 | 描述 | 登记日期 |\n|---|---|---|---|\n| DEV-005 | P2 | 旧待办 | 2026-12-01 |\n',
  })
  const res = await readTaskDetail(ws, '/work/legacy', {
    type: 'dev',
    file: 'todo',
    id: 'DEV-005',
    layout: 'legacy',
    desc: '旧待办',
    date: '2026-12-01',
    prio: 'P2',
  })
  assert.equal(res.ok, true)
  assert.equal(res.missingBlock, true)
  assert.ok(res.content.includes('## [DEV-005] 旧待办'))
  assert.ok(res.content.includes('| 登记日期 | 2026-12-01 |'))
  assert.ok(res.content.includes('旧形态 todo.md'))
})

test('readTaskDetail honours fileName when directory task block ID differs from filename', async () => {
  const ws = createFakeWorkspace({
    '/work/mismatch/agent-workflow/tasks/dev/todo/DEV-003.md': '## [DEV-999] 文件名与块 ID 不一致\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P2 |\n',
  })
  const res = await readTaskDetail(ws, '/work/mismatch', {
    type: 'dev',
    file: 'todo',
    id: 'DEV-999',
    layout: 'dir',
    fileName: 'DEV-003.md',
  })
  assert.equal(res.ok, true)
  assert.equal(res.sourcePath, '/work/mismatch/agent-workflow/tasks/dev/todo/DEV-003.md')
  assert.ok(res.content.startsWith('## [DEV-999] 文件名与块 ID 不一致'))
})

test('unchanged files are served from the mtime:size cache; changed files are re-read', async () => {
  const ws = createFakeWorkspace(DIR_PROJECT)
  await ledgerOf(ws, '/work/proj', '2026-12-21')
  const firstReads = ws.reads.length
  assert.ok(firstReads > 0)

  await ledgerOf(ws, '/work/proj', '2026-12-21')
  assert.equal(ws.reads.length, firstReads)

  ws.setFile(
    '/work/proj/agent-workflow/tasks/dev/current/DEV-249.md',
    CURRENT_BLOCK.replace('完成 OpenCode Desktop 看板面板。', '更新后的任务正文。'),
    10600,
  )
  await ledgerOf(ws, '/work/proj', '2026-12-21')
  assert.equal(ws.reads.length, firstReads + 1)
  assert.equal(ws.reads[ws.reads.length - 1], '/work/proj/agent-workflow/tasks/dev/current/DEV-249.md')
})

test('read failures propagate instead of being reported as uninitialized', async () => {
  const base = createFakeWorkspace(DIR_PROJECT)
  const ws = {
    ...base,
    async ListDirAsync(dir) {
      if (String(dir) === '/work/proj/agent-workflow') throw new Error('EACCES: permission denied')
      return base.ListDirAsync(dir)
    },
  }
  await assert.rejects(() => collectLedgerSnapshot(ws, '/work/proj'), /EACCES/)
  await assert.rejects(() => ledgerOf(ws, '/work/proj', '2026-12-21'), /EACCES/)
})

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  parseProjectYaml,
  parseBlocks,
  parseBlockFieldMap,
  blockTitle,
  findBlock,
  deriveTaskAging,
  countTodo,
  parseCheckItems,
  parseTodoRows,
  parseDoneRows,
  buildLedgerFromSnapshot,
  archiveSummaryMarkdown,
  todayLocal,
} = require('../gui/ledger.js')

const CURRENT_BLOCK = `## [DEV-249] OpenCode 版工作流看板插件

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | active |
| Owner | lead |
| 协作模式 | single |
| 来源任务 | 用户要求 |
| 最近更新 | 2026-12-21 |

### 目标
完成 OpenCode Desktop 看板面板。

### 验收标准
- [x] 账本解析
- [ ] Desktop 面板
- [ ] 文档

### 下一步

- [ ] 复核后归档

### Execution Log
- 2026-12-21 18:03 · claim · @lead · 认领
`

test('parseProjectYaml reads flat key: value fields', () => {
  const meta = parseProjectYaml([
    '# comment',
    'version: 1',
    'id: agent-workflow-kit',
    'name: "agent-workflow-kit"',
    'purpose: 生成、安装与校验 agent 工作流框架',
    'role: 擅长 agent 工作流框架',
    'gate: ./agent-workflow/check_workflow.sh',
  ].join('\n'))
  assert.equal(meta.id, 'agent-workflow-kit')
  assert.equal(meta.name, 'agent-workflow-kit')
  assert.equal(meta.purpose, '生成、安装与校验 agent 工作流框架')
  assert.equal(meta.role, '擅长 agent 工作流框架')
  assert.equal(meta.gate, './agent-workflow/check_workflow.sh')
})

test('parseBlocks parses task blocks and ignores comments/non-table prose', () => {
  const md = [
    '<!--',
    '## [DEV-999] 模板示例',
    '| 状态 | active |',
    '-->',
    '| 状态 | invalid-prose-table |',
    '## [DEV-249] OpenCode 版工作流看板插件',
    '',
    '| 字段 | 内容 |',
    '|------|------|',
    '| 优先级 | P1 |',
    '| 状态 | active |',
    '| Owner | lead |',
    '| 协作模式 | single |',
    '| 最近更新 | 2026-12-21 |',
    '',
    '正文提到 | 状态 | should-not-parse |',
  ].join('\n')
  const blocks = parseBlocks(md)
  assert.equal(blocks.length, 1)
  assert.deepEqual(blocks[0], {
    id: 'DEV-249',
    title: 'OpenCode 版工作流看板插件',
    prio: 'P1',
    status: 'active',
    owner: 'lead',
    mode: 'single',
    updated: '2026-12-21',
  })
  assert.equal(blockTitle(CURRENT_BLOCK), 'OpenCode 版工作流看板插件')
  assert.equal(parseBlockFieldMap(CURRENT_BLOCK)['来源任务'], '用户要求')
})

test('findBlock returns only the matching task block and ignores commented blocks', () => {
  const md = ['<!--', '## [DEV-001] fake', 'old body', '-->', '', CURRENT_BLOCK, '', '## [DEV-250] next', 'body'].join('\n')
  assert.equal(findBlock(md, 'DEV-001'), null)
  const block = findBlock(md, 'DEV-249')
  assert.ok(block.startsWith('## [DEV-249] OpenCode 版工作流看板插件'))
  assert.ok(block.includes('### Execution Log'))
  assert.ok(!block.includes('## [DEV-250]'))
})

test('deriveTaskAging handles 3/7 day thresholds, claimed precedence, and comment-awareness', () => {
  const block = (updated, claimed) => [
    '## [DEV-1] x',
    '| 字段 | 内容 |',
    `| 最近更新 | ${updated} |`,
    claimed ? `| 认领日期 | ${claimed} |` : null,
  ].filter(Boolean).join('\n')

  assert.deepEqual(deriveTaskAging(block('2026-12-18'), '2026-12-20'), { stale: false, overdue: false, updated: '2026-12-18', claimed: null })
  assert.deepEqual(deriveTaskAging(block('2026-12-18'), '2026-12-22'), { stale: true, overdue: false, updated: '2026-12-18', claimed: null })
  assert.deepEqual(deriveTaskAging(block('2026-12-10'), '2026-12-14'), { stale: true, overdue: false, updated: '2026-12-10', claimed: null })
  assert.deepEqual(deriveTaskAging(block('2026-12-10'), '2026-12-18'), { stale: true, overdue: true, updated: '2026-12-10', claimed: null })
  // 认领日期优先于最近更新
  assert.deepEqual(deriveTaskAging(block('2026-12-20', '2026-12-01'), '2026-12-10'), { stale: false, overdue: true, updated: '2026-12-20', claimed: '2026-12-01' })
  // 伪日期 / 缺失 → null，不编造
  assert.deepEqual(deriveTaskAging(block('2026-02-30'), '2026-12-21'), { stale: null, overdue: null, updated: null, claimed: null })
  assert.deepEqual(deriveTaskAging('', '2026-12-21'), { stale: null, overdue: null, updated: null, claimed: null })
  // 注释区间里的旧日期不污染
  const commented = ['## [DEV-2] y', '<!--', '| 最近更新 | 2020-01-01 |', '-->', '| 最近更新 | 2026-12-20 |'].join('\n')
  assert.equal(deriveTaskAging(commented, '2026-12-21').updated, '2026-12-20')
})

test('parseCheckItems stops at 下一步 and ignores comments', () => {
  const checks = parseCheckItems(CURRENT_BLOCK)
  assert.deepEqual(checks, {
    done: 1,
    total: 3,
    items: [
      { checked: true, text: '账本解析' },
      { checked: false, text: 'Desktop 面板' },
      { checked: false, text: '文档' },
    ],
  })
  assert.equal(parseCheckItems('## [DEV-1] x\n### 下一步\n- [ ] action'), null)
  const commented = ['## [DEV-1] x', '<!-- - [ ] hidden -->', '### 验收标准', '- [x] shown'].join('\n')
  assert.deepEqual(parseCheckItems(commented).items, [{ checked: true, text: 'shown' }])
})

test('countTodo counts legacy checkboxes', () => {
  assert.deepEqual(countTodo('- [ ] a\n- [x] b\n- [X] c\nnote'), { done: 2, total: 3 })
})

test('parseTodoRows accepts 4-column and 5-column rows', () => {
  const md = [
    '| 任务ID | 优先级 | 描述 | 登记日期 |',
    '|--------|--------|------|----------|',
    '| DEV-003 | P2 | 四列任务 | 2026-12-01 |',
    '| DEV-004 | P1 | 五列标题 | 台账依赖 | 2026-12-02 |',
    '| NOTE | P1 | 非任务行 | 2026-12-02 |',
  ].join('\n')
  assert.deepEqual(parseTodoRows(md), [
    { id: 'DEV-003', prio: 'P2', desc: '四列任务', date: '2026-12-01' },
    { id: 'DEV-004', prio: 'P1', desc: '五列标题（依赖 台账依赖）', date: '2026-12-02' },
  ])
})

test('parseDoneRows merges line and block archives (block wins), skips comments/non-done status', () => {
  const md = [
    '| ID | P | 描述 | 完成日期 |',
    '|----|---|------|----------|',
    '| DEV-010 | P1 | 行式记录 | 2026-12-01 |',
    '<!-- | DEV-999 | P1 | 注释行 | 2026-12-01 | -->',
    '',
    '## [DEV-010] 块式覆盖',
    '| 字段 | 内容 |',
    '| 优先级 | P1 |',
    '| 状态 | done |',
    '| 完成日期 | 2026-12-03 |',
    '',
    '## [DEBUG-002] 取消的任务',
    '| 字段 | 内容 |',
    '| 状态 | 取消 |',
    '| 归档日期 | 2026-12-02 |',
    '',
    '## [DEV-011] 进行中不算归档',
    '| 字段 | 内容 |',
    '| 状态 | active |',
    '| 最近更新 | 2026-12-04 |',
  ].join('\n')
  const rows = parseDoneRows(md, 10)
  assert.deepEqual(rows, [
    { id: 'DEV-010', prio: 'P1', desc: '块式覆盖', date: '2026-12-03' },
    { id: 'DEBUG-002', prio: '', desc: '取消的任务', date: '2026-12-02' },
  ])
  assert.deepEqual(parseDoneRows(md, 1).map((r) => r.id), ['DEV-010'])
})

const SNAP_BASE = {
  projectPath: '/work/agent-workflow-kit',
  initialized: true,
  project: {
    yaml: 'id: agent-workflow-kit\nname: agent-workflow-kit\npurpose: 脚手架\n',
    frameworkVersion: '1.6.0',
  },
  status: { text: '# status', mtime: 10000 },
  tasks: {
    dev: {
      mode: 'dir',
      todo: { layout: 'dir', files: [{ name: 'DEV-003.md', mtime: 9000, content: '## [DEV-003] 待办任务\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P1 |\n| 登记日期 | 2026-12-10 |\n\n### 验收标准\n- [x] a\n- [ ] b\n' }] },
      current: { layout: 'dir', files: [{ name: 'DEV-249.md', mtime: 9500, content: CURRENT_BLOCK }] },
      done: { layout: 'dir', files: [
        { name: 'DEV-010.md', mtime: 9800, content: '## [DEV-010] 完成任务\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P1 |\n| 状态 | done |\n| 完成日期 | 2026-12-18 |\n' },
      ] },
    },
    debug: {
      mode: 'dir',
      todo: { layout: 'dir', files: [] },
      current: { layout: 'dir', files: [] },
      done: { layout: 'dir', files: [] },
    },
    docs: {
      mode: 'dir',
      todo: { layout: 'dir', files: [] },
      current: { layout: 'dir', files: [] },
      done: { layout: 'dir', files: [
        { name: 'DOCS-007.md', mtime: 9900, content: '## [DOCS-007] 文档任务\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P1 |\n| 状态 | done |\n| 完成日期 | 2026-12-18 |\n' },
      ] },
    },
  },
}

test('buildLedgerFromSnapshot returns empty uninitialized ledger', () => {
  const out = buildLedgerFromSnapshot({ projectPath: '/work/empty', initialized: false }, { today: '2026-12-21' })
  assert.equal(out.initialized, false)
  assert.equal(out.project.name, 'empty')
  assert.deepEqual(out.current, [])
  assert.deepEqual(out.recent, [])
  assert.equal(out.status.fresh, true)
  assert.deepEqual(out.todoRows.map((g) => g.type), ['dev', 'debug', 'docs'])
})

test('buildLedgerFromSnapshot assembles directory ledgers like the other dashboards', () => {
  const out = buildLedgerFromSnapshot(SNAP_BASE, { today: '2026-12-21' })
  assert.equal(out.initialized, true)
  assert.equal(out.project.name, 'agent-workflow-kit')
  assert.equal(out.project.frameworkVersion, '1.6.0')
  assert.deepEqual(out.status, { fresh: true, updated: new Date(10000).toISOString(), updatedMs: 10000 })
  assert.equal(out.current.length, 1)
  const cur = out.current[0]
  assert.equal(cur.type, 'dev')
  assert.equal(cur.id, 'DEV-249')
  assert.equal(cur.status, 'active')
  assert.equal(cur.owner, 'lead')
  assert.equal(cur.layout, 'dir')
  assert.equal(cur.file, 'current')
  assert.equal(cur.fileName, 'DEV-249.md')
  assert.deepEqual(cur.checkItems, {
    done: 1,
    total: 3,
    items: [
      { checked: true, text: '账本解析' },
      { checked: false, text: 'Desktop 面板' },
      { checked: false, text: '文档' },
    ],
  })
  assert.equal(cur.stale, false)
  assert.equal(cur.overdue, false)

  const devTodo = out.todoRows.find((g) => g.type === 'dev')
  assert.equal(devTodo.layout, 'dir')
  assert.equal(devTodo.rows.length, 1)
  assert.equal(devTodo.rows[0].id, 'DEV-003')
  assert.equal(devTodo.rows[0].prio, 'P1')
  assert.equal(devTodo.rows[0].desc, '待办任务')
  assert.equal(devTodo.rows[0].date, '2026-12-10')
  assert.equal(devTodo.rows[0].file, 'todo')
  assert.equal(out.todo.find((t) => t.type === 'dev').done, 1)
  assert.equal(out.todo.find((t) => t.type === 'dev').total, 2)
  assert.deepEqual(out.todoRows.find((g) => g.type === 'debug').rows, [])

  // 同日按 ID 数值倒序：DEV-010（10）比 DOCS-007（7）大，排前
  assert.deepEqual(out.recent.map((r) => r.id), ['DEV-010', 'DOCS-007'])
  assert.equal(out.recent[0].layout, 'dir')
  assert.equal(out.recent[0].file, 'done')
})

test('buildLedgerFromSnapshot marks stale status and handles legacy ledgers', () => {
  const snapshot = {
    projectPath: '/work/legacy',
    initialized: true,
    project: { yaml: 'name: legacy\n', frameworkVersion: null },
    status: { text: 'old', mtime: 100 },
    tasks: {
      dev: {
        mode: 'legacy',
        todo: { layout: 'legacy', files: [{ name: 'todo.md', mtime: 2000, content: '| 任务ID | 优先级 | 描述 | 登记日期 |\n|---|---|---|---|\n| DEV-005 | P2 | 旧待办 | 2026-12-01 |\n' }] },
        current: { layout: 'legacy', files: [{ name: 'current.md', mtime: 2000, content: CURRENT_BLOCK }] },
        done: { layout: 'legacy', files: [{ name: 'done.md', mtime: 2000, content: '| ID | P | 描述 | 完成日期 |\n|---|---|---|---|\n| DEV-001 | P2 | 旧完成 | 2026-12-02 |\n' }] },
      },
      debug: { mode: 'legacy', todo: { layout: 'legacy', files: [] }, current: { layout: 'legacy', files: [] }, done: { layout: 'legacy', files: [] } },
      docs: { mode: 'legacy', todo: { layout: 'legacy', files: [] }, current: { layout: 'legacy', files: [] }, done: { layout: 'legacy', files: [] } },
    },
  }
  const out = buildLedgerFromSnapshot(snapshot, { today: '2026-12-21' })
  assert.equal(out.status.fresh, false)
  assert.equal(out.current[0].layout, 'legacy')
  assert.equal(out.todoRows.find((g) => g.type === 'dev').layout, 'legacy')
  assert.equal(out.todoRows.find((g) => g.type === 'dev').rows[0].id, 'DEV-005')
  assert.equal(out.recent[0].id, 'DEV-001')
  assert.equal(out.recent[0].layout, 'legacy')
})

test('recent is globally sorted and capped at 5 across types', () => {
  const doneFiles = []
  for (let i = 1; i <= 10; i++) {
    doneFiles.push({
      name: `DEV-${String(i).padStart(3, '0')}.md`,
      mtime: 1000 + i,
      content: `## [DEV-${String(i).padStart(3, '0')}] t${i}\n\n| 字段 | 内容 |\n|------|------|\n| 状态 | done |\n| 完成日期 | 2026-12-${String((i % 9) + 1).padStart(2, '0')} |\n`,
    })
  }
  const snapshot = {
    projectPath: '/work/p',
    initialized: true,
    project: { yaml: 'name: p\n' },
    status: { text: 's', mtime: 9999 },
    tasks: {
      dev: { mode: 'dir', todo: { layout: 'dir', files: [] }, current: { layout: 'dir', files: [] }, done: { layout: 'dir', files: doneFiles } },
      debug: { mode: 'dir', todo: { layout: 'dir', files: [] }, current: { layout: 'dir', files: [] }, done: { layout: 'dir', files: [] } },
      docs: { mode: 'dir', todo: { layout: 'dir', files: [] }, current: { layout: 'dir', files: [] }, done: { layout: 'dir', files: [] } },
    },
  }
  const out = buildLedgerFromSnapshot(snapshot, { today: '2026-12-21' })
  assert.equal(out.recent.length, 5)
  for (let i = 1; i < out.recent.length; i++) {
    const a = out.recent[i - 1]
    const b = out.recent[i]
    assert.ok(a.date > b.date || (a.date === b.date && Number(a.id.split('-')[1]) > Number(b.id.split('-')[1])))
  }
})

test('archiveSummaryMarkdown notes that only the summary was kept', () => {
  const md = archiveSummaryMarkdown('DEV-001', { desc: '旧完成', date: '2026-12-02', prio: 'P2' })
  assert.ok(md.includes('## [DEV-001] 旧完成'))
  assert.ok(md.includes('| 完成日期 | 2026-12-02 |'))
  assert.ok(md.includes('仅摘要'))
})

test('todayLocal has YYYY-MM-DD shape', () => {
  assert.match(todayLocal(), /^\d{4}-\d{2}-\d{2}$/)
})

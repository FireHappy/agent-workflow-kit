'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const path = require('node:path')
const fs = require('node:fs')

const GUI_DIR = path.join(__dirname, '..', 'gui')

// ---------------------------------------------------------------------------
// 宿主桩：@opencode/plugin、@opencode/ui、task 全局
// ---------------------------------------------------------------------------

function makeNode(tag, props, children) {
  return {
    tag,
    props: props || {},
    children: (children || []).flat(Infinity).filter((child) => child != null && child !== false),
  }
}

const fakeUi = {
  row: (props, children) => makeNode('row', props, children),
  col: (props, children) => makeNode('col', props, children),
  box: (props, children) => makeNode('box', props, children),
  frame: (props, children) => makeNode('frame', props, children),
  text: (content, props) => makeNode('text', { ...(props || {}), content: String(content) }, []),
  rich: (items, props) => makeNode('rich', { ...(props || {}), items }, []),
  icon: (name, props) => makeNode('icon', { ...(props || {}), name }, []),
  spacer: (props) => makeNode('spacer', props || {}, []),
  divider: (props) => makeNode('divider', props || {}, []),
  badge: (props) => makeNode('badge', props || {}, []),
  tabs: (props) => makeNode('tabs', props || {}, []),
  button: (props) => makeNode('button', props || {}, []),
  iconButton: (props) => makeNode('iconButton', props || {}, []),
  loader: (props) => makeNode('loader', props || {}, []),
  markdown: (props) => makeNode('markdown', props || {}, []),
  segmented: (props) => makeNode('segmented', props || {}, []),
  each: (items, _key, _version, build) => items.map((item, index) => build(item, index)),
}

const fakePlugin = {
  contract: '1.22',
  defineWindow(setup) {
    return { kind: 'window', setup }
  },
}

function loadPluginDefinition() {
  const originalLoad = Module._load
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === '@opencode/plugin') return fakePlugin
    if (request === '@opencode/ui') return fakeUi
    return originalLoad.call(this, request, parent, isMain)
  }
  try {
    for (const name of ['ledger.js', 'workspace.js', 'view.js', 'init.js']) {
      delete require.cache[require.resolve(path.join(GUI_DIR, name))]
    }
    return require(path.join(GUI_DIR, 'init.js'))
  } finally {
    Module._load = originalLoad
  }
}

function createSignal() {
  let version = 0
  const callbacks = []
  return {
    Version: () => version,
    Fire: (...args) => {
      version += 1
      for (const callback of callbacks.slice()) callback(...args)
    },
    Connect: (callback) => {
      callbacks.push(callback)
      return { Connected: true, Disconnect() {} }
    },
    Once: (callback) => {
      callbacks.push(callback)
      return { Connected: true, Disconnect() {} }
    },
    Wait: () => new Promise((resolve) => callbacks.push(resolve)),
  }
}

let pendingTasks = []
global.task = {
  signal: { aborted: false },
  spawn(fn) {
    let result
    try {
      result = fn()
    } catch (error) {
      result = Promise.reject(error)
    }
    const promise = Promise.resolve(result)
    pendingTasks.push(promise)
    promise.finally(() => {
      pendingTasks = pendingTasks.filter((p) => p !== promise)
    })
    return { cancel() {} }
  },
  delay(_seconds, callback) {
    const timer = setTimeout(callback, 0)
    return { cancel() { clearTimeout(timer) } }
  },
  cancel(handle) {
    if (handle && typeof handle.cancel === 'function') handle.cancel()
  },
  defer(fn) { return global.task.spawn(fn) },
  wait() { return Promise.resolve(0) },
}

async function drain() {
  for (let i = 0; i < 40; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
    await Promise.allSettled(pendingTasks.slice())
    if (pendingTasks.length === 0) {
      await new Promise((resolve) => setImmediate(resolve))
      if (pendingTasks.length === 0) return
    }
  }
}

function createFakeWorkspace(fileMap, options = {}) {
  const files = new Map()
  for (const [filePath, value] of Object.entries(fileMap)) {
    files.set(filePath, typeof value === 'string' ? { content: value, mtime: 1000 } : { mtime: 1000, ...value })
  }
  const fileChanged = createSignal()
  const reads = []

  function childrenOf(dir) {
    const prefix = String(dir).replace(/\/+$/, '') + '/'
    const seen = new Map()
    for (const filePath of files.keys()) {
      if (!filePath.startsWith(prefix)) continue
      const rest = filePath.slice(prefix.length)
      const parts = rest.split('/')
      const name = parts[0]
      const isDir = parts.length > 1
      if (!seen.has(name)) {
        seen.set(name, {
          name,
          path: `${prefix}${name}`,
          isDir,
          size: isDir ? 0 : files.get(filePath).content.length,
          modified: isDir ? 0 : files.get(filePath).mtime,
        })
      }
    }
    return Array.from(seen.values())
  }

  return {
    files,
    reads,
    fileChanged,
    async ListDirAsync(dir) {
      const normalized = String(dir).replace(/\/+$/, '')
      if (files.has(normalized)) throw new Error('ENOTDIR')
      return childrenOf(normalized)
    },
    async ReadFileAsync(filePath) {
      const snapshot = files.get(filePath)
      if (options.readDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.readDelayMs))
      }
      reads.push(filePath)
      if (!snapshot) return { error: 'ENOENT' }
      return { text: snapshot.content }
    },
    async StatAsync(filePath) {
      if (typeof options.failStat === 'function' && options.failStat(String(filePath))) {
        throw new Error('EACCES: permission denied')
      }
      const normalized = String(filePath).replace(/\/+$/, '')
      if (files.has(normalized)) {
        return { exists: true, isDir: false, size: files.get(normalized).content.length, modified: files.get(normalized).mtime }
      }
      return { exists: childrenOf(normalized).length > 0, isDir: true, size: 0, modified: 0 }
    },
    FileChanged: {
      Connect(callback) { return fileChanged.Connect(callback) },
    },
  }
}

function createContext(workspace) {
  const contributions = { commands: [], panels: [] }
  const openedPanels = []
  const openedFiles = []
  const services = {
    // OpenFile 在宿主契约里属于 Workspace 服务；测试桩挂到 workspace 上
    Workspace: Object.assign(workspace, {
      OpenFile(sessionId, filePath) { openedFiles.push([sessionId, filePath]) },
    }),
    Layout: {
      OpenPanel(panelId) { openedPanels.push(panelId) },
    },
  }
  const ctx = {
    id: 'opencode-awf-dashboard',
    half: 'window',
    contract: '1.22',
    options: {},
    services,
    GetService(name) {
      if (!services[name]) throw new Error(`missing fake service: ${name}`)
      return services[name]
    },
    CreateSignal: createSignal,
    AddCommand(spec) { contributions.commands.push(spec); return { Withdraw() {}, Refresh() {} } },
    AddPanel(spec) { contributions.panels.push(spec); return { Withdraw() {}, Refresh() {} } },
  }
  return { ctx, contributions, openedPanels, openedFiles }
}

function createView() {
  const view = {
    dark: true,
    reducedMotion: false,
    _key: null,
    _version: null,
    _tree: null,
    Memo(key, version, build) {
      if (view._key !== key || view._version !== version) {
        view._key = key
        view._version = version
        view._tree = build()
      }
      return view._tree
    },
    Handler(callback) { return callback },
  }
  return view
}

function walk(node, visit) {
  if (node == null) return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.children || []) walk(child, visit)
}

function findAll(tree, predicate) {
  const out = []
  walk(tree, (node) => {
    if (node.tag && predicate(node)) out.push(node)
  })
  return out
}

function textContent(tree) {
  const parts = []
  walk(tree, (node) => {
    if (!node.tag) return
    if (node.tag === 'text') parts.push(String(node.props.content ?? ''))
    if (typeof node.props.text === 'string') parts.push(node.props.text)
    if (typeof node.props.source === 'string') parts.push(node.props.source)
    if (Array.isArray(node.props.items)) {
      for (const item of node.props.items) {
        if (item && typeof item.label === 'string') parts.push(item.label)
        if (item && typeof item.badge === 'string') parts.push(item.badge)
      }
    }
    if (typeof node.props.label === 'string') parts.push(node.props.label)
  })
  return parts.join('\n')
}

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

### 验收标准
- [x] 账本解析
- [ ] Desktop 面板

### 下一步
复核后归档。
`

const DONE_BLOCK = `## [DEV-010] 已完成任务

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | done |
| 完成日期 | 2026-12-18 |

### 摘要
已归档。
`

function fixtureFiles() {
  return {
    '/work/proj/agent-workflow/project.yaml': 'id: proj\nname: 示例项目\npurpose: 验证 OpenCode 看板\n',
    '/work/proj/agent-workflow/FRAMEWORK_VERSION': '1.6.0\n',
    '/work/proj/agent-workflow/tasks/status.md': { content: '# status', mtime: 10000 },
    '/work/proj/agent-workflow/tasks/dev/current/DEV-249.md': { content: CURRENT_BLOCK, mtime: 9500 },
    '/work/proj/agent-workflow/tasks/dev/current/README.md': { content: '索引', mtime: 9400 },
    '/work/proj/agent-workflow/tasks/dev/todo/DEV-003.md': {
      content: '## [DEV-003] 待办任务\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P2 |\n| 登记日期 | 2026-12-10 |\n',
      mtime: 9600,
    },
    '/work/proj/agent-workflow/tasks/dev/todo/README.md': { content: 'todo 索引', mtime: 9600 },
    '/work/proj/agent-workflow/tasks/dev/done/DEV-010.md': { content: DONE_BLOCK, mtime: 9900 },
    '/work/proj/agent-workflow/tasks/dev/done/README.md': { content: 'done 索引', mtime: 9900 },
    '/work/proj/agent-workflow/tasks/docs/todo/DOCS-009.md': {
      content: '## [DOCS-009] 文档待办\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P1 |\n| 登记日期 | 2026-12-12 |\n',
      mtime: 9700,
    },
    '/work/proj/agent-workflow/tasks/docs/todo/README.md': { content: 'docs todo 索引', mtime: 9700 },
    '/work/proj/agent-workflow/tasks/docs/current/README.md': { content: 'docs current 索引', mtime: 9700 },
    '/work/proj/agent-workflow/tasks/docs/done/README.md': { content: 'docs done 索引', mtime: 9700 },
  }
}

const PLUGIN = loadPluginDefinition()
const PANEL_PROPS = { sessionId: 's1', directory: '/work/proj', width: 380, active: true, placement: 'side' }

test('registers the open command and dashboard panel; command opens the panel', () => {
  const ws = createFakeWorkspace(fixtureFiles())
  const { ctx, contributions, openedPanels } = createContext(ws)
  PLUGIN.setup(ctx)

  assert.equal(contributions.commands.length, 1)
  const command = contributions.commands[0]
  assert.equal(command.id, 'open')
  assert.equal(command.group, 'Agent Workflow')
  assert.equal(command.slash.name, 'awf')
  assert.equal(command.requiresSession, true)
  command.run()
  assert.deepEqual(openedPanels, ['dashboard'])

  assert.equal(contributions.panels.length, 1)
  const panel = contributions.panels[0]
  assert.equal(panel.id, 'dashboard')
  assert.equal(panel.title, 'Agent Workflow')
  assert.equal(panel.icon, 'checklist')
  assert.equal(typeof panel.render, 'function')
  assert.equal(typeof panel.onFocus, 'function')
})

test('renders the ledger, switches todo tabs, opens task/archive detail, and goes back', async () => {
  const ws = createFakeWorkspace(fixtureFiles())
  const { ctx, contributions, openedFiles } = createContext(ws)
  PLUGIN.setup(ctx)
  const panel = contributions.panels[0]
  const view = createView()

  panel.onFocus(PANEL_PROPS)
  let tree = panel.render(view, PANEL_PROPS)
  await drain()
  tree = panel.render(view, PANEL_PROPS)
  let text = textContent(tree)

  // 面板标题栏已显示插件名，面板内不再重复渲染「Agent Workflow」标题行
  assert.equal(text.includes('Agent Workflow'), false)
  assert.ok(text.includes('示例项目'))
  assert.ok(text.includes('验证 OpenCode 看板'))
  assert.ok(text.includes('账本新鲜'))
  assert.equal(text.includes('骨架 v1.6.0'), false, '项目卡不显示骨架版本徽章')
  assert.equal(text.includes('骨架'), false)
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version
  assert.ok(text.includes(`v${pkgVersion}`), '项目卡显示插件版本（与 package.json / plugin.toml 一致）')
  assert.ok(text.includes('当前任务'))
  assert.ok(text.includes('OpenCode 版工作流看板插件'))
  assert.ok(text.includes('DEV-249'))
  assert.ok(text.includes('Owner lead'))
  assert.ok(text.includes('待办任务'))
  assert.ok(text.includes('DEV-010'))
  assert.ok(text.includes('已完成任务'))
  assert.ok(text.includes('2026-12-18'))

  // 对齐 DSH 效果：主面板一个滚动容器 + 当前任务/待办两个分区各自限高独立滚动
  const scrollContainers = findAll(tree, (node) => node.tag === 'col' && node.props && node.props.scrollY === true)
  assert.ok(scrollContainers.length >= 3, '主容器 + 当前任务列表 + 待办列表都应可滚动')
  const mainScroll = findAll(tree, (node) => node.props && node.props.key === 'awf-main-scroll')[0]
  assert.ok(mainScroll)
  assert.equal(mainScroll.props.grow, 1)
  assert.equal(mainScroll.props.minH, 0)
  assert.equal(mainScroll.props.scrollY, true)

  const currentScroll = findAll(tree, (node) => node.props && node.props.key === 'awf-current-list')[0]
  const todoScroll = findAll(tree, (node) => node.props && node.props.key === 'awf-todo-list')[0]
  assert.ok(currentScroll && todoScroll, '当前任务 / 待办列表均有独立滚动区域')
  for (const container of [currentScroll, todoScroll]) {
    // 与 OpenCode 内置 maxH+scrollY 区域同写法（不设 shrink，避免面板变矮时被压扁而不是外层滚动）
    assert.equal(container.props.w, 'full')
    assert.equal(container.props.shrink, undefined)
    assert.equal(container.props.scrollY, true)
    assert.equal(container.props.pr, undefined, '不预留右内边距：没有滚动条时 item 保持整宽')
    assert.equal(container.props.pl, undefined)
  }
  assert.equal(currentScroll.props.maxH, 320)
  assert.equal(todoScroll.props.maxH, 280)

  const tabs = findAll(tree, (node) => node.tag === 'tabs')
  assert.equal(tabs.length, 1)
  assert.equal(tabs[0].props.value, 'dev')
  assert.deepEqual(
    tabs[0].props.items.map((item) => [item.id, item.label, item.badge]),
    [['dev', '开发', '1'], ['debug', '调试', '0'], ['docs', '文档', '1']],
  )

  // 切换待办类型到 docs
  tabs[0].props.onChange({ value: 'docs' })
  tree = panel.render(view, PANEL_PROPS)
  text = textContent(tree)
  assert.ok(text.includes('DOCS-009'))
  assert.ok(text.includes('文档待办'))
  assert.ok(!text.includes('待办任务\n'))

  // 当前任务 → 任务详情
  const currentRow = findAll(tree, (node) => node.props && node.props.key === 'current:dev:DEV-249')[0]
  assert.ok(currentRow)
  currentRow.props.onPress()
  await drain()
  tree = panel.render(view, PANEL_PROPS)
  text = textContent(tree)
  assert.ok(text.includes('任务详情 · 开发 / current'))
  const markdown = findAll(tree, (node) => node.tag === 'markdown')
  assert.equal(markdown.length, 1)
  assert.ok(markdown[0].props.source.startsWith('## [DEV-249]'))
  assert.ok(markdown[0].props.source.includes('### 验收标准'))
  const detailScroll = findAll(tree, (node) => node.tag === 'col' && node.props && node.props.scrollY === true)
  assert.ok(detailScroll.length >= 1)
  assert.equal(detailScroll[0].props.key, 'awf-detail-scroll')
  assert.equal(detailScroll[0].props.minH, 0)
  assert.equal(detailScroll[0].props.grow, 1)

  const openFileBtn = findAll(tree, (node) => node.tag === 'button' && node.props.text === '打开源文件')[0]
  assert.ok(openFileBtn)
  openFileBtn.props.onPress()
  assert.deepEqual(openedFiles, [['s1', '/work/proj/agent-workflow/tasks/dev/current/DEV-249.md']])

  // 返回看板
  const backBtn = findAll(tree, (node) => node.tag === 'button' && node.props.text === '返回')[0]
  assert.ok(backBtn)
  backBtn.props.onPress()
  tree = panel.render(view, PANEL_PROPS)
  assert.ok(textContent(tree).includes('当前任务'))

  // 最近完成 → 归档详情
  const doneRow = findAll(tree, (node) => node.props && node.props.key === 'done:dev:DEV-010')[0]
  assert.ok(doneRow)
  doneRow.props.onPress()
  await drain()
  tree = panel.render(view, PANEL_PROPS)
  const archiveMd = findAll(tree, (node) => node.tag === 'markdown')[0]
  assert.ok(archiveMd)
  assert.ok(archiveMd.props.source.startsWith('## [DEV-010] 已完成任务'))
})

test('refreshes on Workspace.FileChanged and on the refresh button', async () => {
  const ws = createFakeWorkspace(fixtureFiles())
  const { ctx, contributions } = createContext(ws)
  PLUGIN.setup(ctx)
  const panel = contributions.panels[0]
  const view = createView()

  panel.onFocus(PANEL_PROPS)
  panel.render(view, PANEL_PROPS)
  await drain()
  let tree = panel.render(view, PANEL_PROPS)
  assert.ok(textContent(tree).includes('DEV-249'))

  // 新增任务文件 + FileChanged（防抖 200ms；测试桩 delay 走 0ms）
  ws.files.set('/work/proj/agent-workflow/tasks/dev/current/DEV-250.md', {
    content: '## [DEV-250] 实时刷新任务\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P2 |\n| 状态 | active |\n| Owner | lead |\n| 最近更新 | 2026-12-21 |\n',
    mtime: 10001,
  })
  ws.fileChanged.Fire('/work/proj/agent-workflow/tasks/dev/current/DEV-250.md')
  await new Promise((resolve) => setTimeout(resolve, 20))
  await drain()
  tree = panel.render(view, PANEL_PROPS)
  assert.ok(textContent(tree).includes('实时刷新任务'))

  // 无关路径变化不触发刷新（内容未变也可忽略）；再改任务文件内容并用刷新按钮
  ws.files.set('/work/proj/agent-workflow/tasks/dev/current/DEV-250.md', {
    content: '## [DEV-250] 手动刷新后的标题\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P2 |\n| 状态 | active |\n| Owner | lead |\n| 最近更新 | 2026-12-21 |\n',
    mtime: 10002,
  })
  const refreshBtn = findAll(tree, (node) => node.tag === 'iconButton')[0]
  assert.ok(refreshBtn)
  refreshBtn.props.onPress()
  await drain()
  tree = panel.render(view, PANEL_PROPS)
  assert.ok(textContent(tree).includes('手动刷新后的标题'))
})

test('shows uninitialized guidance and reloads after initialization', async () => {
  const files = { '/work/empty/README.md': 'hello' }
  const ws = createFakeWorkspace(files)
  const { ctx, contributions } = createContext(ws)
  PLUGIN.setup(ctx)
  const panel = contributions.panels[0]
  const view = createView()
  const props = { ...PANEL_PROPS, directory: '/work/empty' }

  panel.render(view, props)
  await drain()
  let tree = panel.render(view, props)
  let text = textContent(tree)
  assert.ok(text.includes('当前项目尚未初始化工作流'))
  assert.ok(text.includes('/work/empty'))

  // agent 初始化项目后点「重新检查」
  ws.files.set('/work/empty/agent-workflow/project.yaml', { content: 'name: 新项目\npurpose: 初始化后\n', mtime: 20000 })
  ws.files.set('/work/empty/agent-workflow/tasks/status.md', { content: '# status', mtime: 20000 })
  ws.files.set('/work/empty/agent-workflow/tasks/dev/current/DEV-001.md', {
    content: '## [DEV-001] 第一个任务\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P1 |\n| 状态 | active |\n| Owner | lead |\n| 最近更新 | 2026-12-21 |\n',
    mtime: 20000,
  })
  const retry = findAll(tree, (node) => node.tag === 'button' && node.props.text === '重新检查')[0]
  assert.ok(retry)
  retry.props.onPress()
  await drain()
  tree = panel.render(view, props)
  text = textContent(tree)
  assert.ok(text.includes('新项目'))
  assert.ok(text.includes('第一个任务'))
})

test('legacy done archive without a task block falls back to summary detail', async () => {
  const files = {
    '/work/legacy/agent-workflow/project.yaml': 'name: legacy\n',
    '/work/legacy/agent-workflow/tasks/status.md': { content: '# status', mtime: 5000 },
    '/work/legacy/agent-workflow/tasks/dev/done.md': {
      content: '| ID | P | 描述 | 完成日期 |\n|---|---|---|---|\n| DEV-001 | P2 | 旧完成 | 2026-12-02 |\n',
      mtime: 4000,
    },
  }
  const ws = createFakeWorkspace(files)
  const { ctx, contributions } = createContext(ws)
  PLUGIN.setup(ctx)
  const panel = contributions.panels[0]
  const view = createView()
  const props = { ...PANEL_PROPS, directory: '/work/legacy' }

  panel.render(view, props)
  await drain()
  let tree = panel.render(view, props)
  const doneRow = findAll(tree, (node) => node.props && node.props.key === 'done:dev:DEV-001')[0]
  assert.ok(doneRow)
  doneRow.props.onPress()
  await drain()
  tree = panel.render(view, props)
  const markdown = findAll(tree, (node) => node.tag === 'markdown')[0]
  assert.ok(markdown)
  assert.ok(markdown.props.source.includes('仅摘要'))
  assert.ok(textContent(tree).includes('归档仅保留摘要'))
})

test('legacy todo row opens summary detail instead of failing', async () => {
  const files = {
    '/work/legacy-todo/agent-workflow/project.yaml': 'name: legacy-todo\n',
    '/work/legacy-todo/agent-workflow/tasks/status.md': { content: '# status', mtime: 5000 },
    '/work/legacy-todo/agent-workflow/tasks/dev/todo.md': {
      content: '| 任务ID | 优先级 | 描述 | 登记日期 |\n|---|---|---|---|\n| DEV-005 | P2 | 旧待办 | 2026-12-01 |\n',
      mtime: 4000,
    },
  }
  const ws = createFakeWorkspace(files)
  const { ctx, contributions } = createContext(ws)
  PLUGIN.setup(ctx)
  const panel = contributions.panels[0]
  const view = createView()
  const props = { ...PANEL_PROPS, directory: '/work/legacy-todo' }

  panel.render(view, props)
  await drain()
  let tree = panel.render(view, props)
  const todoRow = findAll(tree, (node) => node.props && node.props.key === 'todo:todo:dev:DEV-005')[0]
  assert.ok(todoRow)
  todoRow.props.onPress()
  await drain()
  tree = panel.render(view, props)
  const markdown = findAll(tree, (node) => node.tag === 'markdown')[0]
  assert.ok(markdown)
  assert.ok(markdown.props.source.startsWith('## [DEV-005] 旧待办'))
  assert.ok(markdown.props.source.includes('| 登记日期 | 2026-12-01 |'))
  assert.ok(markdown.props.source.includes('旧形态 todo.md'))
  assert.ok(textContent(tree).includes('旧形态 todo.md 仅保留摘要行'))
})

test('switching project directories clears a previously opened detail view', async () => {
  const ws = createFakeWorkspace(fixtureFiles())
  const { ctx, contributions } = createContext(ws)
  PLUGIN.setup(ctx)
  const panel = contributions.panels[0]
  const view = createView()

  panel.onFocus(PANEL_PROPS)
  panel.render(view, PANEL_PROPS)
  await drain()
  let tree = panel.render(view, PANEL_PROPS)
  const row = findAll(tree, (node) => node.props && node.props.key === 'current:dev:DEV-249')[0]
  row.props.onPress()
  await drain()
  tree = panel.render(view, PANEL_PROPS)
  assert.equal(findAll(tree, (node) => node.tag === 'markdown').length, 1)

  // 模拟切到另一个项目、再切回：onFocus 先于 render 触发，旧详情不应重现
  panel.onFocus({ ...PANEL_PROPS, directory: '/work/other' })
  panel.onFocus(PANEL_PROPS)
  tree = panel.render(view, PANEL_PROPS)
  assert.equal(findAll(tree, (node) => node.tag === 'markdown').length, 0)
  assert.ok(textContent(tree).includes('当前任务'))
  await drain()
})

test('FileChanged refreshes the content of an open task detail', async () => {
  const ws = createFakeWorkspace(fixtureFiles())
  const { ctx, contributions } = createContext(ws)
  PLUGIN.setup(ctx)
  const panel = contributions.panels[0]
  const view = createView()

  panel.onFocus(PANEL_PROPS)
  panel.render(view, PANEL_PROPS)
  await drain()
  let tree = panel.render(view, PANEL_PROPS)
  const row = findAll(tree, (node) => node.props && node.props.key === 'current:dev:DEV-249')[0]
  row.props.onPress()
  await drain()
  tree = panel.render(view, PANEL_PROPS)
  assert.ok(findAll(tree, (node) => node.tag === 'markdown')[0].props.source.includes('完成 OpenCode Desktop 看板面板。'))

  ws.files.set('/work/proj/agent-workflow/tasks/dev/current/DEV-249.md', {
    content: CURRENT_BLOCK.replace('完成 OpenCode Desktop 看板面板。', '详情刷新后的正文标记。'),
    mtime: 12000,
  })
  ws.fileChanged.Fire('/work/proj/agent-workflow/tasks/dev/current/DEV-249.md')
  await new Promise((resolve) => setTimeout(resolve, 20))
  await drain()
  tree = panel.render(view, PANEL_PROPS)
  const markdown = findAll(tree, (node) => node.tag === 'markdown')[0]
  assert.ok(markdown)
  assert.ok(markdown.props.source.includes('详情刷新后的正文标记。'))
  assert.ok(textContent(tree).includes('任务详情'))
})

test('FileChanged during an in-flight load triggers a follow-up reload', async () => {
  const ws = createFakeWorkspace(fixtureFiles(), { readDelayMs: 15 })
  const { ctx, contributions } = createContext(ws)
  PLUGIN.setup(ctx)
  const panel = contributions.panels[0]
  const view = createView()

  panel.onFocus(PANEL_PROPS)
  panel.render(view, PANEL_PROPS)
  await new Promise((resolve) => setTimeout(resolve, 2))
  ws.files.set('/work/proj/agent-workflow/tasks/dev/current/DEV-249.md', {
    content: '## [DEV-249] 加载期间更新的标题\n\n| 字段 | 内容 |\n|------|------|\n| 优先级 | P1 |\n| 状态 | active |\n| Owner | lead |\n| 最近更新 | 2026-12-21 |\n',
    mtime: 13000,
  })
  ws.fileChanged.Fire('/work/proj/agent-workflow/tasks/dev/current/DEV-249.md')
  await new Promise((resolve) => setTimeout(resolve, 150))
  await drain()

  const tree = panel.render(view, PANEL_PROPS)
  assert.ok(textContent(tree).includes('加载期间更新的标题'))
})

test('read failure shows an error banner with retry instead of uninitialized guidance', async () => {
  const ws = createFakeWorkspace(fixtureFiles(), {
    failStat: (filePath) => filePath.endsWith('/agent-workflow/project.yaml'),
  })
  const { ctx, contributions } = createContext(ws)
  PLUGIN.setup(ctx)
  const panel = contributions.panels[0]
  const view = createView()

  panel.render(view, PANEL_PROPS)
  await drain()
  const tree = panel.render(view, PANEL_PROPS)
  const text = textContent(tree)
  assert.ok(text.includes('读取账本失败'))
  assert.ok(text.includes('EACCES'))
  assert.ok(!text.includes('当前项目尚未初始化工作流'))
  assert.ok(findAll(tree, (node) => node.tag === 'button' && node.props.text === '重试').length === 1)
})

// dsh-awf-dashboard — 客户端 chunk 结构化测试（无需 GUI/宿主）
//
// 用桩模拟宿主的 ModuleLoader + react，加载 lib/client.js 后取 module.exports，
// 覆盖 DEV-179 新增/保留的纯函数：
//   WORKFLOW_STEPS / inferWorkflowStage / stageSummary（流程阶段推断与内联摘要）
// 类名契约相关断言（awf-stage*）在渲染层由宿主验证，这里只测纯函数语义。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

function loadClient(extraModules = {}) {
  const code = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
  let loaded = null
  const fakeWindow = {}
  fakeWindow.__ModuleLoader__ = { load(entry) { loaded = entry } }
  global.window = fakeWindow
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: () => [null, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useRef: () => ({}),
  }
  const requireStub = (id) => {
    if (id === 'react') return reactStub
    if (id in extraModules) return extraModules[id]
    throw new Error('chunk 不应 require 未声明的外部模块: ' + id)
  }
  const source = new Function('window', 'require', 'module', 'exports', code)
  source(fakeWindow, requireStub, { exports: {} }, {})
  assert.ok(loaded, '必须通过 window.__ModuleLoader__.load 注册')
  assert.equal(loaded.id, 'dsh-awf-dashboard')
  const mod = loaded.factory(requireStub)
  return mod
}

// h() 桩元素树遍历：展开函数组件（桩不自动渲染）→ 文本展开 + 按条件收集节点
// 注意：renderLedgerBody 内的展示组件均为无 hooks 纯函数（TaskCard/Pill/StageInline…），可安全展开。
function expand(node) {
  if (node == null || typeof node === 'string') return node
  if (typeof node.type === 'function') return node.type(node.props || {})
  return node
}
function textOf(node) {
  if (node == null) return ''
  if (typeof node === 'string') return node
  const ch = Array.isArray(node.children) ? node.children : (node.children != null ? [node.children] : [])
  return ch.map((c) => textOf(expand(c))).join('')
}
function findNodes(root, pred, out = []) {
  if (root == null) return out
  if (Array.isArray(root)) { for (const n of root) findNodes(n, pred, out); return out }
  if (typeof root === 'string') return out
  const expanded = expand(root)
  if (Array.isArray(expanded)) { for (const n of expanded) findNodes(n, pred, out); return out }
  if (expanded && pred(expanded)) out.push(expanded)
  const ch = expanded && Array.isArray(expanded.children) ? expanded.children
    : (expanded && expanded.children != null ? [expanded.children] : [])
  for (const c of ch) findNodes(c, pred, out)
  return out
}
const clsHas = (n, part) => n && n.props && typeof n.props.className === 'string' && n.props.className.includes(part)

test('DEV-179 客户端 chunk：宿主加载契约', () => {
  const mod = loadClient()
  assert.equal(typeof mod.apply, 'function')
  assert.ok(Array.isArray(mod.inject))
  // 纯函数导出契约（README 文档化 + 单测断言）
  assert.equal(typeof mod.inferWorkflowStage, 'function')
  assert.equal(typeof mod.stageSummary, 'function')
  assert.ok(mod.WORKFLOW_STEPS.dev && mod.WORKFLOW_STEPS.debug && mod.WORKFLOW_STEPS.docs)
})

test('DEV-179 inferWorkflowStage：各类型/状态映射', () => {
  const { inferWorkflowStage } = loadClient()
  // dev：认领/方案/实现/验证/Review/归档（6 步）
  assert.deepEqual(inferWorkflowStage({ type: 'dev', status: 'active' }).index, 0)
  assert.equal(inferWorkflowStage({ type: 'dev', status: 'active' }).paused, false)
  assert.deepEqual(inferWorkflowStage({ type: 'dev', status: 'verify' }).index, 3)
  assert.deepEqual(inferWorkflowStage({ type: 'dev', status: 'review' }).index, 4)
  assert.deepEqual(inferWorkflowStage({ type: 'dev', status: 'handoff' }).index, 4)
  // debug：认领/选择诊断方式/收集证据/验证假设/修复与回归/归档（6 步）；verify=验证假设
  assert.deepEqual(inferWorkflowStage({ type: 'debug', status: 'verify' }).index, 3)
  // docs：认领/大纲与核实/撰写/审阅/归档（5 步）；verify/review=审阅
  assert.deepEqual(inferWorkflowStage({ type: 'docs', status: 'verify' }).index, 3)
  assert.deepEqual(inferWorkflowStage({ type: 'docs', status: 'review' }).index, 3)
  // blocked：停在 active 对应阶段并标注暂停
  const blk = inferWorkflowStage({ type: 'dev', status: 'blocked' })
  assert.equal(blk.paused, true)
  assert.deepEqual(blk.index, 0)
  // 未知类型 / 空入参 → null
  assert.equal(inferWorkflowStage({ type: 'nope', status: 'active' }), null)
  assert.equal(inferWorkflowStage(null), null)
  assert.equal(inferWorkflowStage({}), null)
})

test('DEV-179 stageSummary：内联阶段摘要文本（「流程 · <阶段> · 位置/总步数」）', () => {
  const { stageSummary, WORKFLOW_STEPS } = loadClient()
  const v = stageSummary({ type: 'dev', status: 'verify' })
  assert.equal(v.total, WORKFLOW_STEPS.dev.length)
  assert.equal(v.index, 3)
  assert.equal(v.current.label, '验证')
  assert.equal(v.text, '流程 · 验证 · 4/6')
  assert.equal(v.paused, false)
  // docs active → 1/5
  const d = stageSummary({ type: 'docs', status: 'active' })
  assert.equal(d.text, '流程 · 认领 · 1/5')
  // blocked → paused 语义保留，位置停在 active 阶段
  const b = stageSummary({ type: 'dev', status: 'blocked' })
  assert.equal(b.paused, true)
  assert.equal(b.text, '流程 · 认领 · 1/6')
  // 未知类型 → null
  assert.equal(stageSummary({ type: 'nope' }), null)
  assert.equal(stageSummary(null), null)
})

test('DEV-179 renderLedgerBody：当前任务行保持可点击（DEV-182 起无内联阶段徽章）+ DEV-205 版本 chip', () => {
  const mod = loadClient()
  const ledger = {
    project: { name: 'demo', path: '/tmp/demo' },
    current: [
      { id: 'DEV-1', type: 'dev', status: 'verify', prio: 'P1', title: '任务一', owner: 'lead', updated: '11-06' },
      { id: 'DEV-2', type: 'dev', status: 'blocked', prio: 'P2', title: '任务二', owner: 'lead' },
      { id: 'DOC-1', type: 'docs', status: 'active', title: '文档任务' },
    ],
    todo: [],
    recent: [],
  }
  const items = mod.renderLedgerBody(ledger, { onOpenSource: () => {}, onOpenArchive: () => {} })

  // DEV-182：静态流程阶段徽章/迷你分段已移除（status 静态映射无真实数据监控意义）
  const chips = findNodes(items, (n) => clsHas(n, 'awf-stage-chip'))
  assert.equal(chips.length, 0, 'DEV-182 起不再渲染 awf-stage-chip')
  const segs = findNodes(items, (n) => n && n.props && n.props.className === 'awf-stage-seg')
  assert.equal(segs.length, 0, 'DEV-182 起不再渲染 awf-stage-seg')

  // 回归：点击任务行仍打开详情（onClick 保留在 awf-row-clickable 上）
  const rows = findNodes(items, (n) => clsHas(n, 'awf-row-clickable'))
  assert.ok(rows.length >= 3, '当前任务行保持可点击')
  assert.equal(typeof rows[0].props.onClick, 'function')
})

test('DEV-205 renderLedgerBody：技能版本 chip 常显 + outdated 按骨架差量文案', () => {
  const mod = loadClient()
  const ledger = {
    project: { name: 'demo', path: '/tmp/demo' },
    current: [], todo: [], recent: [],
  }
  // outdated：唯一 chip 显示技能版本；Framework-Version 只决定黄色状态与升级提示
  const outdatedItems = mod.renderLedgerBody(ledger, {
    onOpenSource: () => {},
    versions: {
      status: 'outdated', installed: 'v0.9.0', installedFramework: 'v0.9.0', latestFramework: 'v1.0.0',
      upgradeTo: 'v1.0.0（骨架升级）', skillVersion: 'v1.4.1', latestAWF: 'v2', latestRelease: '1.4.1',
    },
    onUpgrade: () => {},
  })
  const chips = findNodes(outdatedItems, (n) => n && n.type === 'button' && n.props && String(n.props.title || '').includes('工作流可升级'))
  assert.equal(chips.length, 1, '只保留原版本位置的单一 chip')
  assert.match(textOf(chips[0]), /v1\.4\.1/, '唯一 chip 显示技能版本')
  assert.doesNotMatch(textOf(chips[0]), /0\.9\.0|1\.0\.0/, '唯一 chip 不显示 Framework-Version')
  assert.match(String(chips[0].props.title), /Framework-Version/)

  // latest：唯一 chip 仍显示技能版本（v1.4.1），不显示骨架版本
  const latestItems = mod.renderLedgerBody(ledger, {
    onOpenSource: () => {},
    versions: { status: 'latest', installed: 'v1.0.0', installedFramework: 'v1.0.0', latestFramework: 'v1.0.0', skillVersion: 'v1.4.1' },
  })
  const latestChip = findNodes(latestItems, (n) => n && n.props && String(n.props.title || '').includes('工作流已最新'))
  assert.equal(latestChip.length, 1)
  const latestButtons = findNodes(latestItems, (n) => n && n.type === 'button' && n.props && String(n.props.title || '').includes('工作流已最新'))
  assert.equal(latestButtons.length, 1)
  assert.match(textOf(latestButtons[0]), /v1\.4\.1/)
  assert.doesNotMatch(textOf(latestButtons[0]), /1\.0\.0/)

  // 无版本信号 → 无版本 chip（兼容旧 client 契约）
  const noVs = mod.renderLedgerBody(ledger, { onOpenSource: () => {} })
  assert.equal(findNodes(noVs, (n) => n && n.type === 'button' && n.props && String(n.props.title || '').includes('工作流')).length, 0)
})

test('DEV-209 项目卡单一 chip 显示技能版：不显示项目残留版号或骨架版', async () => {
  const mod = loadClient()
  const ledger = { project: { name: 'demo', path: '/tmp/demo' }, current: [], todo: [], recent: [] }
  // 存量项目：无 FRAMEWORK_VERSION（installedFramework=null），installed 回退到残留发布版 1.4.0 → 不显示该数字
  const items = mod.renderLedgerBody(ledger, {
    onOpenSource: () => {},
    versions: { status: 'latest', installed: 'v1.4.0', installedFramework: null, latestFramework: 'v1.5.0', skillVersion: 'v1.5.0' },
  })
  const chip = findNodes(items, (n) => n && n.props && String(n.props.title || '').includes('工作流已最新'))
  assert.equal(chip.length, 1, 'latest 状态 chip 存在')
  assert.match(textOf(chip[0]), /v1\.5\.0/, '单一 chip 显示技能版本')
  assert.ok(!/1\.4\.0|1\.5\.0.*骨架/.test(textOf(chip[0])), '不显示项目残留版号或骨架标签')
  // outdated 存量未迁移：仍显示技能版本，黄色状态只由 Framework-Version 决定
  const items2 = mod.renderLedgerBody(ledger, {
    onOpenSource: () => {},
    versions: { status: 'outdated', installed: 'v1.4.0', installedFramework: null, latestFramework: 'v1.5.0', skillVersion: 'v1.5.0', upgradeTo: 'v1.5.0（骨架升级）' },
  })
  const chip2 = findNodes(items2, (n) => n && n.props && String(n.props.title || '').includes('工作流可升级'))
  assert.equal(chip2.length, 1)
  assert.match(textOf(chip2[0]), /v1\.5\.0/, 'outdated 也显示技能版本')
  assert.doesNotMatch(textOf(chip2[0]), /1\.4\.0/, 'outdated 不显示残留发布版号')
  // 不存在第二个技能版本 chip；项目卡只有上面的单一版本 chip
  const duplicateSkillChips = findNodes(items, (n) => n && n.props && String(n.props.title || '').includes('技能版本'))
  assert.equal(duplicateSkillChips.length, 0, '不得新增技能版本 chip')
})

test('DEV-216 renderLedgerBody：当前任务行内联停滞/逾期徽章（单行、静态、无动画）', () => {
  const mod = loadClient()
  const ledger = {
    project: { name: 'demo', path: '/tmp/demo' },
    current: [
      { id: 'DEV-1', type: 'dev', status: 'active', prio: 'P1', title: '停滞任务', owner: 'a', updated: '11-01', stale: true, overdue: false },
      { id: 'DEV-2', type: 'dev', status: 'active', prio: 'P2', title: '逾期任务', owner: 'b', updated: '10-20', stale: true, overdue: true },
      { id: 'DEV-3', type: 'dev', status: 'active', prio: 'P3', title: '新鲜任务', owner: 'c', updated: '11-08', stale: null, overdue: null },
    ],
    todo: [], recent: [],
  }
  const items = mod.renderLedgerBody(ledger, { onOpenSource: () => {}, onOpenArchive: () => {} })

  // 结构断言：只有 stale/overdue=true 的行渲染 awf-aging 徽章（null/无信号不渲染）
  const badges = findNodes(items, (n) => clsHas(n, 'awf-aging'))
  assert.equal(badges.length, 2, '仅 2 个任务渲染停滞/逾期徽章')
  const staleNode = badges.find((n) => clsHas(n, 'awf-aging-stale'))
  const overdueNode = badges.find((n) => clsHas(n, 'awf-aging-overdue'))
  assert.ok(staleNode && overdueNode, 'stale/overdue 徽章类名契约存在（awf-aging-stale / awf-aging-overdue）')
  assert.match(textOf(staleNode), /停滞/)
  assert.match(textOf(overdueNode), /逾期/)
  assert.equal(overdueNode.props.title.includes('7 天'), true, '逾期徽章 title 带阈值说明')
  assert.equal(staleNode.props.title.includes('3 天'), true, '停滞徽章 title 带阈值说明')

  // 单行/静态约束：徽章不挂任何动画类（awf-blip/breathe/flow/live/shimmer/spin）
  for (const b of badges) {
    assert.ok(!/awf-(blip|breathe|flow|live|shimmer|spin)/.test(b.props.className), '徽章无动画类: ' + b.props.className)
  }
  // 徽章位于当前任务行（awf-row）内：三条任务行均存在且可点击（回归不破坏）
  const rows = findNodes(items, (n) => clsHas(n, 'awf-row-clickable'))
  assert.ok(rows.length >= 3, '当前任务行保持完整')
  // 任务 1 行内恰好一个徽章（type/prio pill 之外只加一枚 aging 徽章）
  const row1 = rows[0]
  const row1Aging = findNodes(row1, (n) => clsHas(n, 'awf-aging'))
  assert.equal(row1Aging.length, 1, '单个任务行只渲染一枚 aging 徽章')

  // agingBadge 纯函数导出契约
  assert.deepEqual(mod.agingBadge({ stale: true, overdue: false }), { kind: 'stale', label: '停滞' })
  assert.deepEqual(mod.agingBadge({ stale: true, overdue: true }), { kind: 'overdue', label: '逾期' })
  assert.deepEqual(mod.agingBadge({ stale: false, overdue: false }), null)
  assert.equal(mod.agingBadge({ stale: null, overdue: null }), null)
  assert.equal(mod.agingBadge(null), null)
  assert.equal(mod.agingBadge({}), null)
})

// ---- DEV-232：better-sidebar 在场时不重复注册原生 tab kind（撞车回归） ----

function makeApplyCtx({ hasBetter }) {
  const sidebarTabs = []
  const registry = {
    register(def) { sidebarTabs.push(def); return () => {} },
    get() { return undefined },
  }
  const injects = []
  const ctx = {
    effect(fn) { const d = fn(); return () => { try { d && d() } catch { /* 忽略 */ } } },
    slots: { inject: () => () => {}, register: () => () => {} },
    get: (key) => (key === 'betterSidebar' ? (hasBetter ? {} : undefined) : undefined),
    inject(keys, cb) { injects.push({ keys, cb }); return () => {} },
    _fire(serviceKey, value) {
      for (const { keys, cb } of injects) if (keys.includes(serviceKey)) cb({ get: (k) => (k === serviceKey ? value : undefined) })
    },
  }
  return { ctx, sidebarTabs, registry }
}

test('DEV-232 better-sidebar 在场 → 不注册原生 tab kind', async () => {
  const mod = loadClient()
  const { ctx, sidebarTabs } = makeApplyCtx({ hasBetter: true })
  mod.apply(ctx)
  await new Promise((r) => setTimeout(r, 10))
  ctx._fire('sidebarRightTabs', { register: (d) => { sidebarTabs.push(d); return () => {} }, get: () => undefined })
  assert.equal(sidebarTabs.length, 0, 'better-sidebar 镜像负责注册，插件不应自注册')
})

test('DEV-232 无 better-sidebar → 自注册 kind 一次（宿主原生右栏兜底）', async () => {
  const mod = loadClient()
  const { ctx, sidebarTabs } = makeApplyCtx({ hasBetter: false })
  mod.apply(ctx)
  await new Promise((r) => setTimeout(r, 10))
  ctx._fire('sidebarRightTabs', { register: (d) => { sidebarTabs.push(d); return () => {} }, get: () => undefined })
  assert.equal(sidebarTabs.length, 1)
  assert.equal(sidebarTabs[0].id, 'awf-dashboard')
  assert.equal(sidebarTabs[0].kind, 'awf-dashboard')
  assert.equal(sidebarTabs[0].priority, 'extension')
})

// ---- DEV-244：账本事件 SSE 全局单例（防 6 连接上限占满导致会话打开卡死） ----
test('DEV-244 共享 SSE：多面板只开一条连接，退订到 0 才关闭', () => {
  const created = []
  class FakeES {
    constructor(url) { this.url = url; this.closed = false; created.push(this) }
    close() { this.closed = true }
  }
  const prev = global.EventSource
  global.EventSource = FakeES
  try {
    const mod = loadClient()
    const offA = mod.subscribeLedgerEvents(() => {})
    const offB = mod.subscribeLedgerEvents(() => {})
    assert.equal(created.length, 1, '两个订阅者共享同一条 EventSource')
    assert.equal(created[0].url, '/awf/events')
    offA()
    assert.equal(created[0].closed, false, '还有订阅者时不关闭连接')
    offA() // 幂等：重复退订不重复减计数
    offB()
    assert.equal(created[0].closed, true, '最后一个订阅者退订后关闭连接')
    assert.equal(mod.isLedgerEventsOpen(), false)
    // 重新订阅 → 新开一条（不复用已关闭的连接）
    const offC = mod.subscribeLedgerEvents(() => {})
    assert.equal(created.length, 2)
    offC()
    assert.equal(created[1].closed, true)
  } finally {
    if (prev === undefined) delete global.EventSource
    else global.EventSource = prev
  }
})


// ---- DEV-245：插件图标内联 SVG（不依赖宿主 sprite 符号名） ----
test('DEV-245 AwfIcon：内联 SVG 四路径，不引用宿主 sprite', () => {
  const mod = loadClient()
  const icon = mod.AwfIcon({ size: 14 })
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props.viewBox, '0 0 16 16')
  assert.equal(Array.isArray(icon.children) ? icon.children.length : 1, 4, '四段 checklist 路径')
  const text = JSON.stringify(icon)
  assert.ok(!text.includes('dsw-icon-checklist'), '不得再引用宿主旧符号名')
  assert.ok(!text.includes('"use"'), '不得用 <use> 引用 sprite')
})


// ---- DEV-246：优先使用 DSH 官方图标组件，缺失时回退内联 ----
test('DEV-246 AwfIcon：宿主提供 IconChecklistOutlineRegular 时用它', () => {
  const HostIcon = () => null
  const mod = loadClient({ '@deepseek-ai/dsh-client-ui-primitives/client': { IconChecklistOutlineRegular: HostIcon } })
  const icon = mod.AwfIcon({ size: 14 })
  assert.equal(icon.type, HostIcon, '应渲染宿主图标组件')
  assert.equal(icon.props.size, 14, '尺寸透传给宿主组件')
})

// ---- 滚动条对齐：当前任务 / 待办两个滚动框水平几何必须完全一致 ----
test('列表对齐：当前任务与待办滚动容器同宽同盒模型、隐藏滚动条但保留滚动', () => {
  const mod = loadClient()
  const ledger = {
    project: { name: 'demo', path: '/tmp/demo' },
    current: Array.from({ length: 6 }, (_, i) => ({
      id: `DEV-${i + 1}`, type: 'dev', status: 'active', prio: 'P1',
      title: `任务${i + 1}`, owner: 'lead', updated: '12-01',
    })),
    todo: [{
      type: 'dev',
      rows: Array.from({ length: 6 }, (_, i) => ({ id: `DEV-1${i}`, prio: 'P2', desc: `待办${i}` })),
    }],
    recent: [{ id: 'DEV-0', type: 'dev', date: '12-01', desc: '已完成' }],
  }
  const items = mod.renderLedgerBody(ledger, { onOpenSource: () => {}, onOpenArchive: () => {} })
  const scrolls = findNodes(items, (n) => {
    const s = n && n.props && n.props.style
    return s && s.overflowY === 'auto' && (s.maxHeight === 320 || s.maxHeight === 280)
  })
  assert.equal(scrolls.length, 2, '当前任务与待办两个列表滚动容器存在')
  const a = scrolls[0].props.style
  const b = scrolls[1].props.style
  assert.equal(a.width, '100%')
  assert.equal(b.width, '100%')
  assert.equal(a.boxSizing, 'border-box')
  assert.equal(b.boxSizing, 'border-box')
  assert.equal(a.paddingRight, undefined, '不额外加右内边距：item 保持整宽')
  assert.equal(b.paddingRight, undefined, '不额外加右内边距：item 保持整宽')
  assert.equal(a.scrollbarGutter, b.scrollbarGutter, '两侧 gutter 策略一致')
  assert.equal(a.scrollbarGutter, undefined, '不预留 gutter：不占宽')
  assert.equal(a.scrollbarWidth, 'none', '隐藏滚动条外观但保留 overflowY:auto 滚动')
  assert.equal(b.scrollbarWidth, 'none', '隐藏滚动条外观但保留 overflowY:auto 滚动')
  assert.ok(String(scrolls[0].props.className).includes('awf-scroll-hidden'))
  assert.ok(String(scrolls[1].props.className).includes('awf-scroll-hidden'))
})

// ---- SECTION-ICON：当前任务/待办/最近完成 三个分区各有独立图标与语义色 ----
test('SECTION-ICON 分区标题：当前任务/待办/最近完成 图标各不相同', () => {
  const mod = loadClient()
  const ledger = {
    project: { name: 'demo', path: '/tmp/demo' },
    current: [{ id: 'DEV-1', type: 'dev', status: 'active', prio: 'P1', title: '任务一', owner: 'lead' }],
    todo: [{ type: 'dev', rows: [{ id: 'DEV-2', prio: 'P1', desc: '待办一' }] }],
    recent: [{ id: 'DEV-0', type: 'dev', date: '12-01', desc: '已完成' }],
  }
  const items = mod.renderLedgerBody(ledger, { onOpenSource: () => {}, onOpenArchive: () => {} })
  const icons = findNodes(items, (n) => n && n.props && typeof n.props['data-section-icon'] === 'string')
  assert.deepEqual(icons.map((n) => n.props['data-section-icon']), ['current', 'todo', 'done'])
  const shapes = icons.map((n) => JSON.stringify(n.children))
  assert.equal(new Set(shapes).size, 3, '三个分区图标形状必须互不相同（不能同一个 glyph 复用）')
  const labels = findNodes(items, (n) => n && n.props && n.props.style && n.props.style.fontWeight === 700 && n.props.style.letterSpacing === '.02em').map((n) => textOf(n))
  for (const label of ['当前任务', '待办', '最近完成']) assert.ok(labels.includes(label), '缺少分区标签 ' + label)
})

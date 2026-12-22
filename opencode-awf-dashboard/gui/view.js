// opencode-awf-dashboard — 看板 UI 树构建（纯函数，便于单测）
//
// 只负责把 controller 提供的状态（账本数据 / 详情 / 选中待办类型）
// 转换成 OpenCode Desktop GUI 的 ui.* 节点树；不直接触碰宿主服务。

'use strict'

const ui = require('@opencode/ui')
const { TASK_TYPES, blockTitle } = require('./ledger.js')

const TYPE_LABEL = { dev: '开发', debug: '调试', docs: '文档' }
const PRIO_VARIANT = { P0: 'danger', P1: 'warning', P2: 'neutral', P3: 'subtle' }

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatDateTime(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  if (!Number.isFinite(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function sectionHeader(icon, title, count, iconColor) {
  return ui.row({ w: 'full', gap: 6, align: 'center' }, [
    ui.icon(icon, { size: 14, color: iconColor || 'accent' }),
    ui.text(title, { size: 12, weight: 'semibold', color: 'text-strong' }),
    count == null ? null : ui.badge({ text: String(count), variant: count > 0 ? 'accent' : 'subtle' }),
  ])
}

function emptyText(message) {
  return ui.text(message, { size: 12, color: 'text-weaker', px: 2, py: 4 })
}

function errorBanner(message) {
  return ui.col({ w: 'full', pad: 10, gap: 4, fill: 'status-danger-bg', radius: 6 }, [
    ui.row({ gap: 6, align: 'center' }, [
      ui.icon('circle-exclamation', { size: 13, color: 'status-danger' }),
      ui.text('读取账本失败', { size: 12, weight: 'semibold', color: 'status-danger' }),
    ]),
    ui.text(String(message || '未知错误'), { size: 11, color: 'status-danger', wrap: true }),
  ])
}

function loadingState(message) {
  return ui.col({ w: 'full', grow: 1, center: true, gap: 8, py: 32 }, [
    ui.loader({}),
    ui.text(message || '正在读取账本…', { size: 12, color: 'text-weak' }),
  ])
}

function projectCard(data) {
  const project = data.project || {}
  const fresh = data.status && data.status.fresh
  const chips = []
  chips.push(ui.badge({ text: fresh ? '账本新鲜' : '账本需刷新', variant: fresh ? 'success' : 'warning' }))
  if (project.frameworkVersion) {
    chips.push(ui.badge({ text: `骨架 v${project.frameworkVersion}`, variant: 'subtle', mono: true }))
  }
  const updated = data.status && data.status.updatedMs
    ? `status.md 更新于 ${formatDateTime(data.status.updatedMs)}`
    : '未找到 status.md 更新时间'

  return ui.col({ w: 'full', pad: 12, gap: 6, fill: 'surface-1', radius: 8 }, [
    ui.row({ w: 'full', gap: 6, align: 'center', wrap: true }, [
      ui.text(project.name || '未命名项目', { size: 15, weight: 'semibold', color: 'text-strong', grow: 1, shrink: true }),
      ...chips,
    ]),
    project.purpose ? ui.text(`⌁ ${project.purpose}`, { size: 12, color: 'text-weak', wrap: true }) : null,
    ui.text(project.path || '', { size: 11, color: 'text-weaker', mono: true, wrap: true }),
    ui.text(updated, { size: 11, color: 'text-weaker' }),
  ])
}

function currentCard(view, task, actions) {
  const badges = [
    ui.badge({ text: TYPE_LABEL[task.type] || task.type, variant: 'neutral' }),
    ui.badge({ text: task.prio || 'P2', variant: PRIO_VARIANT[task.prio] || 'neutral', mono: true }),
  ]
  if (task.overdue) badges.push(ui.badge({ text: '逾期', variant: 'warning' }))
  else if (task.stale) badges.push(ui.badge({ text: '停滞', variant: 'warning' }))

  const meta = [`Owner ${task.owner || '未分配'}`, `更新于 ${task.updated || '未知'}`]
  if (task.checkItems && task.checkItems.total > 0) {
    meta.push(`验收 ${task.checkItems.done}/${task.checkItems.total}`)
  }

  return ui.col({
    key: `current:${task.type}:${task.id}`,
    w: 'full',
    pad: 10,
    gap: 5,
    fill: 'surface-1',
    hover: 'surface-hover',
    radius: 6,
    cursor: 'pointer',
    role: 'button',
    label: `${task.id} ${task.title || ''}`,
    onPress: view.Handler(() => actions.onOpenDetail({
      type: task.type,
      file: 'current',
      id: task.id,
      layout: task.layout,
      fileName: task.fileName || '',
      title: task.title || '',
    })),
  }, [
    ui.row({ w: 'full', gap: 5, align: 'center', wrap: true }, [
      ...badges,
      ui.text(task.id, { size: 12, weight: 'semibold', color: 'text-strong', mono: true }),
      ui.spacer(),
      ui.icon('chevron-right', { size: 12, color: 'icon-weaker' }),
    ]),
    ui.text(task.title || '（无标题）', { size: 13, weight: 'medium', color: 'text-base', wrap: true }),
    ui.text(meta.join(' · '), { size: 11, color: 'text-weak', wrap: true }),
  ])
}

function todoRow(view, row, actions) {
  const meta = []
  if (row.date) meta.push(row.date)
  if (row.checkItems && row.checkItems.total > 0) meta.push(`验收 ${row.checkItems.done}/${row.checkItems.total}`)
  return ui.col({
    key: `todo:${row.file || 'todo'}:${row.type || ''}:${row.id}`,
    w: 'full',
    pad: 9,
    gap: 4,
    fill: 'surface-1',
    hover: 'surface-hover',
    radius: 6,
    cursor: 'pointer',
    role: 'button',
    label: `${row.id} ${row.desc || ''}`,
    onPress: view.Handler(() => actions.onOpenDetail({
      type: row.type,
      file: row.file || 'todo',
      id: row.id,
      layout: row.layout,
      fileName: row.fileName || '',
      title: row.desc || '',
      desc: row.desc || '',
      date: row.date || '',
      prio: row.prio || '',
    })),
  }, [
    ui.row({ w: 'full', gap: 5, align: 'center' }, [
      ui.badge({ text: row.prio || 'P2', variant: PRIO_VARIANT[row.prio] || 'neutral', mono: true }),
      ui.text(row.id, { size: 12, weight: 'semibold', color: 'text-strong', mono: true }),
      ui.spacer(),
      meta.length ? ui.text(meta.join(' · '), { size: 11, color: 'text-weaker' }) : null,
      ui.icon('chevron-right', { size: 12, color: 'icon-weaker' }),
    ]),
    ui.text(row.desc || '（无描述）', { size: 12, color: 'text-base', wrap: true }),
  ])
}

function recentRow(view, item, actions) {
  return ui.col({
    key: `done:${item.type}:${item.id}`,
    w: 'full',
    pad: 9,
    gap: 4,
    fill: 'surface-1',
    hover: 'surface-hover',
    radius: 6,
    cursor: 'pointer',
    role: 'button',
    label: `${item.id} ${item.desc || ''}`,
    onPress: view.Handler(() => actions.onOpenDetail({
      type: item.type,
      file: 'done',
      id: item.id,
      layout: item.layout,
      fileName: item.fileName || '',
      title: item.desc || '',
      desc: item.desc || '',
      date: item.date || '',
      prio: item.prio || '',
    })),
  }, [
    ui.row({ w: 'full', gap: 5, align: 'center' }, [
      ui.icon('circle-check', { size: 13, color: 'status-success' }),
      ui.text(item.id, { size: 12, weight: 'semibold', color: 'text-strong', mono: true }),
      ui.text(TYPE_LABEL[item.type] || item.type, { size: 11, color: 'text-weaker' }),
      ui.spacer(),
      ui.text(item.date || '', { size: 11, color: 'text-weaker' }),
      ui.icon('chevron-right', { size: 12, color: 'icon-weaker' }),
    ]),
    ui.text(item.desc || '', { size: 12, color: 'text-base', wrap: true }),
  ])
}

function mainScroll(view, props, data, state, actions, error) {
  const current = data.current || []
  const recent = data.recent || []
  const groups = data.todoRows || []
  const todoType = TASK_TYPES.includes(state.todoType) ? state.todoType : 'dev'
  const activeGroup = groups.find((group) => group.type === todoType) || { type: todoType, rows: [] }
  const todoRows = (activeGroup.rows || []).map((row) => ({ ...row, type: activeGroup.type }))
  const totalTodo = groups.reduce((sum, group) => sum + ((group.rows || []).length), 0)

  const tabs = ui.tabs({
    value: todoType,
    variant: 'underline',
    size: 'small',
    items: TASK_TYPES.map((type) => {
      const group = groups.find((g) => g.type === type)
      return {
        id: type,
        label: TYPE_LABEL[type],
        badge: String(group ? (group.rows || []).length : 0),
      }
    }),
    onChange: view.Handler((event) => {
      if (event && event.value) actions.onTodoType(event.value)
    }),
  })

  // 主滚动容器：沿用 OpenCode 内置面板模式（h:'full' 根 + grow:1/minH:0/scrollY）
  return ui.col({
    key: 'awf-main-scroll',
    w: 'full',
    grow: 1,
    minH: 0,
    scrollY: true,
    px: 14,
    py: 12,
    gap: 14,
  }, [
    error ? errorBanner(error) : null,
    projectCard(data),

    ui.col({ w: 'full', gap: 6 }, [
      sectionHeader('checklist', '当前任务', current.length, 'accent'),
      current.length
        ? ui.col({
          // 对齐 DSH 看板效果：当前任务列表限高 320，区域内独立滚动并显示滚动条；不加右内边距，避免没有滚动条时 item 变窄
          key: 'awf-current-list',
          w: 'full',
          maxH: 320,
          scrollY: true,
          gap: 6,
        }, current.map((task) => currentCard(view, task, actions)))
        : emptyText('当前没有进行中的任务'),
    ]),

    ui.col({ w: 'full', gap: 6 }, [
      sectionHeader('bullet-list', '待办', totalTodo, 'status-warning'),
      ui.col({ w: 'full', gap: 4 }, [
        tabs,
        todoRows.length
          ? ui.col({
            // 对齐 DSH 看板效果：待办行区域限高 280，区域内独立滚动并显示滚动条；不加右内边距，避免没有滚动条时 item 变窄
            key: 'awf-todo-list',
            w: 'full',
            maxH: 280,
            scrollY: true,
            gap: 4,
          }, todoRows.map((row) => todoRow(view, row, actions)))
          : emptyText('该类型暂无未开始任务'),
      ]),
    ]),

    ui.col({ w: 'full', gap: 6 }, [
      sectionHeader('circle-check', '最近完成', recent.length, 'status-success'),
      ...(recent.length
        ? recent.map((item) => recentRow(view, item, actions))
        : [emptyText('还没有已完成任务')]),
    ]),
  ])
}

function uninitializedState(directory, loading, actions) {
  const name = String(directory || '').replace(/\/+$/, '').split('/').pop() || directory
  return ui.col({ w: 'full', grow: 1, center: true, px: 24, py: 32, gap: 10 }, [
    ui.icon('folder', { size: 28, color: 'text-weaker' }),
    ui.text(name, { size: 14, weight: 'semibold', color: 'text-strong' }),
    ui.text('当前项目尚未初始化工作流', { size: 13, weight: 'medium', color: 'text-base' }),
    ui.text(
      '未找到 agent-workflow/project.yaml。请在对话中让 agent 初始化工作流（awf init），完成后这里会自动显示账本。',
      { size: 12, color: 'text-weak', wrap: true, w: 'full' },
    ),
    ui.text(directory || '', { size: 11, color: 'text-weaker', mono: true, wrap: true, w: 'full' }),
    ui.button({
      text: '重新检查',
      icon: 'refresh',
      variant: 'outline',
      size: 'small',
      loading: loading,
      disabled: loading,
      onPress: actions.onRefresh,
    }),
  ])
}

function detailView(view, props, detail, actions) {
  const typeLabel = TYPE_LABEL[detail.type] || detail.type
  const title = detail.title || (detail.content ? blockTitle(detail.content) : '')
  const header = ui.row({ w: 'full', gap: 8, align: 'center', px: 14, py: 10 }, [
    ui.button({
      text: '返回',
      icon: 'outline-arrow-left',
      variant: 'ghost',
      size: 'small',
      onPress: view.Handler(actions.onCloseDetail),
    }),
    ui.spacer(),
    detail.sourcePath ? ui.button({
      text: '打开源文件',
      icon: 'outline-arrow-to-corner-top-right',
      variant: 'outline',
      size: 'small',
      onPress: view.Handler(actions.onOpenFile),
    }) : null,
  ])
  const titleBlock = ui.col({ w: 'full', px: 14, pb: 8, gap: 3 }, [
    ui.text(`任务详情 · ${typeLabel} / ${detail.file}`, { size: 11, color: 'text-weaker' }),
    ui.text(
      `${detail.id}${title ? ` ${title}` : ''}`,
      { size: 14, weight: 'semibold', color: 'text-strong', wrap: true },
    ),
    detail.sourcePath
      ? ui.text(detail.sourcePath, { size: 10, color: 'text-weaker', mono: true, wrap: true })
      : null,
  ])

  let body
  if (detail.loading) {
    body = loadingState('正在读取任务…')
  } else if (detail.error) {
    body = ui.col({ w: 'full', px: 14, py: 10, gap: 8 }, [
      errorBanner(detail.error),
    ])
  } else {
    body = ui.col({
      key: 'awf-detail-scroll',
      w: 'full',
      grow: 1,
      minH: 0,
      scrollY: true,
      px: 14,
      py: 10,
      gap: 8,
    }, [
      detail.missingBlock
        ? ui.text(
          detail.file === 'todo'
            ? '旧形态 todo.md 仅保留摘要行，未展示详细任务块。'
            : '归档仅保留摘要，未保留详细任务块。',
          { size: 11, color: 'text-weaker' },
        )
        : null,
      ui.markdown({ source: detail.content || '_（任务文件为空）_', selectable: true }),
    ])
  }

  return ui.col({ w: 'full', h: 'full', fill: 'bg-base' }, [
    header,
    ui.divider({}),
    titleBlock,
    body,
  ])
}

/**
 * 构建整个面板的 UI 树。
 * state: { directory, entry: { data, loading, loaded, error }, detail, todoType }
 * actions: { onRefresh, onTodoType, onOpenDetail, onCloseDetail, onOpenFile }
 */
function buildPanelTree(view, props, state, actions) {
  const directory = state.directory || ''
  const entry = state.entry || {}
  const detail = state.detail && state.detail.directory === directory ? state.detail : null

  const header = ui.row({
    w: 'full',
    gap: 8,
    align: 'center',
    px: 14,
    py: 10,
    fill: 'bg-base',
  }, [
    ui.icon('checklist', { size: 14, color: 'accent' }),
    ui.text('Agent Workflow', { size: 13, weight: 'semibold', color: 'text-strong', grow: 1 }),
    entry.loading && entry.data
      ? ui.text('刷新中…', { size: 11, color: 'text-weaker' })
      : null,
    ui.iconButton({
      icon: 'refresh',
      label: '刷新账本',
      variant: 'ghost',
      size: 'small',
      disabled: Boolean(entry.loading),
      onPress: view.Handler(actions.onRefresh),
    }),
  ])

  let body
  if (detail) {
    body = detailView(view, props, detail, actions)
  } else if (!directory) {
    body = ui.col({ w: 'full', grow: 1, center: true, px: 24, gap: 8 }, [
      ui.icon('folder', { size: 24, color: 'text-weaker' }),
      ui.text('当前会话没有工作区目录', { size: 12, color: 'text-weak' }),
    ])
  } else if (entry.error && !entry.data) {
    body = ui.col({ w: 'full', px: 14, py: 12, gap: 10 }, [
      errorBanner(entry.error),
      ui.button({
        text: '重试',
        icon: 'refresh',
        variant: 'outline',
        size: 'small',
        onPress: view.Handler(actions.onRefresh),
      }),
    ])
  } else if (!entry.data) {
    body = loadingState(entry.loading ? '正在读取账本…' : '准备读取账本…')
  } else if (!entry.data.initialized) {
    body = uninitializedState(directory, Boolean(entry.loading), { onRefresh: view.Handler(actions.onRefresh) })
  } else {
    // 单一主滚动容器：直接挂在面板根节点下，不额外包一层，避免嵌套滚动/高度约束失效
    body = mainScroll(view, props, entry.data, state, actions, entry.error || '')
  }

  const rootChildren = detail
    ? [body]
    : [header, ui.divider({}), body]

  return ui.col({ w: 'full', h: 'full', fill: 'bg-base' }, rootChildren)
}

module.exports = {
  TYPE_LABEL,
  PRIO_VARIANT,
  formatDateTime,
  buildPanelTree,
}

import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps'

async function start() {
  const app = new App({ name: 'codex-awf-dashboard', version: '0.1.6' })
  const root = document.querySelector('#app')
  let projects = []
  let dashboard = null
  let selectedPath = ''
  let todoType = 'dev'
  let busy = false
  let loading = false
  let notice = ''
  let detail = null

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char]))
  }

  function call(name, args = {}) {
    return app.callServerTool({ name, arguments: args })
  }

  function dataFrom(result) {
    const data = result?.structuredContent
    if (!data || data.ok === false) throw new Error(data?.code || 'Unable to load AWF data')
    return data
  }

  function empty(text) {
    return `<div class="empty">${escapeHtml(text)}</div>`
  }

  function projectLabel(project) {
    return project.name || project.aliases || project.id || project.path || '未命名项目'
  }

  function taskAttrs(task, file) {
    return `data-open-task="${escapeHtml(task.id)}" data-open-type="${escapeHtml(task.type)}" data-open-file="${file}"`
  }

  function render() {
    if (!dashboard) {
      root.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">选择工作流项目</div>
          <div class="empty-state-copy">当前会话没有传入项目绑定，请从已登记项目中选择。</div>
          <div class="project-picker">${renderProjectSelect()}</div>
        </div>`
      bindProjectSelect()
      return
    }

    const project = dashboard.project || {}
    const current = dashboard.current || []
    const groups = dashboard.todoRows || []
    const todoRows = groups.find((group) => group.type === todoType)?.rows || []
    const totalTodo = groups.reduce((sum, group) => sum + (group.rows || []).length, 0)
    const recent = dashboard.recent || []
    const fresh = dashboard.status?.fresh
    const freshness = fresh
      ? '<span class="status-pill good"><span class="status-dot"></span>账本新鲜</span>'
      : '<span class="status-pill warn"><span class="status-dot"></span>账本需刷新</span>'

    root.innerHTML = `
      <div class="dashboard-shell">
        <header class="topbar">
          <div class="brand-block">
            <div class="eyebrow">AGENT WORKFLOW</div>
            <div class="brand-title">AWF Dashboard</div>
          </div>
          <div class="toolbar">
            ${renderProjectSelect(project.path)}
            <button class="icon-button" id="refresh" title="刷新账本" aria-label="刷新账本">↻</button>
          </div>
        </header>

        <section class="project-card">
          <div class="project-main">
            <div class="eyebrow">当前项目</div>
            <h1>${escapeHtml(projectLabel(project))}</h1>
            <div class="project-path">${escapeHtml(project.path || '')}</div>
          </div>
          <div class="project-status">${freshness}</div>
          <div class="project-purpose">${project.purpose ? `⌁ ${escapeHtml(project.purpose)}` : `项目 ID：${escapeHtml(project.id || '未登记')}`}</div>
          <div class="project-updated">${dashboard.status?.updated ? `status.md 更新于 ${escapeHtml(formatDate(dashboard.status.updated))}` : '未找到 status.md 更新时间'}</div>
        </section>

        ${notice ? `<div class="notice error">${escapeHtml(notice)}</div>` : ''}
        ${loading ? '<div class="loading-line">正在刷新账本…</div>' : ''}

        <section class="section section-current">
          ${sectionHead('当前任务', current.length)}
          <div class="rows">${current.length ? current.map((task) => renderCurrent(task)).join('') : empty('当前没有进行中的任务')}</div>
        </section>

        <div class="lower-grid">
          <section class="section">
            ${sectionHead('待办', totalTodo)}
            <div class="rows todo-panel">
              <div class="segmented" role="tablist" aria-label="待办类型">
                ${renderTodoTab('dev', '开发')}${renderTodoTab('debug', '调试')}${renderTodoTab('docs', '文档')}
              </div>
              <div class="todo-caption"><span>未开始任务 · ${escapeHtml(todoLabel(todoType))}</span><span>${todoRows.length}</span></div>
              <div class="todo-rows">${todoRows.length ? todoRows.map(renderTodo).join('') : empty('该类型暂无未开始任务')}</div>
            </div>
          </section>

          <section class="section">
            ${sectionHead('最近完成', recent.length)}
            <div class="rows">${recent.length ? recent.map(renderRecent).join('') : empty('还没有已完成任务')}</div>
          </section>
        </div>
      </div>
      ${renderDetail()}`

    bindProjectSelect()
    root.querySelector('#refresh')?.addEventListener('click', () => loadDashboard(project.path))
    root.querySelectorAll('[data-todo-type]').forEach((button) => button.addEventListener('click', () => {
      todoType = button.dataset.todoType
      render()
    }))
    root.querySelectorAll('[data-start]').forEach((button) => button.addEventListener('click', (event) => {
      event.stopPropagation()
      startTask(button.dataset.type, button.dataset.start, project.path)
    }))
    root.querySelectorAll('[data-open-task]').forEach((row) => {
      const open = () => openTask(row.dataset.openType, row.dataset.openFile, row.dataset.openTask, project.path)
      row.addEventListener('click', (event) => {
        if (!event.target.closest('[data-start]')) open()
      })
      row.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          open()
        }
      })
    })
    root.querySelector('.modal-backdrop[data-close-detail]')?.addEventListener('click', (event) => {
      if (event.target !== event.currentTarget && !event.target.closest('button[data-close-detail]')) return
      detail = null
      render()
    })
  }

  function renderProjectSelect(selected = selectedPath) {
    const options = projects.filter((item) => item.exists && item.initialized).map((item) => `
      <option value="${escapeHtml(item.path)}" ${item.path === selected ? 'selected' : ''}>${escapeHtml(item.aliases || item.id || item.path)}</option>`).join('')
    return `<select id="project-select" aria-label="选择工作流项目"><option value="" disabled ${selected ? '' : 'selected'}>选择项目…</option>${options}</select>`
  }

  function bindProjectSelect() {
    root.querySelector('#project-select')?.addEventListener('change', (event) => loadDashboard(event.target.value))
  }

  function sectionHead(label, count) {
    return `<div class="section-head"><h2>${escapeHtml(label)}</h2><span class="section-count">${count}</span></div>`
  }

  function formatDate(value) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
  }

  function todoLabel(type) {
    return ({ dev: '开发', debug: '调试', docs: '文档' })[type] || type
  }

  function renderTodoTab(type, label) {
    return `<button class="segment ${todoType === type ? 'active' : ''}" data-todo-type="${type}" role="tab" aria-selected="${todoType === type}">${label}</button>`
  }

  function renderCurrent(task) {
    const aging = task.overdue ? '<span class="tag warn">逾期</span>' : task.stale ? '<span class="tag warn">停滞</span>' : ''
    return `<div class="row task-row" ${taskAttrs(task, 'current')} role="button" tabindex="0">
      <span class="type-mark type-${escapeHtml(task.type)}">${escapeHtml(task.type)}</span>
      <div class="row-main"><div class="row-title"><strong>${escapeHtml(task.id)}</strong> ${escapeHtml(task.title || '')}</div><div class="row-meta">${escapeHtml(task.prio || 'P2')} · Owner ${escapeHtml(task.owner || '未分配')} · 更新于 ${escapeHtml(task.updated || '未知')}</div></div>
      <div class="row-end">${aging}<span class="chevron">›</span></div>
    </div>`
  }

  function renderTodo(task) {
    return `<div class="row task-row" ${taskAttrs(task, 'todo')} role="button" tabindex="0">
      <span class="type-mark type-${escapeHtml(task.type)}">${escapeHtml(task.prio || 'P2')}</span>
      <div class="row-main"><div class="row-title"><strong>${escapeHtml(task.id)}</strong></div><div class="row-meta">${escapeHtml(task.desc || '')}</div></div>
      <div class="row-end"><button class="start-button" data-start="${escapeHtml(task.id)}" data-type="${escapeHtml(task.type)}" ${busy ? 'disabled' : ''}>开始</button><span class="chevron">›</span></div>
    </div>`
  }

  function renderRecent(task) {
    return `<div class="row task-row" ${taskAttrs(task, 'done')} role="button" tabindex="0">
      <span class="done-mark">✓</span>
      <div class="row-main"><div class="row-title"><strong>${escapeHtml(task.id)}</strong> ${escapeHtml(task.desc || '')}</div><div class="row-meta">${escapeHtml(task.date || '')} · ${escapeHtml(task.type || '')}</div></div>
      <span class="chevron">›</span>
    </div>`
  }

  function renderDetail() {
    if (!detail) return ''
    if (detail.busy) return '<div class="modal-backdrop"><section class="modal"><div class="loading">正在读取任务…</div></section></div>'
    return `<div class="modal-backdrop" data-close-detail>
      <section class="modal" role="dialog" aria-modal="true" aria-label="任务详情">
        <div class="modal-head"><div><div class="eyebrow">任务详情</div><h2>${escapeHtml(detail.task?.id || detail.id || '')}</h2><div class="modal-path">${escapeHtml(detail.task?.absPath || '')}</div></div><button class="icon-button" data-close-detail title="关闭" aria-label="关闭">×</button></div>
        <pre>${escapeHtml(detail.task?.content || '任务源文件为空')}</pre>
      </section>
    </div>`
  }

  async function loadProjects() {
    const result = await call('awf_list_projects')
    projects = result?.structuredContent?.projects || []
  }

  async function loadDashboard(path) {
    if (!path) return
    selectedPath = path
    loading = true
    notice = ''
    render()
    try {
      dashboard = dataFrom(await call('awf_get_dashboard', { path }))
      selectedPath = dashboard.project.path
      render()
    } catch (error) {
      dashboard = null
      notice = error.message || String(error)
      render()
    } finally {
      loading = false
    }
  }

  async function loadDefaultDashboard() {
    loading = true
    notice = ''
    render()
    try {
      dashboard = dataFrom(await call('awf_dashboard', {}))
      selectedPath = dashboard.project.path
    } catch (error) {
      dashboard = null
      notice = error.message || String(error)
    } finally {
      loading = false
      render()
    }
  }

  async function openTask(type, file, id, path) {
    detail = { busy: true, id }
    render()
    try {
      detail = dataFrom(await call('awf_get_task', { path, type, file, id }))
      render()
    } catch (error) {
      detail = { id, task: { id, content: `读取任务失败：${error.message || error}` } }
      render()
    }
  }

  async function startTask(type, id, path) {
    if (!window.confirm(`开始任务 ${id}？`)) return
    busy = true
    notice = ''
    render()
    try {
      dashboard = dataFrom(await call('awf_start_task', { path, type, id }))
      selectedPath = dashboard.project.path
      render()
    } catch (error) {
      notice = error.message || String(error)
      render()
    } finally {
      busy = false
    }
  }

  // Register before connect so the initial awf_dashboard result binds this UI
  // to the project selected by the Codex conversation.
  app.ontoolresult = (result) => {
    const data = result?.structuredContent
    if (data?.project?.path && Array.isArray(data.current)) {
      dashboard = data
      selectedPath = data.project.path
      render()
    }
  }

  app.onerror = (error) => {
    root.innerHTML = `<div class="notice error">${escapeHtml(error?.message || error)}</div>`
  }

  function applyHostContext(context) {
    if (context?.theme) applyDocumentTheme(context.theme)
    if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables)
  }

  app.addEventListener('hostcontextchanged', applyHostContext)

  await app.connect()
  applyHostContext(app.getHostContext())
  await loadProjects()
  if (!dashboard) {
    await loadDefaultDashboard()
  }
  render()
}

start().catch((error) => {
  const root = document.querySelector('#app')
  if (root) root.innerHTML = `<div class="notice error">${String(error?.message || error)}</div>`
})

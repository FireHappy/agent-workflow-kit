import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps'

async function start() {
  const app = new App({ name: 'codex-awf-dashboard', version: '0.1.1' })
  const root = document.querySelector('#app')
  let projects = []
  let dashboard = null
  let busy = false
  let notice = ''

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
}

function call(name, args = {}) {
  return app.callServerTool({ name, arguments: args })
}

function empty(text) { return `<div class="empty">${escapeHtml(text)}</div>` }

function render() {
  if (!dashboard) {
    root.innerHTML = '<div class="loading">Loading AWF Dashboard...</div>'
    return
  }
  const project = dashboard.project || {}
  const current = dashboard.current || []
  const todoRows = (dashboard.todoRows || []).flatMap((group) => (group.rows || []).map((row) => ({ ...row, type: group.type })))
  const recent = dashboard.recent || []
  const freshness = dashboard.status?.fresh ? '<span class="badge good">up to date</span>' : '<span class="badge warn">status needs refresh</span>'
  root.innerHTML = `
    <div class="topbar">
      <div><h1>AWF Dashboard</h1><div class="subline">${escapeHtml(project.name || project.path || 'No project')}<br>${escapeHtml(project.path || '')}</div></div>
      <div class="toolbar">
        <select id="project-select" aria-label="Project">${projects.map((item) => `<option value="${escapeHtml(item.path)}" ${item.path === project.path ? 'selected' : ''}>${escapeHtml(item.aliases || item.id || item.path)}</option>`).join('')}</select>
        <button class="button" id="refresh" title="Refresh dashboard">↻ Refresh</button>
      </div>
    </div>
    <div class="notice">${freshness} <span class="subline">${dashboard.status?.updated ? `Last status update ${escapeHtml(dashboard.status.updated)}` : 'No status timestamp'}</span></div>
    <div id="notice">${notice ? `<div class="notice error">${escapeHtml(notice)}</div>` : ''}</div>
    <div class="grid">
      <section class="section full"><div class="section-head"><h2>Current tasks</h2><span class="section-count">${current.length}</span></div><div class="rows">${current.length ? current.map(renderCurrent).join('') : empty('No active tasks.')}</div></section>
      <section class="section"><div class="section-head"><h2>Todo</h2><span class="section-count">${todoRows.length}</span></div><div class="rows">${todoRows.length ? todoRows.map(renderTodo).join('') : empty('No pending tasks.')}</div></section>
      <section class="section"><div class="section-head"><h2>Recently completed</h2><span class="section-count">${recent.length}</span></div><div class="rows">${recent.length ? recent.map(renderRecent).join('') : empty('No completed tasks yet.')}</div></section>
    </div>`
  document.querySelector('#project-select')?.addEventListener('change', (event) => loadDashboard(event.target.value))
  document.querySelector('#refresh')?.addEventListener('click', () => loadDashboard(project.path))
  root.querySelectorAll('[data-start]').forEach((button) => button.addEventListener('click', () => startTask(button.dataset.type, button.dataset.start, project.path)))
}

function renderCurrent(task) {
  const aging = task.overdue ? '<span class="badge warn">overdue</span>' : task.stale ? '<span class="badge warn">stale</span>' : ''
  return `<div class="row"><span class="badge">${escapeHtml(task.type)} · ${escapeHtml(task.prio || 'P2')}</span><div class="row-main"><div class="row-title">${escapeHtml(task.id)} ${escapeHtml(task.title || '')}</div><div class="row-meta">Owner: ${escapeHtml(task.owner || 'unassigned')} · Updated: ${escapeHtml(task.updated || 'unknown')}</div></div>${aging}</div>`
}

function renderTodo(task) {
  return `<div class="row"><span class="badge">${escapeHtml(task.type)} · ${escapeHtml(task.prio || 'P2')}</span><div class="row-main"><div class="row-title">${escapeHtml(task.id)}</div><div class="row-meta">${escapeHtml(task.desc || '')}</div></div><button class="button primary" data-start="${escapeHtml(task.id)}" data-type="${escapeHtml(task.type)}" ${busy ? 'disabled' : ''}>Start</button></div>`
}

function renderRecent(task) {
  return `<div class="row"><span class="badge good">✓</span><div class="row-main"><div class="row-title">${escapeHtml(task.id)} ${escapeHtml(task.desc || '')}</div><div class="row-meta">${escapeHtml(task.type)} · ${escapeHtml(task.date || '')}</div></div></div>`
}

  async function loadProjects() {
    const result = await call('awf_list_projects')
    projects = result?.structuredContent?.projects || []
  }

  async function loadDashboard(path) {
    busy = true
    notice = ''
    render()
    try {
      const result = await call('awf_get_dashboard', { path })
      dashboard = result?.structuredContent?.ok === false ? null : result?.structuredContent
      if (!dashboard) throw new Error(result?.structuredContent?.code || 'Unable to load dashboard')
      render()
    } catch (error) {
      root.innerHTML = `<div class="notice error">${escapeHtml(error.message || error)}</div>`
    } finally {
      busy = false
    }
  }

  async function startTask(type, id, path) {
    if (!window.confirm(`Start ${id}?`)) return
    busy = true
    notice = ''
    render()
    try {
      const result = await call('awf_start_task', { path, type, id })
      dashboard = result?.structuredContent?.ok === false ? null : result?.structuredContent
      if (!dashboard) throw new Error(result?.structuredContent?.code || 'Unable to start task')
      render()
    } catch (error) {
      notice = error.message || String(error)
      render()
    } finally {
      busy = false
    }
  }

  app.ontoolresult = (result) => {
    const data = result?.structuredContent
    if (data?.project) {
      dashboard = data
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
  if (!dashboard) await loadDashboard(projects[0]?.path)
}

start().catch((error) => {
  const root = document.querySelector('#app')
  if (root) root.innerHTML = `<div class="notice error">${String(error?.message || error)}</div>`
})

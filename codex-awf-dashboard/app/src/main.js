import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps'

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]))
}

function markdownInline(source) {
  const code = []
  const protectedText = String(source).replace(/`([^`]+)`/g, (_, value) => {
    const token = `AWFCODETOKEN${code.length}X`
    code.push(`<code>${escapeHtml(value)}</code>`)
    return token
  })
  let html = escapeHtml(protectedText)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
  code.forEach((value, index) => { html = html.replace(`AWFCODETOKEN${index}X`, value) })
  return html
}

function markdownToHtml(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const html = []
  let codeLines = null
  let listType = null
  const closeList = () => {
    if (listType) html.push(`</${listType}>`)
    listType = null
  }
  const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
  const isTableRule = (line) => cells(line).every((cell) => /^:?-{3,}:?$/.test(cell))

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (codeLines) {
      if (/^\s*```/.test(line)) {
        html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
        codeLines = null
      } else codeLines.push(line)
      continue
    }
    if (/^\s*```/.test(line)) {
      closeList()
      codeLines = []
      continue
    }
    if (/^\s*\|/.test(line)) {
      closeList()
      const tableLines = []
      while (index < lines.length && /^\s*\|/.test(lines[index])) tableLines.push(lines[index++])
      index--
      const header = cells(tableLines[0])
      const body = tableLines.slice(1).filter((row) => !isTableRule(row)).map(cells)
      html.push(`<div class="md-table-wrap"><table><thead><tr>${header.map((cell) => `<th>${markdownInline(cell)}</th>`).join('')}</tr></thead><tbody>${body.map((row) => `<tr>${Array.from({ length: Math.max(header.length, row.length) }, (_, i) => `<td>${markdownInline(row[i] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`)
      continue
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      closeList()
      const level = heading[1].length
      html.push(`<h${level}>${markdownInline(heading[2])}</h${level}>`)
      continue
    }
    if (/^\s*(---+|___+|\*\*\*+)\s*$/.test(line)) {
      closeList()
      html.push('<hr>')
      continue
    }
    if (/^\s*>/.test(line)) {
      closeList()
      const quote = []
      while (index < lines.length && /^\s*>/.test(lines[index])) quote.push(markdownInline(lines[index++].replace(/^\s*>\s?/, '')))
      index--
      html.push(`<blockquote>${quote.join('<br>')}</blockquote>`)
      continue
    }
    const unordered = /^\s*[-*+]\s+(.+)$/.exec(line)
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line)
    if (unordered || ordered) {
      const nextType = unordered ? 'ul' : 'ol'
      if (listType !== nextType) {
        closeList()
        listType = nextType
        html.push(`<${listType}>`)
      }
      let item = (unordered || ordered)[1]
      item = item.replace(/^\[ \]\s*/, '☐ ').replace(/^\[[xX]\]\s*/, '☑ ')
      html.push(`<li>${markdownInline(item)}</li>`)
      continue
    }
    closeList()
    if (!line.trim()) continue
    html.push(`<p>${markdownInline(line)}</p>`)
  }
  closeList()
  if (codeLines) html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
  return `<div class="md-content">${html.join('')}</div>`
}

function taskErrorMessage(error) {
  const code = error?.message || String(error)
  if (code === 'ledger-changed') return '账本在编辑期间已更新。请先复制未保存的修改，再重新打开任务并应用到最新内容。'
  if (code === 'bad-content') return '任务内容格式无效，或任务 ID 被修改。请检查后再保存。'
  if (code === 'not-found') return '任务源文件已不存在，请刷新看板后重试。'
  return code
}

async function start() {
  const app = new App({ name: 'codex-awf-dashboard', version: '0.1.7' })
  const root = document.querySelector('#app')
  let projects = []
  let dashboard = null
  let selectedPath = ''
  let todoType = 'dev'
  let busy = false
  let loading = false
  let notice = ''
  let detail = null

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
    root.querySelectorAll('[data-detail-mode]').forEach((button) => button.addEventListener('click', () => {
      const mode = button.dataset.detailMode
      if (!detail?.task) return
      detail = {
        ...detail,
        mode,
        draft: mode === 'edit' ? (detail.draft ?? detail.task.content ?? '') : detail.draft,
      }
      render()
    }))
    root.querySelector('#task-editor')?.addEventListener('input', (event) => {
      if (!detail) return
      detail = { ...detail, draft: event.target.value }
      const save = root.querySelector('#save-task')
      if (save) save.disabled = detail.saving || detail.draft === (detail.task?.content || '')
    })
    root.querySelector('#cancel-task-edit')?.addEventListener('click', () => {
      if (!detail) return
      detail = { ...detail, mode: 'preview', draft: null, error: '' }
      render()
    })
    root.querySelector('#save-task')?.addEventListener('click', saveTask)
    root.querySelector('.modal-backdrop[data-close-detail]')?.addEventListener('click', (event) => {
      if (event.target !== event.currentTarget && !event.target.closest('button[data-close-detail]')) return
      closeDetail()
    })
  }

  function closeDetail() {
    if (detail?.draft != null && detail.draft !== (detail.task?.content || '') && !window.confirm('放弃尚未保存的任务修改？')) return
    detail = null
    render()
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
    const task = detail.task || {}
    const content = task.content || ''
    const editing = detail.mode === 'edit'
    const canEdit = Boolean(task.type && task.file && task.absPath && typeof task.sourceContent === 'string')
    const draft = detail.draft ?? content
    const dirty = draft !== content
    return `<div class="modal-backdrop" data-close-detail>
      <section class="modal" role="dialog" aria-modal="true" aria-label="任务详情">
        <header class="modal-head">
          <div class="modal-title"><div class="eyebrow">任务详情 · ${escapeHtml(task.type || '')} / ${escapeHtml(task.file || '')}</div><h2>${escapeHtml(task.id || detail.id || '')} ${escapeHtml(task.title || '')}</h2></div>
          <div class="modal-head-actions">
            <div class="detail-mode" role="tablist" aria-label="任务内容模式">
              <button class="detail-mode-button ${editing ? '' : 'active'}" data-detail-mode="preview" role="tab" aria-selected="${!editing}">预览</button>
              ${canEdit ? `<button class="detail-mode-button ${editing ? 'active' : ''}" data-detail-mode="edit" role="tab" aria-selected="${editing}">编辑</button>` : ''}
            </div>
            <button class="icon-button" data-close-detail title="关闭" aria-label="关闭">×</button>
          </div>
        </header>
        <div class="modal-path">${escapeHtml(task.absPath || '')}</div>
        ${detail.error ? `<div class="notice error modal-notice">${escapeHtml(detail.error)}</div>` : ''}
        ${editing
          ? `<textarea id="task-editor" class="task-editor" spellcheck="false" aria-label="编辑任务 Markdown">${escapeHtml(draft)}</textarea>
            <footer class="modal-footer"><span class="save-state">${dirty ? '有未保存的修改' : '内容未修改'}</span><div><button class="secondary-button" id="cancel-task-edit">取消</button><button class="primary-button" id="save-task" ${detail.saving || !dirty ? 'disabled' : ''}>${detail.saving ? '保存中…' : '保存'}</button></div></footer>`
          : `<div class="markdown-preview">${content ? markdownToHtml(content) : empty('任务源文件为空')}</div>`}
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
      detail = { ...dataFrom(await call('awf_get_task', { path, type, file, id })), mode: 'preview', draft: null, error: '' }
      render()
    } catch (error) {
      detail = { id, task: { id, content: `读取任务失败：${taskErrorMessage(error)}` } }
      render()
    }
  }

  async function saveTask() {
    if (!detail?.task || detail.saving || detail.draft === detail.task.content) return
    const task = detail.task
    detail = { ...detail, saving: true, error: '' }
    render()
    try {
      const result = dataFrom(await call('awf_save_task', {
        path: detail.project,
        type: task.type,
        file: task.file,
        id: task.id,
        content: detail.draft,
        originalContent: task.sourceContent,
      }))
      detail = { ...result, mode: 'preview', draft: null, saving: false, error: '' }
      render()
      await loadDashboard(detail.project)
    } catch (error) {
      detail = { ...detail, saving: false, error: taskErrorMessage(error) }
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

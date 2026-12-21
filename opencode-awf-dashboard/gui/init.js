// opencode-awf-dashboard — OpenCode Desktop GUI 插件（window half）
//
// 只读工作流看板：读取当前会话工作区的 agent-workflow 账本，
// 展示当前任务 / 待办 / 最近完成 / status.md 新鲜度，并可查看任务原文。
// 写操作（认领、归档、编辑）仍由对话中的 agent 按工作流技能执行。
//
// 入口约定：OpenCode Desktop GUI 插件（contract 1.22）的 init.js 使用 CommonJS。

'use strict'

const plugin = require('@opencode/plugin')
const { TASK_TYPES } = require('./ledger.js')
const { ledgerOf, readTaskDetail } = require('./workspace.js')
const { buildPanelTree } = require('./view.js')

const PANEL_ID = 'dashboard'
const REFRESH_DEBOUNCE_SECONDS = 0.2
const MAX_CACHED_DIRECTORIES = 16

function detailKey(detail) {
  if (!detail) return ''
  return `${detail.directory}|${detail.type}|${detail.file}|${detail.id}`
}

function detailRef(detail) {
  if (!detail) return null
  return {
    type: detail.type,
    file: detail.file,
    id: detail.id,
    layout: detail.layout,
    fileName: detail.fileName || '',
    title: detail.title || '',
    desc: detail.desc || '',
    date: detail.date || '',
    prio: detail.prio || '',
  }
}

module.exports = plugin.defineWindow((ctx) => {
  const Workspace = ctx.GetService('Workspace')
  const Layout = ctx.GetService('Layout')
  const changed = ctx.CreateSignal()

  const cache = new Map() // directory -> { data, error, loading, loaded, generation, dirty }
  const pendingDirs = new Set()
  let refreshTimer = null
  let refreshTimerIsTask = false
  let todoType = 'dev'
  let currentDir = ''
  let detail = null
  let detailSeq = 0

  function entryFor(directory) {
    let entry = cache.get(directory)
    if (!entry) {
      if (cache.size >= MAX_CACHED_DIRECTORIES) {
        for (const key of cache.keys()) {
          if (key !== currentDir) {
            cache.delete(key)
            break
          }
        }
      }
      entry = { data: null, error: '', loading: false, loaded: false, generation: 0, dirty: false }
      cache.set(directory, entry)
    }
    return entry
  }

  function runAsync(fn) {
    if (typeof task !== 'undefined' && task && typeof task.spawn === 'function') {
      return task.spawn(fn)
    }
    return Promise.resolve().then(fn)
  }

  function switchDirectory(directory) {
    if (directory === currentDir) return
    currentDir = directory
    detail = null
    detailSeq += 1
  }

  function startLoad(directory, entry, notify) {
    if (!directory || entry.loading) return
    entry.loading = true
    entry.dirty = false
    if (notify) changed.Fire()
    runAsync(async () => {
      try {
        const data = await ledgerOf(Workspace, directory, undefined)
        entry.data = data
        entry.error = ''
      } catch (error) {
        entry.error = String((error && error.message) || error)
      }

      // 详情视图打开期间若账本重载成功，同步刷新详情原文
      if (!entry.error && detail && detail.directory === directory && !detail.loading) {
        const key = detailKey(detail)
        const ref = detailRef(detail)
        try {
          const result = await readTaskDetail(Workspace, directory, ref)
          if (detail && detailKey(detail) === key) {
            if (result && result.ok) {
              detail = {
                ...detail,
                loading: false,
                content: result.content || '',
                sourcePath: result.sourcePath || '',
                missingBlock: Boolean(result.missingBlock),
                error: '',
              }
            } else {
              detail = {
                ...detail,
                loading: false,
                error: (result && result.error) || '读取任务失败',
              }
            }
            detailSeq += 1
          }
        } catch (error) {
          if (detail && detailKey(detail) === key) {
            detail = {
              ...detail,
              loading: false,
              error: String((error && error.message) || error),
            }
            detailSeq += 1
          }
        }
      }

      const again = entry.dirty
      entry.dirty = false
      entry.loading = false
      entry.loaded = true
      entry.generation = (entry.generation || 0) + 1
      changed.Fire()
      if (again) startLoad(directory, entry, false)
    })
  }

  function ensureLoaded(directory) {
    if (!directory) return
    const entry = entryFor(directory)
    if (!entry.loaded && !entry.loading) startLoad(directory, entry, false)
  }

  function reload(directory, notify) {
    if (!directory) return
    const entry = entryFor(directory)
    if (entry.loading) {
      entry.dirty = true
      return
    }
    startLoad(directory, entry, Boolean(notify))
  }

  function cancelRefreshTimer() {
    if (!refreshTimer) return
    if (refreshTimerIsTask && typeof task !== 'undefined' && task && typeof task.cancel === 'function') {
      task.cancel(refreshTimer)
    } else if (typeof clearTimeout === 'function') {
      clearTimeout(refreshTimer)
    }
    refreshTimer = null
    refreshTimerIsTask = false
  }

  function scheduleReload(dirs) {
    for (const dir of dirs) {
      if (dir) pendingDirs.add(dir)
    }
    if (pendingDirs.size === 0) return
    cancelRefreshTimer()
    const fire = () => {
      refreshTimer = null
      refreshTimerIsTask = false
      const list = Array.from(pendingDirs)
      pendingDirs.clear()
      for (const dir of list) {
        if (cache.has(dir)) reload(dir, false)
      }
    }
    if (typeof task !== 'undefined' && task && typeof task.delay === 'function') {
      refreshTimer = task.delay(REFRESH_DEBOUNCE_SECONDS, fire)
      refreshTimerIsTask = true
    } else {
      refreshTimer = setTimeout(fire, REFRESH_DEBOUNCE_SECONDS * 1000)
      refreshTimerIsTask = false
    }
  }

  function openDetail(directory, ref) {
    if (!directory || !ref || !ref.type || !ref.file || !ref.id) return
    const key = detailKey({ directory, type: ref.type, file: ref.file, id: ref.id })
    detail = {
      directory,
      type: ref.type,
      file: ref.file,
      id: ref.id,
      layout: ref.layout,
      fileName: ref.fileName || '',
      title: ref.title || ref.desc || '',
      desc: ref.desc || '',
      date: ref.date || '',
      prio: ref.prio || '',
      loading: true,
      error: '',
      content: '',
      sourcePath: '',
      missingBlock: false,
    }
    detailSeq += 1
    changed.Fire()
    runAsync(async () => {
      let next
      try {
        const result = await readTaskDetail(Workspace, directory, ref)
        if (!detail || detailKey(detail) !== key) return
        if (!result || !result.ok) {
          next = { loading: false, error: (result && result.error) || '读取任务失败' }
        } else {
          next = {
            loading: false,
            error: '',
            content: result.content || '',
            sourcePath: result.sourcePath || '',
            missingBlock: Boolean(result.missingBlock),
          }
        }
      } catch (error) {
        if (!detail || detailKey(detail) !== key) return
        next = { loading: false, error: String((error && error.message) || error) }
      }
      detail = { ...detail, ...next }
      detailSeq += 1
      changed.Fire()
    })
  }

  function closeDetail() {
    if (!detail) return
    detail = null
    detailSeq += 1
    changed.Fire()
  }

  // 工作区文件变化 → 防抖刷新账本（只在 agent-workflow 相关路径变化时触发）
  if (Workspace && Workspace.FileChanged && typeof Workspace.FileChanged.Connect === 'function') {
    Workspace.FileChanged.Connect((path) => {
      const normalized = String(path || '').replace(/\\/g, '/')
      if (!normalized.includes('agent-workflow')) return
      const dirs = new Set()
      if (currentDir) dirs.add(currentDir)
      for (const dir of cache.keys()) {
        const prefix = String(dir).replace(/\\/g, '/').replace(/\/+$/, '')
        if (prefix && (normalized.startsWith(`${prefix}/`) || normalized === prefix)) dirs.add(dir)
      }
      if (dirs.size === 0 && currentDir) dirs.add(currentDir)
      scheduleReload(Array.from(dirs))
    })
  }

  ctx.AddCommand({
    id: 'open',
    title: '打开 Agent Workflow 看板',
    description: '查看当前项目的工作流账本（当前任务 / 待办 / 最近完成）',
    keywords: 'awf workflow dashboard ledger 工作流 看板 账本',
    group: 'Agent Workflow',
    order: 80,
    slash: { name: 'awf' },
    requiresSession: true,
    run: () => {
      Layout.OpenPanel(PANEL_ID)
    },
  })

  ctx.AddPanel({
    id: PANEL_ID,
    title: 'Agent Workflow',
    description: '查看当前项目的工作流账本（当前任务 / 待办 / 最近完成）',
    icon: 'checklist',
    order: 80,
    width: 380,
    mobile: { title: '工作流', order: 80, kind: 'tab', icon: 'checklist' },
    onFocus: (props) => {
      const directory = props && props.directory ? props.directory : ''
      if (!directory) return
      switchDirectory(directory)
      const entry = entryFor(directory)
      if (!entry.loading) reload(directory, false)
    },
    render: (view, props) => {
      const directory = (props && props.directory) || ''
      switchDirectory(directory)
      ensureLoaded(directory)
      const entry = entryFor(directory)
      const activeDetail = detail && detail.directory === directory ? detail : null
      const version = [
        changed.Version(),
        view.dark ? 'd' : 'l',
        view.reducedMotion ? 'r' : '',
        directory,
        props.width || 0,
        todoType,
        entry.generation || 0,
        entry.loading ? 1 : 0,
        entry.loaded ? 1 : 0,
        entry.error || '',
        activeDetail ? detailSeq : 'no-detail',
      ].join('|')

      return view.Memo(`awf:${directory}`, version, () => {
        const actions = {
          onRefresh: () => reload(directory, true),
          onTodoType: (next) => {
            if (!TASK_TYPES.includes(next)) return
            todoType = next
            changed.Fire()
          },
          onOpenDetail: (ref) => openDetail(directory, ref),
          onCloseDetail: () => closeDetail(),
          onOpenFile: () => {
            if (!detail || !detail.sourcePath) return
            try {
              if (Workspace && typeof Workspace.OpenFile === 'function') {
                Workspace.OpenFile(props.sessionId, detail.sourcePath)
              }
            } catch {
              /* 打开失败不影响看板 */
            }
          },
        }
        return buildPanelTree(view, props, {
          directory,
          entry,
          detail: activeDetail,
          todoType,
        }, actions)
      })
    },
  })
})

// opencode-awf-dashboard — Workspace 适配层
//
// OpenCode Desktop 的 GUI 插件运行在沙箱 VM 里，不能直接使用 node:fs，
// 只能通过宿主注入的 Workspace 服务读取工作区文件：
//   Workspace.StatAsync(path)     -> { exists, isDir, size, modified }
//   Workspace.ListDirAsync(path)  -> [{ name, path, isDir, size, modified }]
//   Workspace.ReadFileAsync(path) -> { text?, error? }
//
// 本模块把这组异步 API 适配成 ledger.js 需要的"账本快照"，
// 并用注入的 workspace 对象做单元测试（不依赖真实宿主）。
//
// 错误语义：
//   - project.yaml 不存在 → 未初始化项目（initialized:false，引导卡）；
//   - 权限/服务/路径等读取失败 → 抛错，由面板显示错误横幅 + 重试，不伪装成未初始化。
//
// 性能：按「绝对路径 + mtime:size」缓存文件文本（LRU 上限 2048 项），
// 未变化的 done/todo 文件刷新时只 stat/list，不重复 ReadFileAsync。

'use strict'

const {
  TASK_TYPES,
  TASK_ID_RE,
  buildLedgerFromSnapshot,
  findBlock,
  rowSummaryMarkdown,
} = require('./ledger.js')

const FILE_CACHE_LIMIT = 2048
const fileCache = new Map() // path -> { sig, content }（按访问顺序做 LRU 淘汰）

/** 拼接绝对路径，统一使用 '/' 分隔（桌面宿主按工作区路径解析）。 */
function joinPath(root, ...parts) {
  let out = String(root == null ? '' : root).replace(/\/+$/, '')
  for (const part of parts) {
    const p = String(part == null ? '' : part).replace(/^\/+|\/+$/g, '')
    if (!p) continue
    out = out ? `${out}/${p}` : p
  }
  return out || '/'
}

function entryMtime(entry) {
  return entry && typeof entry.modified === 'number' && entry.modified > 0 ? entry.modified : 0
}

function entrySignature(entry) {
  // 远端/受限宿主可能拿不到 size/modified（为 0）：此时不走缓存，宁可多读一次也不留旧数据
  if (!entry || typeof entry.modified !== 'number' || !(entry.modified > 0)) return null
  const size = typeof entry.size === 'number' ? entry.size : -1
  return `${entry.modified}:${size}`
}

function cacheGet(path, sig) {
  const hit = fileCache.get(path)
  if (!hit || hit.sig !== sig) return undefined
  fileCache.delete(path)
  fileCache.set(path, hit)
  return hit.content
}

function cacheSet(path, sig, content) {
  fileCache.delete(path)
  fileCache.set(path, { sig, content })
  while (fileCache.size > FILE_CACHE_LIMIT) {
    const oldest = fileCache.keys().next().value
    fileCache.delete(oldest)
  }
}

function clearFileCache() {
  fileCache.clear()
}

async function listDirOptional(ws, dir) {
  try {
    const entries = await ws.ListDirAsync(dir)
    return Array.isArray(entries) ? entries : []
  } catch (error) {
    // 只有「路径确实不存在」才视为空目录；权限/服务错误继续上抛
    if (ws && typeof ws.StatAsync === 'function') {
      const st = await ws.StatAsync(dir)
      if (st && !st.exists) return []
    }
    throw error
  }
}

async function pathExists(ws, path) {
  if (ws && typeof ws.StatAsync === 'function') {
    const st = await ws.StatAsync(path)
    return Boolean(st && st.exists)
  }
  // 兼容极简桩：没有 StatAsync 时退回列举父目录检查
  const slash = String(path).lastIndexOf('/')
  const parent = slash > 0 ? path.slice(0, slash) : '/'
  const name = slash >= 0 ? path.slice(slash + 1) : String(path)
  const entries = await listDirOptional(ws, parent)
  return entries.some((entry) => entry.name === name)
}

async function readTextSafe(ws, path) {
  try {
    const result = await ws.ReadFileAsync(path)
    if (typeof result === 'string') return result
    if (!result || result.error) return null
    return typeof result.text === 'string' ? result.text : null
  } catch {
    return null
  }
}

/** 读取文件文本（有 mtime+size 时走 LRU 缓存）。 */
async function readTextCached(ws, path, entry) {
  const sig = entrySignature(entry)
  if (sig) {
    const hit = cacheGet(path, sig)
    if (hit !== undefined) return hit
  }
  const content = await readTextSafe(ws, path)
  if (content !== null && sig) cacheSet(path, sig, content)
  return content
}

async function readBucketFiles(ws, dir, entries) {
  const candidates = entries.filter((entry) => (
    !entry.isDir
    && typeof entry.name === 'string'
    && entry.name.endsWith('.md')
    && entry.name !== 'README.md'
    && entry.name !== 'status.md'
  ))
  const files = await Promise.all(candidates.map(async (entry) => {
    const filePath = joinPath(dir, entry.name)
    const content = await readTextCached(ws, filePath, entry)
    if (content === null) return null
    return { name: entry.name, content, mtime: entryMtime(entry) }
  }))
  return files.filter(Boolean)
}

function uninitializedSnapshot(projectPath) {
  return {
    projectPath,
    initialized: false,
    project: { yaml: null, frameworkVersion: null },
    status: { text: null, mtime: 0 },
    tasks: {},
  }
}

/**
 * 采集一个项目的账本快照（只读）。
 * 未初始化的目录（没有 agent-workflow/project.yaml）返回 initialized:false。
 */
async function collectLedgerSnapshot(ws, projectPath) {
  const awfRoot = joinPath(projectPath, 'agent-workflow')
  const projectYamlPath = joinPath(awfRoot, 'project.yaml')
  if (!(await pathExists(ws, projectYamlPath))) {
    return uninitializedSnapshot(projectPath)
  }

  const awfEntries = await listDirOptional(ws, awfRoot)
  const projectEntry = awfEntries.find((entry) => !entry.isDir && entry.name === 'project.yaml')
  const projectYaml = projectEntry
    ? await readTextCached(ws, projectYamlPath, projectEntry)
    : await readTextSafe(ws, projectYamlPath)
  if (projectYaml === null) {
    throw new Error('无法读取 agent-workflow/project.yaml（读取失败）')
  }

  let frameworkVersion = null
  const fwEntry = awfEntries.find((entry) => !entry.isDir && entry.name === 'FRAMEWORK_VERSION')
  if (fwEntry) {
    const fwText = await readTextCached(ws, joinPath(awfRoot, 'FRAMEWORK_VERSION'), fwEntry)
    if (fwText !== null) frameworkVersion = String(fwText).trim() || null
  }

  const tasksRoot = joinPath(awfRoot, 'tasks')
  const tasksEntries = await listDirOptional(ws, tasksRoot)
  const statusEntry = tasksEntries.find((entry) => !entry.isDir && entry.name === 'status.md')
  let statusText = null
  let statusMtime = 0
  if (statusEntry) {
    statusText = await readTextCached(ws, joinPath(tasksRoot, 'status.md'), statusEntry)
    statusMtime = entryMtime(statusEntry)
  }

  const tasks = {}
  for (const type of TASK_TYPES) {
    const typeDir = joinPath(tasksRoot, type)
    const typeEntries = await listDirOptional(ws, typeDir)
    const dirNames = new Set(typeEntries.filter((entry) => entry.isDir).map((entry) => entry.name))
    const mode = ['todo', 'current', 'done'].some((bucket) => dirNames.has(bucket)) ? 'dir' : 'legacy'
    const task = { mode }
    for (const bucket of ['todo', 'current', 'done']) {
      if (mode === 'dir') {
        if (!dirNames.has(bucket)) {
          task[bucket] = { layout: 'dir', files: [] }
          continue
        }
        const bucketDir = joinPath(typeDir, bucket)
        const entries = await listDirOptional(ws, bucketDir)
        task[bucket] = { layout: 'dir', files: await readBucketFiles(ws, bucketDir, entries) }
      } else {
        const fileName = `${bucket}.md`
        const fileEntry = typeEntries.find((entry) => !entry.isDir && entry.name === fileName)
        if (!fileEntry) {
          task[bucket] = { layout: 'legacy', files: [] }
          continue
        }
        const content = await readTextCached(ws, joinPath(typeDir, fileName), fileEntry)
        task[bucket] = {
          layout: 'legacy',
          files: content === null ? [] : [{ name: fileName, content, mtime: entryMtime(fileEntry) }],
        }
      }
    }
    tasks[type] = task
  }

  return {
    projectPath,
    initialized: true,
    project: { yaml: projectYaml, frameworkVersion },
    status: { text: statusText, mtime: statusMtime },
    tasks,
  }
}

/** 读取项目账本看板数据（未初始化目录返回 initialized:false 的空看板；读取失败抛错）。 */
async function ledgerOf(ws, projectPath, today) {
  const snapshot = await collectLedgerSnapshot(ws, projectPath)
  return buildLedgerFromSnapshot(snapshot, { today })
}

/** 探测某个任务类型当前是目录式还是旧形态大文件。 */
async function detectLayout(ws, awfRoot, type) {
  const entries = await listDirOptional(ws, joinPath(awfRoot, 'tasks', type))
  const hasBucketDir = entries.some((entry) => entry.isDir && ['todo', 'current', 'done'].includes(entry.name))
  return hasBucketDir ? 'dir' : 'legacy'
}

/**
 * 只读读取一个任务/归档的原文。
 * ref: { type, file, id, layout?, fileName?, desc?, date?, prio?, title? }
 * 返回 { ok, id, type, file, layout, sourcePath, content, missingBlock }
 */
async function readTaskDetail(ws, projectPath, ref) {
  const r = ref || {}
  if (!TASK_TYPES.includes(r.type)) return { ok: false, error: '无效的任务类型' }
  if (!['todo', 'current', 'done'].includes(r.file)) return { ok: false, error: '无效的任务目录' }
  if (!TASK_ID_RE.test(String(r.id || ''))) return { ok: false, error: '无效的任务 ID' }

  const awfRoot = joinPath(projectPath, 'agent-workflow')
  const layout = r.layout === 'dir' || r.layout === 'legacy'
    ? r.layout
    : await detectLayout(ws, awfRoot, r.type)

  if (layout === 'dir') {
    const fileName = typeof r.fileName === 'string' && /^[A-Za-z0-9_.-]+\.md$/.test(r.fileName) && !r.fileName.includes('..')
      ? r.fileName
      : `${r.id}.md`
    const sourcePath = joinPath(awfRoot, 'tasks', r.type, r.file, fileName)
    const raw = await readTextSafe(ws, sourcePath)
    if (raw === null) return { ok: false, error: `找不到任务文件 tasks/${r.type}/${r.file}/${fileName}` }
    const block = findBlock(raw, r.id) || raw
    return {
      ok: true,
      id: r.id,
      type: r.type,
      file: r.file,
      layout,
      sourcePath,
      content: block,
      missingBlock: false,
    }
  }

  const sourcePath = joinPath(awfRoot, 'tasks', r.type, `${r.file}.md`)
  const raw = await readTextSafe(ws, sourcePath)
  if (raw === null) return { ok: false, error: `找不到账本文件 tasks/${r.type}/${r.file}.md` }
  const block = findBlock(raw, r.id)
  if (block) {
    return {
      ok: true,
      id: r.id,
      type: r.type,
      file: r.file,
      layout,
      sourcePath,
      content: block,
      missingBlock: false,
    }
  }
  if (r.file === 'todo' || r.file === 'done') {
    return {
      ok: true,
      id: r.id,
      type: r.type,
      file: r.file,
      layout,
      sourcePath,
      content: rowSummaryMarkdown(r.id, { ...r, file: r.file }),
      missingBlock: true,
    }
  }
  return { ok: false, error: `在 tasks/${r.type}/${r.file}.md 中找不到任务 ${r.id}` }
}

module.exports = {
  joinPath,
  collectLedgerSnapshot,
  ledgerOf,
  detectLayout,
  readTaskDetail,
  clearFileCache,
}

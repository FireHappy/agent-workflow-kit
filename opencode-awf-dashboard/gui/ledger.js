// opencode-awf-dashboard — 账本解析器（纯 JS，无 Node 依赖）
//
// 解析规则与 agent-workflow-kit 的 bin/awf、codex-awf-dashboard 与
// dsh-awf-dashboard 保持同一账本契约：
//   - 任务块：`## [ID] 标题`，字段表只认 `|` 开头的表格行（正文引用不算字段）；
//   - 目录式账本（DEV-127）：tasks/<type>/{todo,current,done}/<ID>.md；
//   - 旧形态大文件：tasks/<type>/{todo,current,done}.md 兼容回退；
//   - done 归档：行式摘要行与块式任务块合并去重、块式优先；
//   - status.md 新鲜度：status.md mtime >= 各账本文件 mtime（500ms 容差）。
//
// 本模块只做"快照 → 结构化账本"的纯变换，不触碰 fs；文件读取由
// workspace.js 通过 OpenCode Desktop 的 Workspace 服务完成。

'use strict'

const TASK_TYPES = ['dev', 'debug', 'docs']
const TASK_ID_RE = /^[A-Z]+-[0-9]+$/

function trim(s) {
  return String(s == null ? '' : s).replace(/^\s+/, '').replace(/\s+$/, '')
}

function secondField(line) {
  const parts = String(line).split('|')
  return parts.length >= 3 ? trim(parts[1]) : ''
}

function numId(id) {
  const m = /^[A-Z]+-([0-9]+)$/.exec(String(id || ''))
  return m ? parseInt(m[1], 10) : 0
}

function basenameOf(p) {
  const parts = String(p || '').replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] || String(p || '')
}

/** 本地日期的 YYYY-MM-DD。 */
function todayLocal() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 提取字符串内第一个合法 YYYY-MM-DD；伪日期（2026-02-30）与无日期文本 → null。 */
function firstValidDate(value) {
  if (typeof value !== 'string') return null
  const m = /([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(value)
  if (!m) return null
  const y = +m[1]; const mo = +m[2]; const d = +m[3]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return m[0]
}

function daysAgo(dateStr, refStr) {
  const d = Date.parse(dateStr + 'T00:00:00Z')
  const r = Date.parse(refStr + 'T00:00:00Z')
  return Math.round((r - d) / 86400000)
}

/** 解析扁平 key: value 形式的 project.yaml。 */
function parseProjectYaml(md) {
  const meta = {}
  for (const line of String(md || '').split('\n')) {
    if (/^\s*#/.test(line)) continue
    const m = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line)
    if (!m) continue
    let value = trim(m[2])
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    meta[m[1]] = value
  }
  return meta
}

/** 解析任务块（current）。注释区间内的示例块不解析。 */
function parseBlocks(md) {
  const blocks = []
  let cur = null
  let inComment = false
  for (const line of String(md).split('\n')) {
    if (!inComment && /<!--/.test(line) && !/-->/.test(line)) { inComment = true; continue }
    if (inComment) {
      if (/-->/.test(line)) inComment = false
      continue
    }
    const head = /^## \[([A-Z]+-[0-9]+)\] (.+)$/.exec(line)
    if (head) {
      cur = { id: head[1], title: trim(head[2]), prio: '', status: '', owner: '', mode: '', updated: '' }
      blocks.push(cur)
      continue
    }
    if (!cur) continue
    if (!line.startsWith('|')) continue
    const key = secondField(line)
    const value = trim(line.split('|')[2] || '')
    if (!key || !value) continue
    if (key === '优先级') cur.prio = value
    else if (key === '状态') cur.status = value
    else if (key === 'Owner') cur.owner = value
    else if (key === '协作模式') cur.mode = value
    else if (key === '最近更新') cur.updated = value
  }
  return blocks
}

/** 任务块字段表映射（comment-aware 版本另见 blockFieldsCommentAware）。 */
function parseBlockFieldMap(blockText) {
  const map = {}
  for (const line of String(blockText || '').split('\n')) {
    if (!line.trimStart().startsWith('|')) continue
    const parts = line.split('|')
    if (parts.length < 3) continue
    const key = trim(parts[1])
    if (!key || key === '字段' || /^-+$/.test(key)) continue
    map[key] = trim(parts[2] || '')
  }
  return map
}

function blockFieldsCommentAware(blockText) {
  const map = {}
  let inComment = false
  for (const line of String(blockText || '').split('\n')) {
    if (!inComment && /<!--/.test(line) && !/-->/.test(line)) { inComment = true; continue }
    if (inComment) {
      if (/-->/.test(line)) inComment = false
      continue
    }
    if (!line.trimStart().startsWith('|')) continue
    const parts = line.split('|')
    if (parts.length < 3) continue
    const key = trim(parts[1])
    if (!key || key === '字段' || /^-+$/.test(key)) continue
    map[key] = trim(parts[2] || '')
  }
  return map
}

/** 取任务块标题（`## [ID] 标题` 中 `] ` 之后的部分）。 */
function blockTitle(blockText) {
  const m = /^## \[[^\]]+\]\s+(.+)$/.exec(String(blockText || '').split('\n')[0] || '')
  return m ? m[1].trim() : ''
}

/** 任务块 ID（`## [ID]` 的 ID）。 */
function idOf(md) {
  const m = /^## \[([A-Z]+-[0-9]+)\]/.exec(String(md || ''))
  return m ? m[1] : ''
}

/** 取出 md 中 ID 对应任务块的原文（`## [ID] 标题` 起，到下一个 `## [` 前）。 */
function findBlock(md, id) {
  if (!TASK_ID_RE.test(String(id || ''))) return null
  const lines = String(md).split('\n')
  let start = -1
  let inComment = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!inComment && /<!--/.test(line) && !/-->/.test(line)) { inComment = true; continue }
    if (inComment) {
      if (/-->/.test(line)) inComment = false
      continue
    }
    if (line === `## [${id}]` || line.startsWith(`## [${id}] `)) { start = i; break }
  }
  if (start === -1) return null
  const out = [lines[start]]
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## [')) break
    out.push(lines[i])
  }
  return out.join('\n')
}

/**
 * 派生停滞/逾期只读字段（DEV-216）：
 *  - stale：最近更新（或 Last Updated）距参照日 ≥ 3 天；
 *  - overdue：认领日期（认领时间/Claimed）存在时以其计，否则以最近更新计，距参照日 ≥ 7 天；
 *  - 取不到时间戳 → null，不编造。
 */
function deriveTaskAging(blockText, today) {
  const ref = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(today || '')) ? today : todayLocal()
  const map = blockFieldsCommentAware(blockText)
  const updated = firstValidDate(map['最近更新'] || map['Last Updated'] || '')
  const claimed = firstValidDate(map['认领日期'] || map['认领时间'] || map['Claimed'] || '')
  if (updated === null && claimed === null) return { stale: null, overdue: null, updated, claimed }
  const stale = updated === null ? null : daysAgo(updated, ref) >= 3
  const base = claimed !== null ? claimed : updated
  const overdue = base === null ? null : daysAgo(base, ref) >= 7
  return { stale, overdue, updated, claimed }
}

/** 统计 todo.md 的 checkbox 进度（旧形态大文件）。 */
function countTodo(md) {
  let done = 0
  let total = 0
  for (const line of String(md).split('\n')) {
    if (/^\s*- \[ \]/.test(line)) total += 1
    else if (/^\s*- \[[xX]\]/.test(line)) { done += 1; total += 1 }
  }
  return { done, total }
}

/**
 * 解析任务块内的验收勾选子项（`### 下一步` 起停止计数；注释区间不计）。
 * 无 checkbox 行返回 null。
 */
function parseCheckItems(blockText) {
  const items = []
  let inComment = false
  let inNext = false
  for (const line of String(blockText || '').split('\n')) {
    if (!inComment && /<!--/.test(line) && !/-->/.test(line)) { inComment = true; continue }
    if (inComment) {
      if (/-->/.test(line)) inComment = false
      continue
    }
    if (/^###\s*下一步/.test(line)) { inNext = true; continue }
    if (inNext) continue
    const m = /^\s*-\s*\[([ xX])\]\s+(.*)$/.exec(line)
    if (m) items.push({ checked: m[1].toLowerCase() === 'x', text: trim(m[2]) })
  }
  if (items.length === 0) return null
  return { done: items.filter((i) => i.checked).length, total: items.length, items }
}

/** 解析 todo.md 表格行，兼容 4/5 列。 */
function parseTodoRows(md) {
  const rows = []
  for (const line of String(md).split('\n')) {
    let m = /^\|\s*([A-Z]+-[0-9]+)\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|\s*([0-9]{4}-[0-9]{2}-[0-9]{2})\s*\|/.exec(line)
    if (m) {
      const title = trim(m[3])
      const deps = trim(m[4])
      rows.push({ id: m[1], prio: trim(m[2]), desc: deps ? `${title}（依赖 ${deps}）` : title, date: m[5] })
      continue
    }
    m = /^\|\s*([A-Z]+-[0-9]+)\s*\|\s*([^|]*)\s*\|\s*([^|]*?)\s*\|\s*([0-9]{4}-[0-9]{2}-[0-9]{2})\s*\|/.exec(line)
    if (m) rows.push({ id: m[1], prio: trim(m[2]), desc: trim(m[3]), date: m[4] })
  }
  return rows
}

/**
 * 解析 done 归档记录（行式摘要行 + 块式任务块合并去重、块式优先）。
 * 块式仅当 状态 为 完成/取消/done 时计入；日期优先级 归档日期 > 完成日期 > 最近更新。
 */
function parseDoneRows(md, n) {
  const rows = []
  let cur = null
  let inComment = false
  let rowSeq = 0
  const lines = String(md).split('\n')
  const finish = () => {
    if (!cur) return
    const st = cur.fields['状态'] || cur.fields['Status'] || ''
    if (st === '完成' || st === '取消' || st === 'done') {
      const dateSrc = cur.fields['归档日期'] || cur.fields['完成日期'] || cur.fields['最近更新'] || cur.fields['Last Updated'] || ''
      const dm = /([0-9]{4}-[0-9]{2}-[0-9]{2})/.exec(dateSrc)
      if (dm) {
        rows.push({
          id: cur.id,
          prio: cur.fields['优先级'] || cur.fields['Priority'] || '',
          desc: cur.desc,
          date: dm[1],
          _row: cur._row,
        })
      }
    }
    cur = null
  }
  for (const line of lines) {
    const rowNo = rowSeq++
    if (!inComment && /<!--/.test(line) && !/-->/.test(line)) { inComment = true; continue }
    if (inComment) {
      if (/-->/.test(line)) inComment = false
      continue
    }
    const m = /^\|\s*([A-Z]+-[0-9]+)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|/.exec(line)
    if (m) {
      const dm = /[0-9]{4}-[0-9]{2}-[0-9]{2}/.exec(line)
      if (dm) rows.push({ id: m[1], prio: trim(m[2]), desc: trim(m[3]), date: dm[0], _row: rowNo })
    }
    const head = /^##\s+\[([A-Z]+-[0-9]+)\]\s+(.+)$/.exec(line)
    if (head) {
      finish()
      cur = { id: head[1], desc: trim(head[2]), fields: {}, _row: rowNo }
      continue
    }
    if (/^##\s/.test(line)) { finish(); continue }
    if (cur && line.startsWith('|')) {
      const key = secondField(line)
      const value = trim(line.split('|')[2] || '')
      if (key && value) cur.fields[key] = value
    }
  }
  finish()

  const byId = new Map()
  for (const r of rows) byId.set(r.id, r)
  const merged = []
  for (const r of rows) {
    if (byId.get(r.id) !== r) continue
    merged.push(r)
  }
  return merged
    .sort((a, b) => (b.date.localeCompare(a.date)) || (b._row - a._row))
    .slice(0, n == null ? merged.length : n)
    .map(({ _row, ...r }) => r)
}

const EMPTY_STATUS = () => ({ fresh: true, updated: null, updatedMs: 0 })

function emptyLedger(projectPath) {
  return {
    initialized: false,
    project: {
      path: projectPath,
      name: basenameOf(projectPath),
      id: '',
      purpose: '',
      role: '',
      aliases: '',
      frameworkVersion: null,
    },
    status: EMPTY_STATUS(),
    current: [],
    todo: TASK_TYPES.map((type) => ({ type, done: 0, total: 0 })),
    todoRows: TASK_TYPES.map((type) => ({ type, layout: 'dir', rows: [] })),
    recent: [],
  }
}

/**
 * 把 workspace.js 采集的账本快照组装为看板数据。
 *
 * 快照形状：
 * {
 *   projectPath, initialized,
 *   project: { yaml, frameworkVersion },
 *   status: { text, mtime },
 *   tasks: {
 *     dev|debug|docs: {
 *       mode: 'dir'|'legacy',
 *       todo|current|done: { layout: 'dir'|'legacy', files: [{ name, content, mtime }] }
 *     }
 *   }
 * }
 */
function buildLedgerFromSnapshot(snapshot, options) {
  const opts = options || {}
  const projectPath = snapshot && snapshot.projectPath ? snapshot.projectPath : ''
  if (!snapshot || !snapshot.initialized) return emptyLedger(projectPath)
  const today = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(opts.today || '')) ? opts.today : todayLocal()

  const meta = parseProjectYaml(snapshot.project && snapshot.project.yaml)
  const project = {
    path: projectPath,
    name: meta.name || basenameOf(projectPath),
    id: meta.id || '',
    purpose: meta.purpose || '',
    role: meta.role || '',
    aliases: meta.aliases || '',
    frameworkVersion: (snapshot.project && snapshot.project.frameworkVersion) || null,
  }

  const current = []
  const todo = []
  const todoRows = []
  const recent = []
  let maxLedgerMtime = 0
  let ledgerFileCount = 0
  const noteMtime = (mtime) => {
    if (typeof mtime === 'number' && mtime > maxLedgerMtime) maxLedgerMtime = mtime
    ledgerFileCount += 1
  }

  for (const type of TASK_TYPES) {
    const t = (snapshot.tasks && snapshot.tasks[type]) || {}
    const currentBucket = t.current || { layout: 'dir', files: [] }
    const todoBucket = t.todo || { layout: 'dir', files: [] }
    const doneBucket = t.done || { layout: 'dir', files: [] }

    // current：每个文件内所有任务块
    for (const file of currentBucket.files || []) {
      noteMtime(file.mtime)
      const md = file.content || ''
      for (const b of parseBlocks(md)) {
        const blockText = findBlock(md, b.id) || md
        const aging = deriveTaskAging(blockText, today)
        current.push({
          type,
          ...b,
          checkItems: parseCheckItems(blockText),
          stale: aging.stale,
          overdue: aging.overdue,
          layout: currentBucket.layout,
          file: 'current',
          fileName: file.name || '',
        })
      }
    }

    // todo：目录式每文件一个任务；旧形态为 todo.md 表格行
    let todoDone = 0
    let todoTotal = 0
    const rows = []
    for (const file of todoBucket.files || []) {
      noteMtime(file.mtime)
      const md = file.content || ''
      if (todoBucket.layout === 'dir') {
        const map = parseBlockFieldMap(md)
        const fallbackId = String(file.name || '').replace(/\.md$/, '')
        const id = idOf(md) || fallbackId
        const title = blockTitle(md) || id
        const checks = parseCheckItems(md)
        if (checks) { todoDone += checks.done; todoTotal += checks.total }
        rows.push({
          id,
          prio: map['优先级'] || 'P2',
          desc: title,
          date: map['登记日期'] || '',
          checkItems: checks,
          layout: 'dir',
          file: 'todo',
          fileName: file.name || '',
        })
      } else {
        const counted = countTodo(md)
        todoDone += counted.done
        todoTotal += counted.total
        for (const r of parseTodoRows(md)) {
          rows.push({
            ...r,
            layout: 'legacy',
            file: 'todo',
            fileName: file.name || '',
          })
        }
      }
    }
    todo.push({ type, done: todoDone, total: todoTotal })
    todoRows.push({ type, layout: todoBucket.layout, rows })

    // done：行式 + 块式归档
    for (const file of doneBucket.files || []) {
      noteMtime(file.mtime)
      const md = file.content || ''
      for (const r of parseDoneRows(md, Number.MAX_SAFE_INTEGER)) {
        recent.push({
          type,
          ...r,
          layout: doneBucket.layout,
          file: 'done',
          fileName: file.name || '',
        })
      }
    }
  }

  const statusMtime = snapshot.status && typeof snapshot.status.mtime === 'number' ? snapshot.status.mtime : 0
  const fresh = ledgerFileCount > 0 ? statusMtime >= maxLedgerMtime - 500 : true
  recent.sort((a, b) => b.date.localeCompare(a.date) || numId(b.id) - numId(a.id))

  return {
    initialized: true,
    project,
    status: {
      fresh,
      updated: statusMtime ? new Date(statusMtime).toISOString() : null,
      updatedMs: statusMtime || 0,
    },
    current,
    todo,
    todoRows,
    recent: recent.slice(0, 5),
  }
}

/** 旧形态账本缺详细任务块时的摘要占位内容（todo 表格行 / done 摘要行）。 */
function rowSummaryMarkdown(id, record) {
  const r = record || {}
  const isTodo = r.file === 'todo'
  return [
    `## [${id}] ${r.desc || r.title || id}`,
    '',
    '| 字段 | 内容 |',
    '|------|------|',
    `| 优先级 | ${r.prio || ''} |`,
    `| 状态 | ${isTodo ? 'todo' : 'done'} |`,
    `| ${isTodo ? '登记日期' : '完成日期'} | ${r.date || ''} |`,
    '',
    isTodo ? '> 旧形态 todo.md 仅在表格行中保留摘要，未保留详细任务块。' : '> 该任务归档时未保留详细任务块，仅摘要。',
    '',
  ].join('\n')
}

/** 旧形态归档缺任务块时的摘要占位内容（兼容旧导出名）。 */
function archiveSummaryMarkdown(id, record) {
  return rowSummaryMarkdown(id, { ...(record || {}), file: 'done' })
}

/** 默认导出，便于 require 解构。 */
module.exports = {
  TASK_TYPES,
  TASK_ID_RE,
  trim,
  basenameOf,
  todayLocal,
  parseProjectYaml,
  parseBlocks,
  parseBlockFieldMap,
  blockTitle,
  idOf,
  findBlock,
  deriveTaskAging,
  countTodo,
  parseCheckItems,
  parseTodoRows,
  parseDoneRows,
  buildLedgerFromSnapshot,
  rowSummaryMarkdown,
  archiveSummaryMarkdown,
}

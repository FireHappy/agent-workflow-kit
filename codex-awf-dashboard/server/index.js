import { open, readdir, stat } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server'
import { z } from 'zod'
import {
  archiveTask,
  blockTitle,
  findBlock,
  ledgerOf,
  readIndex,
  readSource,
  startTask,
  TASK_TYPES,
  writeTaskSource,
} from './ledger.js'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const VERSION = '0.1.7'
const DASHBOARD_URI = 'ui://codex-awf-dashboard/dashboard'
const AGENTS_HOME = process.env.AGENTS_HOME || join(homedir(), '.agents')
let boundProjectPath = null

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function sessionFiles(root, depth = 0) {
  if (depth > 3) return []
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const files = []
  for (const entry of entries) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) files.push(...await sessionFiles(path, depth + 1))
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(path)
  }
  return files
}

async function firstLine(path) {
  let handle
  try {
    handle = await open(path, 'r')
    const buffer = Buffer.alloc(8192)
    const result = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, result.bytesRead).toString('utf8').split(/\r?\n/, 1)[0]
  } catch {
    return ''
  } finally {
    await handle?.close().catch(() => {})
  }
}

function sessionRoots(source) {
  const roots = []
  const cwd = source.match(/"cwd"\s*:\s*("(?:\\.|[^"\\])*")/)
  if (cwd) {
    try { roots.push(JSON.parse(cwd[1])) } catch { /* ignore malformed metadata */ }
  }
  const workspace = source.match(/"runtime_workspace_roots"\s*:\s*\[\s*("(?:\\.|[^"\\])*")/)
  if (workspace) {
    try { roots.push(JSON.parse(workspace[1])) } catch { /* ignore malformed metadata */ }
  }
  return roots
}

async function latestCodexProjectPath() {
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
  const files = await sessionFiles(join(codexHome, 'sessions'))
  const candidates = []
  for (const path of files) {
    try {
      candidates.push({ path, mtime: (await stat(path)).mtimeMs })
    } catch {
      // The session may disappear while Codex rotates its history.
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime)
  for (const candidate of candidates) {
    for (const root of sessionRoots(await firstLine(candidate.path))) {
      if (typeof root !== 'string' || !root.startsWith('/')) continue
      const projectPath = resolve(root)
      if (await exists(join(projectPath, 'agent-workflow', 'project.yaml'))) return projectPath
    }
  }
  return null
}

async function currentProjectPath() {
  const candidates = [process.env.AWF_PROJECT_ROOT, process.cwd()]
  for (const candidate of candidates) {
    if (!candidate || !candidate.startsWith('/')) continue
    if (await exists(join(candidate, 'agent-workflow', 'project.yaml'))) return resolve(candidate)
  }
  // Codex may replay the app entrypoint without arguments after an in-app
  // tool call. Reuse the project already validated in this MCP session.
  if (boundProjectPath) return boundProjectPath
  // AWF_DEFAULT_PROJECT_ROOT is an explicit local override for hosts that do
  // not expose a workspace path to their MCP process.
  const configured = process.env.AWF_DEFAULT_PROJECT_ROOT
  if (configured && configured.startsWith('/') && await exists(join(configured, 'agent-workflow', 'project.yaml'))) {
    return resolve(configured)
  }
  // Codex launches plugin processes from the plugin cache. Its local session
  // metadata still records the active conversation workspace, so use that
  // project when the host did not pass a path to the entrypoint.
  return latestCodexProjectPath()
}

async function allowedProjectPath(path) {
  const target = typeof path === 'string' && path.trim() ? resolve(path.trim()) : await currentProjectPath()
  if (!target || !target.startsWith('/')) return { ok: false, code: 'project-required' }
  if (!(await exists(join(target, 'agent-workflow', 'project.yaml')))) {
    return { ok: false, code: 'not-an-awf-project' }
  }
  const indexed = await readIndex(AGENTS_HOME)
  const isIndexed = indexed.some((project) => resolve(project.path) === target)
  const isCurrent = resolve(process.cwd()) === target || resolve(process.env.AWF_PROJECT_ROOT || '') === target
  if (!isIndexed && !isCurrent) return { ok: false, code: 'project-not-registered' }
  boundProjectPath = target
  return { ok: true, path: target }
}

async function dashboardFor(path) {
  const project = await allowedProjectPath(path)
  if (!project.ok) return project
  const data = await ledgerOf(project.path)
  const indexed = (await readIndex(AGENTS_HOME)).find((item) => resolve(item.path) === project.path)
  return {
    ok: true,
    ...data,
    project: {
      ...data.project,
      id: indexed?.id || data.project.name || project.path.split('/').pop(),
      aliases: indexed?.aliases || '',
      registered: Boolean(indexed),
    },
  }
}

async function listProjects() {
  const projects = await readIndex(AGENTS_HOME)
  const rows = []
  for (const project of projects) {
    const path = resolve(project.path)
    rows.push({
      ...project,
      path,
      exists: await exists(path),
      initialized: await exists(join(path, 'agent-workflow', 'project.yaml')),
    })
  }
  return rows
}

function toolResult(data, text) {
  return {
    structuredContent: data,
    content: [{ type: 'text', text }],
  }
}

function errorResult(code) {
  return {
    isError: true,
    structuredContent: { ok: false, code },
    content: [{ type: 'text', text: `AWF Dashboard error: ${code}` }],
  }
}

async function taskDetails(projectPath, type, file, id) {
  const result = await readSource({ projectPath, type, file, id })
  if (!result.ok) return result
  const block = findBlock(result.source.content, id)
  return {
    ok: true,
    task: {
      ...result.source,
      id,
      type,
      file,
      content: block || result.source.content,
      sourceContent: result.source.content,
      title: block ? blockTitle(block) : id,
    },
  }
}

function dashboardHtml() {
  const html = readFileSync(join(ROOT, 'app/dist/index.html'), 'utf8')
  const js = readFileSync(join(ROOT, 'app/dist/app.js'), 'utf8')
  // A replacement function keeps bundle literals such as `$&` from being expanded by String.replace.
  return html.replace('<script type="module" src="./app.js"></script>', () => `<script>${js}</script>`)
}

const server = new McpServer(
  { name: 'codex-awf-dashboard', version: VERSION },
  {
    instructions:
      'Use AWF Dashboard tools to inspect agent-workflow ledgers. Before a write, confirm the target project and task with the user. Call awf_save_task only after the user explicitly confirms saving that task.',
  },
)

registerAppResource(server, 'dashboard', DASHBOARD_URI, {}, async () => ({
  contents: [{
    uri: DASHBOARD_URI,
    mimeType: RESOURCE_MIME_TYPE,
    text: dashboardHtml(),
    _meta: {
      'openai/ui': {
        preferredDisplayMode: 'fullscreen',
        availableDisplayModes: ['inline', 'fullscreen'],
      },
    },
  }],
}))

server.registerTool('awf_list_projects', {
  title: 'List AWF projects',
  description: 'List registered agent-workflow projects available to the dashboard.',
  inputSchema: {},
}, async () => {
  const projects = await listProjects()
  return toolResult({ projects }, `Found ${projects.length} registered AWF projects.`)
})

registerAppTool(server, 'awf_dashboard', {
  title: 'Open AWF Dashboard',
  description: 'Open the agent-workflow dashboard for the current Codex project. Pass the absolute project root in path when available; an omitted path resolves the active Codex workspace or reuses the bound project.',
  inputSchema: { path: z.string().optional() },
  _meta: {
    ui: { resourceUri: DASHBOARD_URI, visibility: ['model', 'app'] },
    'openai/ui': {
      entrypoints: [{ type: 'global' }, { type: 'thread' }],
    },
  },
}, async ({ path }) => {
  const data = await dashboardFor(path)
  if (!data.ok) return errorResult(data.code)
  return toolResult(data, `AWF Dashboard loaded for ${data.project.name || data.project.path}.`)
})

server.registerTool('awf_get_dashboard', {
  title: 'Read AWF dashboard data',
  description: 'Read current tasks, todo items, recent completions, and freshness for one registered project.',
  inputSchema: { path: z.string() },
}, async ({ path }) => {
  const data = await dashboardFor(path)
  if (!data.ok) return errorResult(data.code)
  return toolResult(data, `Read AWF ledger for ${data.project.name || data.project.path}.`)
})

server.registerTool('awf_get_task', {
  title: 'Read an AWF task',
  description: 'Read one task source file and return its project-bound task details for the dashboard.',
  inputSchema: {
    path: z.string(),
    type: z.enum(TASK_TYPES),
    file: z.enum(['todo', 'current', 'done']),
    id: z.string().regex(/^[A-Z]+-[0-9]+$/),
  },
}, async ({ path, type, file, id }) => {
  const project = await allowedProjectPath(path)
  if (!project.ok) return errorResult(project.code)
  const result = await taskDetails(project.path, type, file, id)
  if (!result.ok) return errorResult(result.code)
  return toolResult({
    ok: true,
    project: project.path,
    task: result.task,
  }, `Read ${type}/${file}/${id} from ${project.path}.`)
})

server.registerTool('awf_save_task', {
  title: 'Save an AWF task',
  description: 'Save edits to one task after the user explicitly selects Save in the task editor. The original source is checked to prevent overwriting concurrent changes.',
  inputSchema: {
    path: z.string(),
    type: z.enum(TASK_TYPES),
    file: z.enum(['todo', 'current', 'done']),
    id: z.string().regex(/^[A-Z]+-[0-9]+$/),
    content: z.string(),
    originalContent: z.string(),
  },
}, async ({ path, type, file, id, content, originalContent }) => {
  const project = await allowedProjectPath(path)
  if (!project.ok) return errorResult(project.code)
  const saved = await writeTaskSource({
    projectPath: project.path, type, file, id, content, originalContent,
  })
  if (!saved.ok) return errorResult(saved.code)
  const result = await taskDetails(project.path, type, file, id)
  if (!result.ok) return errorResult(result.code)
  return toolResult({ ok: true, project: project.path, task: result.task }, `Saved ${type}/${file}/${id} in ${project.path}.`)
})

server.registerTool('awf_start_task', {
  title: 'Start an AWF task',
  description: 'Move one todo task into the current active bucket after the user confirms the task.',
  inputSchema: {
    path: z.string(),
    type: z.enum(TASK_TYPES),
    id: z.string().regex(/^[A-Z]+-[0-9]+$/),
  },
}, async ({ path, type, id }) => {
  const project = await allowedProjectPath(path)
  if (!project.ok) return errorResult(project.code)
  const result = await startTask({ projectPath: project.path, type, id })
  if (!result.ok) return errorResult(result.code)
  const data = await dashboardFor(project.path)
  return toolResult({ ...data, started: result.task }, `Started ${id} in ${project.path}.`)
})

server.registerTool('awf_get_archive', {
  title: 'Read an AWF archive entry',
  description: 'Read the summary and task block for a completed AWF task.',
  inputSchema: { path: z.string(), id: z.string().regex(/^[A-Z]+-[0-9]+$/) },
}, async ({ path, id }) => {
  const project = await allowedProjectPath(path)
  if (!project.ok) return errorResult(project.code)
  const result = await archiveTask({ projectPath: project.path, id })
  if (!result.ok) return errorResult(result.code)
  return toolResult(result, `Read archived task ${id}.`)
})

export { allowedProjectPath, dashboardFor, listProjects }

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

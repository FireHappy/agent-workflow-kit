---
name: awf-dashboard
description: Use the Codex AWF Dashboard plugin to inspect agent-workflow ledgers and start explicitly confirmed tasks.
---

Use the `codex-awf-dashboard` MCP tools when the user asks to inspect the
agent-workflow dashboard, current tasks, todo items, recent completions, or
workflow freshness.

The first dashboard call must include `path` set to the absolute root of the
current Codex workspace. The MCP server runs from the plugin cache and cannot
infer the conversation workspace from its own `process.cwd()`; never use the
first entry in the global project registry as a default. Keep the same path
when reading a task or starting a task so the task remains bound to the
selected project. A host replay of the dashboard without `path` reuses the
project already validated in that MCP session.

Before calling `awf_start_task`, confirm the exact project, task type, and task
ID with the user.

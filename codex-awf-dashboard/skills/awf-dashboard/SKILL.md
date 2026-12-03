---
name: awf-dashboard
description: Use the Codex AWF Dashboard plugin to inspect agent-workflow ledgers and start explicitly confirmed tasks.
---

Use the `codex-awf-dashboard` MCP tools when the user asks to inspect the
agent-workflow dashboard, current tasks, todo items, recent completions, or
workflow freshness.

The dashboard defaults to the registered `agent-workflow-kit` project when no
workspace path is available. If the current Codex workspace is known, pass its
absolute root as `path` so the dashboard binds to that workspace. The MCP
server runs from the plugin cache and must never select the first unrelated
registry entry. Keep the same path when reading a task or starting a task so
the task remains bound to the selected project. A host replay of the dashboard
without `path` reuses the project already validated in that MCP session.

Before calling `awf_start_task`, confirm the exact project, task type, and task
ID with the user.

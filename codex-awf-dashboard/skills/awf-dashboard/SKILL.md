---
name: awf-dashboard
description: Use the Codex AWF Dashboard plugin to inspect, preview, and edit agent-workflow tasks, or start explicitly confirmed tasks.
---

Use the `codex-awf-dashboard` MCP tools when the user asks to inspect the
agent-workflow dashboard, current tasks, todo items, recent completions, or
workflow freshness.

When the current Codex workspace is known, pass its absolute root as `path` so
the dashboard binds to that workspace. If the host opens the global or thread
entrypoint without a path, the server resolves the active local Codex session
workspace from session metadata. It never selects an unrelated project by
registry order. Keep the same path when reading a task or starting a task so
the task remains bound to the selected project. A host replay of the dashboard
without `path` reuses the project already validated in that MCP session.

Before calling `awf_start_task`, confirm the exact project, task type, and task
ID with the user.

Task details open in Markdown preview mode and can be edited in the dashboard.
Call `awf_save_task` only after the user explicitly asks to save the displayed
project and task. If the tool reports `ledger-changed`, reopen the task and
reapply the edit to the latest source before saving again.

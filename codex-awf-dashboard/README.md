# codex-awf-dashboard

Codex plugin for inspecting and advancing `agent-workflow` project ledgers.

The plugin is an MCP App with global and thread entrypoints. It reads the same
directory-style and legacy ledger formats as `dsh-awf-dashboard`, but it runs
through Codex's bundled MCP server protocol rather than DSH Cordis services.

## Local development

```sh
# The bundled MCP server dependencies must exist before installing the local plugin.
npm install
npm run build
npm test
```

The repository marketplace is at `../.agents/plugins/marketplace.json`. After
building, restart the Codex desktop app and install `codex-awf-dashboard` from
the `agent-workflow-kit` local marketplace.

The server exposes these tools:

- `awf_dashboard`: open the dashboard entrypoint or load one project.
- `awf_list_projects`: list projects registered in `~/.agents/AGENTS.md`.
- `awf_get_dashboard`: read one project's ledger.
- `awf_get_task`: read one project-bound task source file for task details and Markdown preview.
- `awf_save_task`: save one task's Markdown after an explicit user save action. It checks the source snapshot before writing and preserves neighboring tasks.
- `awf_start_task`: move a todo task into the current bucket.
- `awf_get_archive`: inspect a completed task.

Task details open in Markdown preview mode and can be switched to source editing.
Directory ledgers save only the selected task file. Legacy ledgers replace only
the selected task block or summary row, and reject saves if the source changed
while it was being edited.

Project paths must be absolute and
must be registered in the AWF index or be the current project containing
`agent-workflow/project.yaml`. When no `path` is supplied, the plugin resolves
the active Codex workspace from the local session metadata, or uses
`AWF_DEFAULT_PROJECT_ROOT` when configured. Pass the current Codex workspace
root as `path` when the host provides it. A host replay without `path` reuses
the project already validated in that MCP session. If no active workspace can
be resolved, the app shows the registered project picker.

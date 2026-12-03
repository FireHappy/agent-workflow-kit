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
- `awf_get_task`: read one project-bound task source file for task details.
- `awf_start_task`: move a todo task into the current bucket.
- `awf_get_archive`: inspect a completed task.

Only `awf_start_task` writes project files. Project paths must be absolute and
must be registered in the AWF index or be the current project containing
`agent-workflow/project.yaml`. Pass the current Codex workspace root as
`path` for the first dashboard call: the MCP process runs from the plugin
cache, so it must not infer a project from its own working directory or
silently select the first registry entry. A host replay without `path` reuses
the project already validated in that MCP session.

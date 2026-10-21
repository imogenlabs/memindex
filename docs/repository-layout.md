# Repository layout

The [repository map in the README](../README.md#repository-map) explains every
top-level entry. Inside `src/`:

- `cli/`, `npx-cli/`: the `memindex` command and the installer.
- `services/worker/`: the local worker, its HTTP routes and the note providers.
- `services/sqlite/`, `storage/`: the database layer.
- `server/`: the [server runtime](server.md).
- `servers/`: the MCP server and related stdio servers.
- `hooks/`, `services/hooks/`: what the agent hooks run.
- `integrations/`, `services/integrations/`: per-agent installers and adapters.
- `sdk/`: the client SDK.
- `ui/`: the viewer's source.
- `shared/`, `utils/`: settings, paths and helpers.

Per-agent packages live under `integrations/`, and `plugin/` is the Claude Code
plugin.

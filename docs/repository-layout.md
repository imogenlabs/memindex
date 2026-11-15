# Repository layout

| Field | Value |
|---|---|
| Document | repository-layout.md |
| Audience | Developer |
| Topic type | Reference |
| Applies to | MemIndex built from the source commit 5ba69b03 |
| Verified against | 5ba69b03 |
| Status | Current |

## 1. Purpose and scope

This document lists the folders of `src/` and the top-level packages. The [repository map in CONTRIBUTING.md](../CONTRIBUTING.md#repository-map) explains every top-level entry.

## 2. Folders of `src/`

| Folder | Content |
|---|---|
| `cli/`, `npx-cli/` | The `memindex` command and the installer. See [cli.md](cli.md). |
| `services/worker/` | The local worker, its HTTP routes and the providers. See [worker-api.md](worker-api.md). |
| `services/sqlite/`, `storage/` | The database layer. |
| `server/` | The local REST API's sign-in, request guards and routes. |
| `servers/` | The MCP server and related stdio servers. See [mcp-tools.md](mcp-tools.md). |
| `hooks/`, `services/hooks/` | The code that the agent hooks run. See [hooks-and-integrations.md](hooks-and-integrations.md). |
| `integrations/`, `services/integrations/` | The installers and adapters for each agent. |
| `sdk/` | The client SDK. |
| `ui/` | The source of the viewer. |
| `shared/`, `utils/` | Settings, paths and helpers. See [settings.md](settings.md). |

## 3. Other top-level folders

| Folder | Content |
|---|---|
| `integrations/` | One package for each agent. |
| `plugin/` | The Claude Code plugin. |

## 4. Source

The folder tree of the repository at commit 5ba69b03.

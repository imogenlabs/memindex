# MemIndex documentation

| Field | Value |
|---|---|
| Document | README.md |
| Audience | All readers |
| Topic type | Reference |
| Applies to | The current MemIndex release |
| Status | Current |

## 1. Purpose and scope

This folder documents every feature of MemIndex. Each document follows the same structure: a control table, numbered sections, defined terms, and a source list. The user documentation is at [memindex.ai/docs](https://memindex.ai/docs).

## 2. Documents

| Read this | To learn |
|---|---|
| [how-it-works.md](how-it-works.md) | The parts of MemIndex and how they work together. Start here. |
| [glossary.md](glossary.md) | The meaning of each defined term. |
| [cli.md](cli.md) | Every `memindex` command. |
| [antigravity-plugin.md](antigravity-plugin.md) | Native Antigravity plugin schema, installation and validation. |
| [settings.md](settings.md) | Every setting key, its default and its effect. |
| [worker-api.md](worker-api.md) | Every HTTP route of the local worker. |
| [mcp-tools.md](mcp-tools.md) | Every MCP tool. |
| [hooks-and-integrations.md](hooks-and-integrations.md) | Every hook event, every integration and every install procedure. |
| [eve integration](public/eve-integration.mdx) | Add caller-scoped hosted memory to an eve agent. |
| [Muse Code setup](public/muse-code/setup.mdx) | Install Muse hooks, session context and MCP search. |
| [muse-code-contract.md](muse-code-contract.md) | Verified Muse configuration and hook contracts, plus remaining live-session checks. |
| [memory-pipeline.md](memory-pipeline.md) | Capture, providers, storage, search, context, deduplication, redaction and file read. |
| [features.md](features.md) | Viewer, import and export, lifecycle, telemetry, SDK and data folder. |
| [local-worker-security.md](local-worker-security.md) | The checks that protect the local worker. |
| [ci.md](ci.md), [coverage-gate.md](coverage-gate.md) | How changes are checked. |
| [repository-layout.md](repository-layout.md) | Where the code is. |
| [server.md](server.md) | The server runtime for team memory. |
| [server-api.md](server-api.md) | Every HTTP route of the server runtime. |
| [versioning.md](versioning.md) | How MemIndex versions are chosen and released. |
| [upstream-watch.md](upstream-watch.md) | How upstream changes are watched and brought in. |
| [snapshot-session-deletions.md](snapshot-session-deletions.md) | How session deletions interact with local snapshots. |
| [test-isolation.md](test-isolation.md) | How tests stay apart from your real memory. |
| [inherited-reliability-verification.md](inherited-reliability-verification.md) | Review record for a set of inherited reliability fixes. |
| [examples/](examples) | An example session move plan (`session-move.json`). |
| [architecture/summary-content.md](architecture/summary-content.md), [architecture/tool-error-qualification.md](architecture/tool-error-qualification.md) | Design notes on summary content and tool error handling. |
| [public/](public) | User-facing guides: [cloud sync](public/cloud-sync.mdx), [Devin](public/devin-integration.mdx), [eve](public/eve-integration.mdx), [Gemini CLI](public/gemini-cli/setup.mdx), [Grok Build](public/grok-build/setup.mdx), [Antigravity CLI](public/antigravity-cli/setup.mdx) and [Muse Code](public/muse-code/setup.mdx). |
| [transcript-watch.example.json](transcript-watch.example.json) | An example transcript watch configuration. The transcript tests read it. |

## 3. Conventions

1. MUST, MUST NOT, SHOULD and MAY have the meaning in RFC 2119.
2. The language follows ASD-STE100 Simplified Technical English.
3. A NOTE, CAUTION or WARNING marks information that the reader needs.
4. A sentence "The code does not specify this." means that the source gives no answer.

## 4. Source

The documents are written from the source code in this repository.

# MemIndex documentation

| Field | Value |
|---|---|
| Document | README.md |
| Audience | All readers |
| Topic type | Reference |
| Applies to | MemIndex built from the source commit 5ba69b03 |
| Verified against | 5ba69b03 |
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
| [server.md](server.md) | The server runtime: concepts, keys, roles and procedures. |
| [server-api.md](server-api.md) | Every HTTP route of the server. |
| [mcp-tools.md](mcp-tools.md) | Every MCP tool. |
| [hooks-and-integrations.md](hooks-and-integrations.md) | Every hook event, every integration and every install procedure. |
| [Muse Code setup](public/muse-code/setup.mdx) | Install Muse hooks, session context and MCP search. |
| [muse-code-contract.md](muse-code-contract.md) | Verified Muse configuration and hook contracts, plus remaining live-session checks. |
| [memory-pipeline.md](memory-pipeline.md) | Capture, providers, storage, search, context, deduplication, redaction and file read. |
| [features.md](features.md) | Viewer, import and export, lifecycle, telemetry, SDK and data folder. |
| [local-worker-security.md](local-worker-security.md) | The checks that protect the local worker. |
| [ci.md](ci.md), [coverage-gate.md](coverage-gate.md) | How changes are checked. |
| [repository-layout.md](repository-layout.md) | Where the code is. |
| [transcript-watch.example.json](transcript-watch.example.json) | An example transcript watch configuration. The transcript tests read it. |

## 3. Conventions

1. MUST, MUST NOT, SHOULD and MAY have the meaning in RFC 2119.
2. The language follows ASD-STE100 Simplified Technical English.
3. A NOTE, CAUTION or WARNING marks information that the reader needs.
4. A sentence "The code does not specify this." means that the source gives no answer.

## 4. Source

The documents are written from the source code at commit 5ba69b03.

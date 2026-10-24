---
name: mem-search
description: >
  This skill should be used when the user asks to "search memory", "what do you
  remember about X", "check memindex", "mem search", "find past observations",
  "what did we do last session", or wants prior-session context about a project,
  decision, file, or task. Searches the user's MemIndex memory on their configured server.
metadata:
  version: "0.1.0"
---

# MemIndex Search (Cowork)

Search the user's persistent MemIndex memory on their configured server. Memory contains
timestamped observations synthesized from past sessions across all their
agents (Claude Code, Cowork, Codex, and others).

## How to search

Run the bundled CLI (no dependencies, uses the plugin's configured API key):

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/memindex-hook.mjs" search "your query" --limit 20
```

## Progressive search method

Start broad, then narrow to relevant observations:

1. **Index pass** — run 1–3 broad keyword searches (project names, file names,
   error strings, feature names). Skim titles/summaries only.
2. **Narrow pass** — re-search with the most specific terms found in step 1
   (IDs, exact phrases) and a smaller `--limit`.
3. **Answer** — synthesize from the observations returned. Quote timestamps
   when the user asks "when".

Do not dump raw search output at the user; extract the relevant observations
and answer in plain language.

## Diagnostics

If searches return nothing or error:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/memindex-hook.mjs" status
```

Report status plainly. `MISSING` means an API key or hosted project ID must be
configured with the **mem-setup** skill. `/v1/context` returning 401 or 403 means
the key or project access needs checking; a failed connection does not establish
that memory is empty.

## Notes

- Search uses `POST /v1/search` with the configured hosted project ID. It includes
  memory from other agents in that project; no platform filter is applied.
- The CLI supports a query and `--limit` (1–100). Narrow by keywords for detail;
  it does not fetch full session transcripts or a separate timeline.
- Never put secrets in search queries; queries go to the configured server.

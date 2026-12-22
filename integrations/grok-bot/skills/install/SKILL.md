---
name: memindex-install
description: >-
  Use this when setting up memindex on Grok Bot: local worker on your own
  provider (your Anthropic plan by default), optional host-login observer, or a
  remote server you run. No Cursor required.
---
# Install memindex on Grok Bot

Independent of Cursor. Grok Bot has no session-start / file-read / tool-use hooks.

## Local worker (default)

```
npx memindex install --ide grok-bot
```

Do **not** pass `--provider host` unless you want the loopback shim. With no `--provider`, memory runs on your Anthropic plan:

- Worker on `127.0.0.1:<port>` (default `38700 + uid%100`). Do not restart if healthy.
- Transcript watcher for each Grok Bot agent that writes `agent-transcripts/<id>/*.jsonl` files (`platformSource=grok-bot`). An agent that keeps its chats in `store.db` and writes no transcript files cannot be recorded: setup says so and installs no watch for it. Give that bot this standing instruction: search MemIndex before work, and call the `save_memory` tool when you finish.
- Observer: your Anthropic plan (`--provider claude`), or `--provider gemini` / `--provider openrouter` with your own API key
- MCP `session_start_context` at the start of a real task

No xAI key. No Claude CLI.

## Optional: local host-login observer

Explicit opt-in only. Not the user default.

```
npx memindex install --ide grok-bot --provider host
```

Loopback OpenAI-compatible shim on a **free** loopback port (not the worker port). Idle replies are `<skip_summary />`; finished units are one `<observation>`. This Grok login fulfills inbox jobs (skill host-observer).

## Remote worker / remote observer

Set plugin variable `MEMINDEX_MCP_TOKEN` and use MCP `memindex-remote`.

```
npx memindex install --ide grok-bot --runtime server --server-url https://YOUR_HOST
```

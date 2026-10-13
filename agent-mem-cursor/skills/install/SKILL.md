---
name: agent-mem-install
description: >-
  Use this when setting up agent-mem on Cursor: local or remote worker,
  local host-login observer or remote cmem.ai inference.
---
# Install agent-mem on Cursor

Independent of Grok Bot. Do not require the other IDE.

## Local worker (default)

```
npx agent-mem install --ide cursor
```

Starts the local worker. Hooks already ship with this plugin. MCP `agent-mem-local` talks to it.

Observer:

- Remote inference (typical): leave provider as openrouter / cmem.ai (`AGENT_MEM_OPENROUTER_BASE_URL=https://cmem.ai/api/inference/v1`)
- Local host-login: `--provider host` (loopback shim; never bind the worker port — on macOS the worker is often 38777, so the shim uses 38778)

## Remote worker

```
npx agent-mem install --ide cursor --runtime server --server-url https://YOUR_HOST
```

Set plugin variable `AGENT_MEM_MCP_TOKEN` for `agent-mem-remote` (`https://cmem.ai/api/mcp` or your server).

Never restart a healthy worker (RAM queue). No Claude CLI required for host/openrouter.

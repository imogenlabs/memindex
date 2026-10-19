---
name: memindex-install
description: >-
  Use this when setting up memindex on Cursor: local or remote worker,
  local host-login observer or your own provider key.
---
# Install memindex on Cursor

Independent of Grok Bot. Do not require the other IDE.

## Local worker (default)

```
npx memindex install --ide cursor
```

Starts the local worker. Hooks already ship with this plugin. MCP `memindex-local` talks to it.

Observer:

- Your own provider: `--provider claude` (your Anthropic plan), or `--provider gemini` / `--provider openrouter` with your own API key
- Local host-login: `--provider host` (loopback shim; never bind the worker port — on macOS the worker is often 38777, so the shim uses 38778)

## Remote worker

```
npx memindex install --ide cursor --runtime server --server-url https://YOUR_HOST
```

Set plugin variable `MEMINDEX_MCP_TOKEN` for `memindex-remote` (your own server's MCP URL).

Never restart a healthy worker (RAM queue). No Claude CLI required for host/openrouter.

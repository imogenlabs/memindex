---
name: mem-setup
description: >
  This skill should be used when the user asks to "set up memindex", "pair
  memindex", "connect memindex", "add my memindex key", or provides a server's
  API URL and key for Cowork. Configures the memindex-cowork plugin credentials.
metadata:
  version: "0.1.0"
---

# MemIndex Setup (Cowork pairing)

Configure this plugin with the user's server credentials so hooks can capture
and inject memory. Credentials are per-user configuration, never hardcoded
in plugin logic.

## What to collect

1. **Server API base URL** — the server that supports this plugin's hook API
2. **API key** — used as the bearer credential
3. **User id** — optional, if the server requires it

Both the API base URL and API key are required. Old device-sync pairing values
cannot configure this plugin.

## Secret handling

- Never echo the key back in conversation, put it in a shell argv, or log it.
- Move it only via file writes (Write/Edit tool) and file reads.

## Steps

1. Locate the installed plugin root. Update its `config.json`: set `apiBase`,
   `apiKey` and, if required, `userId`. Preserve other settings unless the user
   asks to change them. Project naming is automatic (`memindex_work_*`).
2. Cowork containers are ephemeral: edits to the installed copy last only for
   this session. To make pairing permanent, repackage the plugin directory as
   `<plugin-name>.plugin` and send it to the user to re-install. Explain why.
3. Verify without exposing the secret:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/memindex-hook.mjs" status
   ```

   Report the masked output. A `MISSING` key means the write did not land.
   A 404 on `/api/hooks/context` means the server lacks this plugin's hook API;
   search and injection can still use `/api/mcp` if that endpoint is supported.

## Alternate source

Environment variables override the plugin configuration: `MEMINDEX_API_BASE`,
`MEMINDEX_API_KEY` and optional `MEMINDEX_USER_ID`.

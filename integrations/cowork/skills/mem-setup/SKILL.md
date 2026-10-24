---
name: mem-setup
description: >
  Use when the user asks to set up, pair or connect MemIndex in Claude Cowork,
  or provides their MemIndex API key and hosted project ID.
metadata:
  version: "0.1.0"
---

# Connect MemIndex in Cowork

Collect the user's **MemIndex API key** and **project ID from their welcome
email**. Use `https://memindex.ai` unless they supply another MemIndex hosting
origin. The same project ID connects Cowork to memory from their coding agents.
Do not derive a project ID from a folder name.

Never echo the key, log it or put it in a command argument. Move it only through
file writes and reads. Never publish or commit a configured plugin package.

1. Locate the installed plugin root. Set `apiKey` and `projectId` in its
   `config.json`; set `apiBase` only to override the default hosting origin.
   Preserve other settings.
2. Explain that Cowork containers are temporary. To keep these settings, package
   the configured plugin privately as `<plugin-name>.plugin` and give it to the
   user to reinstall. Warn that the package contains their key.
3. Check the connection:

   ```sh
   node "${CLAUDE_PLUGIN_ROOT}/scripts/memindex-hook.mjs" status
   ```

   Status never displays the key. `MISSING` means an API key or project ID is
   absent. `HTTP 200` for `/v1/context` confirms the read connection; it does not
   prove that event writing or memory generation has completed. For 401 or 403,
   check the key's read/write permissions and its access to the supplied project.

Environment variables override plugin settings: `MEMINDEX_API_KEY`,
`MEMINDEX_PROJECT_ID`, and optional `MEMINDEX_API_BASE`. The plugin also reads
`apiKey`, `projectId` and `apiBase` from `~/.memindex/settings.json` when absent
from the environment and plugin configuration.

# memindex for Grok Bot

Install from the Grok Bot or Cursor plugin store as **memindex-grok-bot**. Does not install Cursor.

Grok Bot has no hooks. After install: `npx memindex install --ide grok-bot` for a local worker that runs memory on your Anthropic plan (or your own provider key). `--provider host` is an explicit local loopback-shim opt-in. Set `MEMINDEX_MCP_TOKEN` for remote MCP.

Some Grok Bots keep their chats where MemIndex cannot read them (a `store.db`, no transcript files). On those, setup installs no transcript watch and says so. Search works, and the bot saves notes with the `save_memory` tool.

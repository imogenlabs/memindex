# Warp

Warp can search notes that MemIndex has already recorded. This connection does not capture Warp conversations automatically.

Complete [Install](install.md), then run:

```bash
npx memindex@latest install --ide warp
```

The installer adds a local memory search connection to `~/.warp/mcp.json`. It keeps unrelated entries. It also writes a memory placeholder to `WARP.md` in the current project. That placeholder is not a recording mechanism.

If the `~/.warp` folder does not exist, the installer skips the settings file. Add the memory connection through Warp Drive instead. Use the command `npx` with arguments `-y memindex mcp`.

Restart Warp after installation. Keep the local MemIndex service available.

Ask a specific question about recorded work. For example: “Search MemIndex for our decision about the sign-in flow.” Name the project when you know it. The local `mem_search` tool finds relevant notes and retrieves their details.

To verify the connection, search for something you can already see in the MemIndex viewer. New work in Warp will not appear just because search is connected. Record that work through another supported agent or save an explicit note through the available memory tools.

If the tools do not appear after restarting, run `npx memindex doctor`. Check that the configured program and installed MemIndex files exist. See [Troubleshooting](troubleshooting.md).

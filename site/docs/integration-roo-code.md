# Roo Code

Roo Code can search notes that MemIndex has already recorded. This connection does not capture Roo Code conversations automatically.

Complete [Install](install.md), then run:

```bash
npx memindex@latest install --ide roo-code
```

The installer adds a local memory search connection to `.roo/mcp.json`. It keeps unrelated entries. It also writes a memory placeholder to `.roo/rules/memindex-context.md` in the current project. That placeholder is not a recording mechanism.

Run the installer from your project folder. Its search settings are project-specific.

Restart Roo Code after installation. Keep the local MemIndex service available.

Ask a specific question about recorded work. For example: “Search MemIndex for our decision about the sign-in flow.” Name the project when you know it. The local `mem_search` tool finds relevant notes and retrieves their details.

To verify the connection, search for something you can already see in the MemIndex viewer. New work in Roo Code will not appear just because search is connected. Record that work through another supported agent or save an explicit note through the available memory tools.

If the tools do not appear after restarting, run `npx memindex doctor`. Check that the configured program and installed MemIndex files exist. See [Troubleshooting](troubleshooting.md).

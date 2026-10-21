# Goose

Goose can search notes that MemIndex has already recorded. This connection does not capture Goose conversations automatically.

Complete [Install](install.md), then run:

```bash
npx memindex@latest install --ide goose
```

The installer adds a local memory search connection to `~/.config/goose/config.yaml`. It keeps unrelated entries.

Restart Goose after installation. Keep the local MemIndex service available.

Ask a specific question about recorded work. For example: “Search MemIndex for our decision about the sign-in flow.” Name the project when you know it. For local memory, the agent starts with `search`, checks nearby work with `timeline`, then reads selected notes with `get_observations`.

To verify the connection, search for something you can already see in the MemIndex viewer. New work in Goose will not appear just because search is connected. Record that work through another supported agent or save an explicit note through the available memory tools.

If the tools do not appear after restarting, run `npx memindex doctor`. Check that the configured program and installed MemIndex files exist. See [Troubleshooting](troubleshooting.md).

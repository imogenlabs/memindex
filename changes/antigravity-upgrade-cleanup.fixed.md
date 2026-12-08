Upgrading the Antigravity CLI integration now removes the old empty memory placeholder from `~/.agents/rules/memindex-context.md`, stops with an error instead of waiting forever if a stale skill-link lock cannot be cleared, and restores any MemIndex skill link that went missing during an interrupted update.

Antigravity CLI status now reports skills it cannot verify and continues showing the remaining skills and MCP registrations.

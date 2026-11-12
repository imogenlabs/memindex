---
name: import-chats
description: Use when the user says "import my chats", "bring in my Codex conversations", or wants saved Gemini or Claude Code chats remembered by MemIndex.
---

# Import saved chats

Use this for another coding agent's saved chats. Choose `codex`, `gemini` or `claude-code` for `--from`; the example uses Codex.

Always preview first:

```sh
npx memindex import chats --from codex --dry-run
```

Show the source folder, chats with new work, event counts, note writer and estimated cost. If cost is unavailable, say so. Nothing is sent in the dry run. Wait for the user to say yes to the import and cost, then repeat without `--dry-run`:

```sh
npx memindex import chats --from codex
```

Keep the same source and any chosen `--dir "folder"`, `--since "ISO time"` and `--until "ISO time"` filters. There is no `--yes` flag. Report what was sent and skipped; the note writer processes imported activity in the background.

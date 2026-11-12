---
name: pin
description: Use when the user says "pin this note", "keep this decision at session start", "unpin this", or wants a memory note first on the current branch.
---

# Pin or unpin a note

Use this to keep a note at the top of session start on the current branch. Resolve the note's numeric ID from search or the session-start panel; ask if the note is ambiguous. Show its ID, text, current branch and short reason before changing it. There is no dry run.

Prefer the MCP tools. Replace 123 and the reason with the chosen note and reason:

```text
pin_memory({"id": 123, "why": "Keep this decision visible"})
unpin_memory({"id": 123})
```

Call only the tool the user requested. Omitting branch and projectWide scopes the change to the current branch. Pins become project-wide when that branch merges.

If the tools are unavailable, run from the intended checkout:

```sh
npx memindex pin 123 --why "Keep this decision visible"
npx memindex unpin 123
```

Report whether the pin was added, already present or removed. If the current branch cannot be identified, ask which branch before changing a pin.

---
name: savings
description: Use when the user asks "what did memory save me", "show my token savings", or how many tokens and dollars MemIndex saved by project or day.
---

# Show memory savings

Show tokens and estimated dollars saved, with daily and project totals. State the period and project scope before running. These commands are read-only and have no dry-run flag.

For all projects over seven days:

```sh
npx memindex savings --days 7
```

For the current project:

```sh
npx memindex savings --days 7 --here
```

Use the requested day count. For a named project, use `--project "NAME"` instead of `--here`; add `--json` if structured output helps. Show totals, the day and project rows, unmeasured notes and the report's calculation explanation. Label dollars as an estimate, not a bill or a measured reduction in spending.

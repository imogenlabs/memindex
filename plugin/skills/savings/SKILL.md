---
name: savings
description: Use when the user asks "what did memory save me", "show my token savings", or wants estimated token and dollar savings by project or day.
---

# Show estimated memory savings

Show estimated token and dollar savings, with daily and project totals. Estimated savings assume that reading each note replaces repeating the work recorded for it. State the period and project scope before running. These commands are read-only and have no dry-run flag.

For all projects over seven days:

```sh
npx memindex savings --days 7
```

For the current project:

```sh
npx memindex savings --days 7 --here
```

Use the requested day count. For a named project, use `--project "NAME"` instead of `--here`; add `--json` if structured output helps. Show totals, the day and project rows, unmeasured notes, the assumption and the report's calculation explanation. Explain that notes are selected by creation date, reuse and avoided work are not measured, and capture, summarizing, retrieval and injected-context costs are excluded. Label all token and dollar savings as estimates. Dollar estimates use input-token prices; they are not bills or measured reductions in spending.

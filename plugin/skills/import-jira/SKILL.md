---
name: import-jira
description: Use when the user says "import my Jira", "bring Jira tickets into memory", or wants MemIndex to remember a Jira project's tickets.
---

# Import Jira tickets

Use this to bring Jira tickets into memory. Ask for the project key if it is missing; replace KEY below with that key.

Always preview first:

```sh
npx memindex import jira --project KEY --dry-run
```

Show the ticket counts (new, changed and unchanged), notes to write, sample note, destination and cost or hosting allowance. Wait for the user to say yes, then run:

```sh
npx memindex import jira --project KEY --yes
```

If the user chose `--limit N`, `--since YYYY-MM-DD` or `--jql "..."`, keep those exact filters in both runs. Use the configured Jira login; never print its token. Report saved, pending and failed counts.

---
name: import-jira
description: Use when the user says "import my Jira", "bring Jira tickets into memory", or wants MemIndex to remember a Jira project's tickets.
---

# Import Jira tickets

Use this to bring Jira tickets into memory. Ask for the project key if it is missing; replace KEY below with that key.

If the preview says the Jira login is missing or refused, help the user connect it first, in their own editor, never in this chat:

1. Make an Atlassian API token at https://id.atlassian.com/manage-profile/security/api-tokens.
2. Add `MEMINDEX_JIRA_BASE_URL` (their site, such as `https://yourteam.atlassian.net`), `MEMINDEX_JIRA_EMAIL` and `MEMINDEX_JIRA_API_TOKEN` to `~/.memindex/settings.json`, keeping what is there.
3. On Mac or Linux, run `chmod 600 ~/.memindex/settings.json`.

The project key is the letters before a ticket's number (`SHOP` in `SHOP-123`). Never ask for the token or show it. The guide is https://memindex.ai/docs/import-jira#connect-your-jira-first.

Always preview first:

```sh
npx memindex import jira --project KEY --dry-run
```

Show the ticket counts (new, changed and unchanged), notes to write, sample note, destination and cost or hosting allowance. Wait for the user to say yes, then run:

```sh
npx memindex import jira --project KEY --yes
```

If the user chose `--limit N`, `--since YYYY-MM-DD` or `--jql "..."`, keep those exact filters in both runs. Use the configured Jira login; never print its token. Report saved, pending and failed counts.

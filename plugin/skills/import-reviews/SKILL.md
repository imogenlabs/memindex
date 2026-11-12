---
name: import-reviews
description: Use when the user says "import my reviews", "remember PR review rulings", or wants settled GitHub pull request review decisions in memory.
---

# Import review rulings

Use this for settled GitHub PR review threads. Replace owner/name with the requested repository.

Always preview first:

```sh
npx memindex import reviews --repo owner/name --dry-run
```

Show the new, changed and unchanged rulings, notes to write, sample ruling, project, destination and cost or hosting allowance. Wait for the user to say yes, then run:

```sh
npx memindex import reviews --repo owner/name --yes
```

Keep any chosen `--limit N`, `--since YYYY-MM-DD` and `--project NAME` filters identical in both runs. Use the existing GitHub login without printing its token. Report saved, pending and failed counts; zero settled threads is a valid result.

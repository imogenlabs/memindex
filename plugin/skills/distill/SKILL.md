---
name: distill
description: Use when the user says "distill my memory", "turn my notes into rules", or wants CLAUDE.md rules from recurring decisions, fixes and procedures.
---

# Distill memory into rules

Run from the intended repository to propose rules and procedure skills from recurring notes. Preview first; this command writes nothing and has no `--dry-run` flag:

```sh
npx memindex distill
```

Show the numbered proposals, their source note IDs and the files each would change. Rules go into `CLAUDE.md` and an existing `AGENTS.md`; procedure skills go under `.claude/skills/`. Nothing is written until the user picks proposals.

Apply only the picked numbers. For item 1:

```sh
npx memindex distill --apply --only 1
```

Replace `1` with the selected numbers, comma-separated. Keep any `--project NAME` or `--min-notes N` options identical to the preview. Report the actual file changes and any skipped proposals.

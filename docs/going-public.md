# Before this repository goes public

Checklist for the day `imogenlabs/memindex` changes from private to public.
Do it in order; none of it can be undone once the history is public.

## 1. Scrub what moved to the private repo (AMEM-42)

The paid hosting layer lives in the private repository `imogenlabs/memindex-cloud`,
not here. It used to live here (added in AMEM-14, removed in AMEM-42), so the
history before the removal still holds it. Rewrite history on a fresh clone
(never the working copy):

```sh
git clone --mirror git@github.com:imogenlabs/memindex.git memindex-scrub.git
cd memindex-scrub.git
git filter-repo \
  --path src/server/hosting \
  --path tests/server/hosting \
  --path docs/hosting-billing.md \
  --invert-paths
```

Two files that stay in the repo carried hosting lines in their history:

- `src/storage/postgres/schema.ts` held the `hosting_accounts` and
  `hosting_deliveries` tables and a trigger on `api_keys`.
- `src/server/runtime/ServerService.ts` held the webhook and sweeper wiring.
- `tests/server/tenant-isolation.test.ts` held the webhook and account-delete cases.

Either accept those old lines in history, or remove them with
`git filter-repo --replace-text` before pushing. Then check:

```sh
git log --all --oneline -- src/server/hosting tests/server/hosting docs/hosting-billing.md   # prints nothing
git grep -il "lemonsqueezy" $(git rev-list --all) | head                                       # prints nothing you mind
```

The built bundle `plugin/scripts/server-service.cjs` (and its `.map`) was
committed with the hosting code inside it in AMEM-14. Every commit between
AMEM-14 and AMEM-42 that touches those two files carries it, so they need the
same rewrite, or a squash of that range.

Force-push the rewritten history only to a new, empty repository, then make
that repository public. Do not rewrite the private original in place.

## 2. Everything else

Keep the rest of the pre-public checks here too (secret scan, licence headers,
private hostnames in docs). This file starts with the one that is already known.

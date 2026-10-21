# Repository layout decisions

The [repository map](../README.md#repository-map) explains every tracked root
entry and every agent package under `integrations/`. The public product remembers
what an agent did. The website is maintained separately in the private
`imogenlabs/memindex-cloud` repository.

## Runtime and distribution

`src/` contains the worker, server, CLI, viewer and agent adapters. `plugin/`
contains the main plugin's hooks, built scripts, viewer and memory modes.
Agent packages already live under `integrations/`; this cleanup does not move them.
Pi's source is under `src/integrations/`; `integrations/pi/` carries the required
attribution. Inherited code retains its license and notices.

`package.json`, `scripts/build-hooks.js`, `scripts/sync-plugin-manifests.js` and
`tests/infrastructure/plugin-distribution.test.ts` define and verify packaging.
`docs/` holds architecture and operating guides, public documentation sources,
reference material and pricing datasets. `docker/` holds container build inputs
and test overlays; the main stack remains `docker-compose.yml` in the root.
The transcript watcher example and receipt-join guide live in `docs/`.

## Removed material

The website and its build and publishing workflow are removed from this
repository (AMEM-131). Public documentation sources remain in `docs/public/`.

The inherited Vercel installer deployment and its root `install/` assets are
removed (AMEM-121). Installation uses the published npm package; the OpenClaw
installer remains under `integrations/openclaw/`.

The inherited planning folders, email-corpus processor, legacy Cursor shell
scripts, upstream issue and pull request records, specialist email/law/token modes,
and root screenshots and lane report were parked byte for byte in the private
archive `memindex-cloud/parked/memindex-public-2026-10-19/` before removal here.
The current Cursor installer and integration remain; the public Cursor guide
explains their hook coverage and context refresh behavior in our own words.
`CHANGELOG.md` begins with the first MemIndex release line.

Telegram notification delivery and the Grok Bot notification webhook are removed
from the worker, providers and settings. Capture, summary storage, search and
Grok Bot memory capture/context integration remain. The old notification ledger
schema is inert and retained so existing databases are not destructively changed.

## Generated context and root guard

Generated `WARP.md`, `.agent/rules/` and `.windsurf/rules/` snapshots are ignored.
Context writers refuse to write managed memory into a MemIndex source repository,
including nested paths and symlink aliases. They still work in consumer projects.
Maintainer-written `AGENTS.md` and `CLAUDE.md` remain source documentation.

CI runs `scripts/check-repository-root.cjs`. Every root file and folder must have
an explanation in the README; images, lane reports and generated context are
rejected even if explained. Its self-test and repository-hygiene test plant a
screenshot and unexplained folder and require failure.

## Skill copy provenance and drift

The five trees are `plugin/skills/`, `integrations/cowork/skills/`,
`integrations/cursor/skills/`, `integrations/grok-bot/skills/` and
`integrations/openclaw/skills/`. These are hand-maintained copies, not generated
by the build. The build copies only the onboarding explainer into the main skill;
it does not generate or synchronize the skill trees.

`scripts/check-skill-copies.cjs` compares every copied skill that also exists in
`plugin/skills/`, including helper files, byte for byte. Host-only skills remain
host-owned. Three host-specific `mem-search` instructions deliberately differ;
`scripts/skill-copy-overrides.json` records the reason and hashes of both the
source and adaptation. Changing either side requires reconciling that exception.
CI checks drift, and tests prove changed, missing and extra shared files fail.

## Verification and scope

`tests/`, `vitest/`, `fixtures/` and `evals/` support automated checks. Historical
Read-gate evaluation cases do not describe the current pass-through Read hook.
Local verification for this ticket is explicitly authorized in this worktree,
with a disposable HOME, caches and temporary directories and an OS write/delete
guard. It does not use installed plugin files or live memory data.

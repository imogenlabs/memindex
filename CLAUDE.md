# MemIndex

> ## ▶ START HERE — CURRENT STATE (2026-10-20, inherited GitHub automation removed)
>
> **GitHub automation (AMEM-122):** only the CI, Site, npm release and Windows workflows remain.
> Upstream issue bots, issue templates and the generated Copilot context snapshot are removed.
> Copilot installer support for context files in consumer projects is unchanged.
>
> **Installer deployment (AMEM-121):** the inherited Vercel workflow and root `install/`
> assets are removed. Installation uses the published npm package; the OpenClaw installer
> remains under `integrations/openclaw/`. No Vercel project or token is needed.
>
> **Repository removals (AMEM-93):** parked planning, legacy Cursor scripts, email processing,
> specialist non-memory modes, notification delivery and root artifacts are removed.
> Agent packages remain under `integrations/`; `site/` stays. The README and
> `docs/repository-layout.md` explain the final tree. CI guards root entries and
> hand-maintained skill copies; context writers refuse generated snapshots in this source repo.
> AMEM-93 authorizes its local tests, full shards, typecheck, build and preflight in this worktree
> with isolated HOME/caches/temp paths and an OS guard against external writes and deletes.
>
> **Codex subagents:** fresh subagents receive the memory timeline through `SubagentStart`.
> Confirmed forks keep their inherited context; missing or unreadable rollout metadata falls back to injection.
> Review and trust changed hooks in interactive Codex after updating. AMEM-113 explicitly authorizes
> related local tests, the full suite, typecheck, build and preflight in its worktree; the general local-test ban remains.
>
> **Search guidance:** worker recall starts with `search`, checks surrounding records with `timeline`, then fetches
> selected IDs with `get_observations`. The agent chooses relevance; `mem_search` guided mode remains optional and
> automatic mode is a title-word heuristic for quick checks. Server and legacy `server-beta` recall starts with
> `observation_search`, then uses `observation_context` with a focused query and limit on the selected server project.
> Native-memory interception retains its automatic supplementation; deliberate recall uses the runtime's search tools.
> Worker MCP search, timeline and observation details expand the checkout's current project to its older keys;
> timeline anchors and surrounding context keep that scope, including platform filters.
> AMEM-110 merge verification explicitly authorizes related local tests, the full suite, typecheck, local build
> and preflight in this worktree only. Verification uses a disposable HOME, caches and temporary directories here,
> with an OS guard against external writes and deletes. The authorization does not permit touching live memory stores.
>
> **Before compaction:** Claude Code's manual and automatic PreCompact hooks synchronously spool the
> current assistant turn through the existing summarize path. In worker runtime the hook then waits up to
> 90 seconds for that captured turn's handoff and storage confirmation (or an explicit skip), before returning.
> Stop and PreCompact share the transcript turn identity; handoff and completion markers survive spool removal
> and worker restarts for the seven-day retry window, so unchanged turns do not request another summary.
> Retained captures retry during the wait. An unconfirmed handoff never reports success, even with an empty buffer.
> Completion follows only the captured message: older parked or pending summaries do not block it.
> Tracking survives parking and operator-approved resends; parking alone never confirms completion.
> Discarded observer replies and observation-only storage never confirm a summary; only summary storage or an explicit skip does.
> A worker outage or deadline lets compaction continue; queued capture remains in the normal pipeline.
> Endless Mode only renders the transcript/stored rows and never generates a second summary.
> The normal compact SessionStart fallback prefers live context over a pre-compaction cache, keeping the
> cache for outages. The installer checks that the copied plugin has a synchronous summary hook.
> AMEM-105 merge verification explicitly authorizes related tests, the full suite, typecheck, build and preflight in this worktree;
> temporary test data stays inside it and no live worker is started.
>
> **Hermes config encoding:** edits preserve a leading UTF-8 BOM and existing line endings, including restoring
> a BOM-only file after uninstall. Indented root keys are refused, including after YAML directives and `---`.
> Regression tests: `tests/hermes-config-yaml-bom.test.ts`. AMEM-112 merge verification explicitly authorizes
> the related tests, full suite, typecheck, local build and `/Volumes/Workspace/_tools/preflight.sh` in this worktree.
>
> **DeepSeek Harness:** the plugin source, tool schemas, worker client and transcript mapping are independently rewritten.
> Recall keeps all five tools; automatic capture stays with the transcript watcher. Historical legal notices are retained
> pending parking in the private archive. AMEM-95 authorizes its related tests, typecheck, local build and preflight.
>
> **Hermes:** recall strips protected sections before either transport and skips prompts with no public query.
> Config edits preserve header comments (including empty mappings) and insert missing blocks before YAML `...`.
> Installation and plugin placement default to `%LOCALAPPDATA%\hermes` on Windows, with an explicit `HERMES_HOME`
> taking precedence. AMEM-103 explicitly authorizes the Hermes installer/Python tests, typecheck and local build;
> the general local-test ban remains for other suites.
>
> **Recognisable server keys:** new hosted/server API keys begin with `mi_`; existing `cmem_` and `cm_`
> keys keep working without rotation. Auto-redaction recognises both current and legacy key formats.
> SQLite keeps salted scrypt hashes for new keys and accepts legacy SHA-256 hashes; Postgres retains SHA-256.
>
> **Launch site (AMEM-55):** `site/` presents the shipped memory features and all 18 installer targets,
> separating recording from MCP search, with Pi compatibility and Gemini's provider role explicit.
> Marketing copy uses paid hosting and a 30-day trial; it makes no public-source or fixed-sync promise.
> The site tests compare the agent catalog with the installer and check prerendered features and copy.
> Site-only typecheck, build, tests and preview were explicitly authorized; no memory worker is involved.
> Claim evidence and launch review checklist: `site/LAUNCH-CHECKLIST.md`.
>
> **Local worker write authorization:** every unsafe HTTP method now requires the per-install
> `worker-secret` (random 256-bit value, owner-only file in the data directory) and same-origin
> browser requests (including explicitly configured HTTPS viewer origins behind HTTP proxies).
> Native clients initialize a missing secret before HTTP, preserving first-start retries and offline imports.
> Hooks, CLI, adapters and viewer writes send it. Reads retain their access rules.
> Viewer launch links carry authorization in a fragment; open HTTP reads never return it.
> npm installer links work before the first worker start, including skipped autostart, and print without hard wrapping.
> OpenClaw links reuse the secret in the worker's resolved data directory; unavailable secrets prompt a worker start and installer rerun.
> OpenClaw capture expands Windows home-relative paths; Hermes honors all three data-directory environment prefixes in worker order.
> Screenpipe saves read the resolved installation secret; browser settings fixtures exercise authorized links.
> Allowed browser origins can preflight the required secret header.
> This protects HTTP access, not against programs running as the same OS user or root.
> Targeted verification: `npm run test:worker-auth`; details and route inventory: `docs/local-worker-security.md`.
>
> **Reads stay native:** file history is supplementary context only. The Read hook never denies a call or
> rewrites its offset/limit. Added context is capped at 8,000 characters; a shared three-second deadline covers
> memory search and file history, with errors/timeouts returning a no-op. Late lookups cannot claim unseen
> history. Timeline claims never wait on SQLite locks, including connection setup; contention skips
> supplementary history without consuming its claim. Timelines that cannot fit the cap remain unclaimed for a
> later Read. The old
> `MEMINDEX_FILE_READ_GATE_ENABLED` key is ignored and its viewer toggle is removed.
> Bun regressions: `tests/hooks/read-pass-through.test.ts` runs in the normal CI shards alongside the handler suite.
> The focused tests and typecheck were explicitly authorized for this worktree; the general local-test ban remains.
>
> **Documentation stays with the site:** `site/docs/` holds 29 public Markdown pages and their manifest, including the complete Settings reference.
> The marketing site's static build prerenders them at `/docs`, with full-text search, agent-specific setup,
> light/dark diagrams, page metadata and sitemap entries. Editorial records remain outside the public source.
> The indexability gate checks every expected doc and its article text; `site/README.md` explains the checks.
>
> **One hosting path:** the inherited multi-device hub, API and worker client are removed. Hosting uses the
> server runtime. Old `MEMINDEX_CLOUD_SYNC_*` settings and environment variables are ignored; regressions verify
> worker readiness and local capture with those keys still present. Existing database contents are kept, including
> inert legacy tables and row provenance fields. Chroma, hosted-server and Team behavior are unchanged.
>
> **CI calibration and test isolation:** AMEM-93 completed all four file partitions; shard 4 required
> per-file isolation after a context-writer stall, now fixed. The 949 affected tests pass; broader
> process, adoption, installer and browser fixtures remain red. Counts, recalibrated floors and
> verification limits are in `docs/ci.md`; Linux CI must validate the normal shard commands.
> SQLite, installer and Chroma SSL fixtures keep temporary data in their owned directories.
> Fresh-install process tests use a private directory,
> preserving the shared run's settings and logs. CLI data tests reset cached endpoints when switching fixtures.
> Hook tests prove the handler returns before its worker nudge settles; disk flush time is not an HTTP wait.
>
> **CLI data safety:** `tests/npx-cli/data-*.test.ts` executes the real command line against disposable homes and
> data directories, checking imports, exports, search, cleanup, transcript replay, note ingestion, project merges
> and integration settings. Source-handler tests measure CLI lines too; subprocess coverage is not counted by Bun's
> parent report. Failed project merges now print the error and exit nonzero after rolling back. Calibration and
> isolation details: `docs/coverage-gate.md`.
>
> **Team server tests:** the route tables exercise real HTTP handlers and PostgreSQL with isolated schemas.
> Cross-team probes include a member's team-wide key; missing credentials require 401 and invalid credentials 403.
> Each allowed role gets fresh data and must succeed, including the project-scoped legacy session routes.
> Invalid member, invite, key, session, event, memory and query bodies must return 400 without changing stored data.
> See `docs/coverage-gate.md` for the test files and isolated verification procedure.
>
> **Import source safety:** the importer copies the source database and durable journals into a private temp folder
> before SQLite opens them. The v66 import fixture is built in memory and serialized to disk: closing a file-backed
> fixture can defer its WAL checkpoint until GC and invalidate a later source fingerprint. The import regression
> checks the database, WAL and SHM bytes after preview, import and repeat import, with both a live writer and a
> detached source that has no SQLite connections.
>
> **15 Oct: a test run deleted Michael's live `~/.memindex`** (AMEM-43, MISTAKES.md). `bun test tests` run from
> memindex-cloud also picked up `vendor/memindex/tests`, without this repo's preload, and
> `process-manager.test.ts` removed the real data folder. Restored from `~/.claude-mem`; ~30 h of MemIndex-only notes
> were lost. Since then: **no tests, dev workers or dev builds on Michael's Mac — tests run in CI.** Tests may delete
> only inside a temp dir or what the run created (`tests/preload.ts` refuses everything else, in-process, in child
> processes and through Bun's APIs); product and script code removes trees only through `removeTree`
> (`src/shared/safe-remove.ts`, CommonJS twin `scripts/safe-remove.cjs`), and `tests/shared/safe-remove.test.ts` fails the
> build on any other recursive delete. Backups of both memory stores and the transcripts: `/Volumes/Workspace/memory-backups/`
> and Google Drive `backups/claude-memory`, `appbackups/claude-memory`.
>
> We took over claude-mem (upstream thedotmack/claude-mem) because upstream releases kept breaking our sessions.
> This repo is that code, run by us as **MemIndex** (memindex.ai). Jira project **AMEM**, board 558, epic **AMEM-1**.
> **Imported:** claude-mem v13.37.0. **Renamed twice:** to "Agent Mem" on 13 Oct, then to the final name **MemIndex** on
> 14 Oct (AMEM-27). The code, plugin, marketplace, data folder (`~/.memindex`, database `memindex.db`) and ports
> (worker 38777, server 38877) now say MemIndex. Settings and environment variables are `MEMINDEX_*`; the older
> `AGENT_MEM_*` and then upstream's `CLAUDE_MEM_*` names still work as fallbacks, in that order (`src/shared/env-compat.ts`).
> **Switched 14 Oct (AMEM-4): Michael's Mac mini runs MemIndex** in Claude Code (`memindex@memindex`, marketplace
> `~/.claude/plugins/marketplaces/memindex`) and Codex (`memindex@memindex-local`), data in `~/.memindex`, worker on port
> 38701 (38700 + uid offset). Upstream claude-mem is **disabled, not removed**; `~/.claude-mem/` is kept untouched as the way
> back (flip the two plugins back in `~/.claude/settings.json` and `~/.codex/config.toml`).
> GitHub `imogenlabs/memindex` (private; was `smashingtags/agent-mem`, renamed and moved into the org 14 Oct), mirrored to Forgejo `michael/memindex` every 8 hours.
> **Releases (AMEM-51):** strangers install the built `memindex` package from the public npm registry; the source stays
> private. A `vX.Y.Z` tag runs `.github/workflows/npm-publish.yml` (self-hosted): build, release gate on the packed
> tarball, install-and-boot proof in a throwaway HOME, then `npm publish` with the `NPM_TOKEN` secret (granular, 90-day
> cap, re-issue before it lapses). `integrations/openclaw/install.sh` and `npx memindex install` both read that release; Claude Code
> gets a `directory` marketplace, so nothing a user runs pulls from GitHub. Updates: `npx memindex@latest update`.

## Do not break the memory you are running on

- **`npm run build-and-sync` updates the memory you are running on.** It copies this build into
  `~/.claude/plugins/marketplaces/memindex/` and the plugin cache, then restarts the worker. Run it only from a merged,
  tested `main`, and only when no other session is mid-write.
- **Never edit the installed plugin's files or hooks to "fix" it.** On 2026-10-13 a hook that rewrote claude-mem's
  `hooks.json` timeouts on every start caused the "timed out after 3s" failures (MISTAKES.md). Fix the cause here, ship it.
- Never touch `~/.memindex/` (the live database and vector store) or `~/.claude-mem/` (the way back) from a test, and
  never run the suite on Michael's Mac at all. Tests use their own temp data folder; the preload refuses writes into the
  real folder and refuses any delete outside a temp dir or what the run created. Run tests from this repo's root only:
  the preload is loaded by this repo's `bunfig.toml`, and a run from another folder (memindex-cloud's `vendor/`) once
  skipped it and deleted the real folder (AMEM-43).
- Remove a folder tree only with `removeTree(target, within)` from `src/shared/safe-remove.ts` (scripts:
  `scripts/safe-remove.cjs`). It refuses home, root, every memory data folder and anything outside `within`.

## Build and test

```bash
npm install
npm run typecheck      # tsc for the worker and the viewer; this is the type gate
npm run build          # writes plugin/ in this repo only
npm test               # bun test tests
```

Narrower suites: `npm run test:sqlite`, `test:agents`, `test:search`, `test:context`, `test:infra`, `test:server`.
Needs Node 20+, Bun and uv.

## CI

Every Linux job in `.github/workflows/` runs on our own runners, never GitHub-hosted ones, and never on the gitrunners:
gitrunner1-6 are LXCs on testprox, a 31 GB host whose VMs are configured for 46 GB, and on 17 Oct it kept running out of
memory and shutting runners down mid-job. Jobs name `t320` (eightly-ci-1..6 on the T320s; the docker-build jobs and the
small workflows) or `r730xd` (r730xd-ci-1..4, 32 GB each; the test shards). Since AMEM-73 (17 Oct):

- **`typecheck · build · bundle-size`** (20 min limit): committed-bundle checks, typecheck, build with the size
  guardrails, "plugin/ matches a fresh build", the openclaw suite and the Hermes Python tests.
- **`test suite (shard N/4)`** (25 min limit each): the bun suite, `bun test tests --shard=N/4 --timeout 30000`, four
  jobs in parallel on the `r730xd` runners only. Each shard compiles the tree-sitter grammars its tests use, and the
  large ones (kotlin, swift, haskell) need up to ~2.4 GB each; several shards doing that at once on the gitrunner
  LXCs ran the testprox host out of memory on 17 Oct. Before the split it ran inside the build job in one process: 15-18 min of a 17-25 min job, and
  10 of 57 runs on 16-17 Oct were killed at the 25 min limit with no test failing.
- The service jobs cover postgres, chroma round-trip, clean-room and server-runtime e2e (45 min limit).
- **`coverage floor gate`** (AMEM-81): the shards and the build job write line coverage (Python too, for
  `integrations/hermes/memindex`); this job reads it and fails if overall, any area or Python falls under its floor. Floors live
  only in `scripts/coverage-check.cjs`, 2-3 points under the measured numbers, and only go up. The build job also runs
  the feature map (`scripts/feature-map.cjs`): every route, CLI command, hook, MCP tool, installer and setting, read
  from the code; a new one no test names fails, and `scripts/feature-map-allowlist.json` may only shrink. Both scripts
  read files only and have `--self-test`. Explained in `docs/coverage-gate.md`.

A green exit code alone does not prove a run: `process.exit(0)` inside the bun test process ends the run with exit 0
(PR #51 went green after 5,564 of ~9,000 tests). So `tests/preload.ts` makes `process.exit` throw in the test process
(stub it with `spyOn(process, 'exit')` where a test checks exit handling), and each shard then requires bun's own
"Ran N tests across M files" summary with at least `min_tests` tests (set in the shard matrix in `ci.yml`, 5% under the
measured count; recalibrate after intentional test removal or shard reshuffling). `workflow_dispatch` lets a run be started by hand.

Timing in tests: wait on the real event (a child exiting, a page reporting, a tailer reaching the end of the file), and
keep a fixed timer only as a hang guard sized for a busy runner, with the reason written next to it. Chrome-driven tests
use `tests/helpers/browser-wait.ts`, which also fails at once if Chrome exits. Never delete or skip a test to go green.

## Commands that change what memory holds

- `memindex transcript import [--since <ISO>] [--until <ISO>] [--project-dir <folder>] [--dry-run]` — replays Claude Code
  transcripts (`~/.claude/projects/*/<session>.jsonl` and their `subagents/`) through the live hook path: prompts to
  session init, tool uses and turn ends to the hook spool. It asks the worker what it already holds first
  (`/api/prompts`, `/api/tool-uses`) and keeps a per-session ledger in `state/transcript-import/`, so a re-run sends
  nothing new. Worker runtime only. Preview with `--dry-run` first. Docs:
  `docs/public/usage/transcript-import.mdx`.
- `memindex import [--from <folder or file>] [--dry-run]` — copies the memory of the plugin MemIndex grew from
  (`~/.claude-mem/claude-mem.db`, schema v4 to v66, read by column names from a scratch copy, never opened in place) or a
  MemIndex export file (`memindex-export` JSON Lines, format version 1) into MemIndex. Backs up `memindex.db` to
  `backups/` before the first write; re-runs add nothing. Runs in the worker when it is up (POST
  `/api/memory/import-existing`, then a Chroma backfill), else in the CLI. The installer offers it once
  (`state/existing-memory-import-offer.json`). Code: `src/services/import/`. Docs: `docs/public/usage/import.mdx`.
  User-facing words never name the other product.
- `memindex export [--project <name>] [--out <file>]` — writes all of MemIndex's memory (or one project's) as a
  MemIndex export file, the format `import` reads, so it round-trips. Query-only read in one transaction; written to
  `<out>.partial` and renamed when whole; never overwrites. The viewer's Export button uses GET `/api/export`; a
  server-runtime machine saves the server's GET `/v1/export` (permission `memory.export`, every role) and checks the
  header's row counts. Code: `src/services/import/memory-export.ts`, `export-command.ts`,
  `src/server/services/HostedMemoryExport.ts`. Docs: `docs/public/usage/export.mdx`.
- `memindex memory ingest [--dry-run]` — stores Claude Code's auto-memory files as observations
  (`docs/public/usage/memory-ingest.mdx`).
- `memindex project merge <from> <into> [--dry-run]` — folds one project's memory into another.

## Endless Mode (AMEM-74)

After Claude Code compacts a session, or resumes one that was compacted, the SessionStart context hook asks the worker
(POST `/api/sessions/render-bottle`, `wait: true`) to write the session's record to `<data dir>/bottles/<session>.md`
and injects a short pointer telling Claude to read it and continue. The record is a pure render
(`src/services/endless/BottleRenderer.ts`) of the transcript's messages word for word plus one line per observation;
with the transcript gone it is rebuilt from stored prompts, observations and summaries (summaries only as quoted
"generated" blocks). Any failure falls through to the usual SessionStart path. A never-compacted resume still adds
nothing (prompt cache). `/clear` moves the record to `bottles/archive/` from SessionEnd (reason `clear`). Worker
runtime and Claude Code only. Setting `MEMINDEX_ENDLESS_MODE_ENABLED` (default on). Docs:
`docs/public/usage/endless-mode.mdx`.

## Where things are

- Source: `src/`. Worker service: `src/services/worker-service.ts`.
- Built plugin: `plugin/` (hooks, scripts, skills, `.claude-plugin`).
- Other agent adapters: `.codex-plugin/`, `integrations/cursor/`, `integrations/openclaw/`, `integrations/pi/`, `integrations/omp/`, `integrations/dsh/`.
- Docs: `docs/` (architecture: `docs/architecture-overview.md`, hooks: `docs/native-harness-integrations.md`).
- `CHANGELOG.md` records the MemIndex release line only.

## Rules for this repo

- Ticket first: every change has an AMEM story in the running sprint. Branch `AMEM-N-slug`, commit `AMEM-N: subject`.
- Integration branch is `main`. Push a branch, open a PR, merge on green.
- Upstream code we keep keeps its Apache 2.0 notice (`NOTICE`). Never remove it.
- Customer-facing words follow the README: plain English, no internal names, no version numbers.
- Agent work rules (batching, local review before push, one GitHub round): `/Volumes/Workspace/_tools/AGENT-RULES.md`.
- **Never make this repo public with its current git history (AMEM-80).** The inherited `plans/` folder, `.agent-jobs/`
  and `posthog-self-driving-report.md` were removed from the tree, but every past commit still holds them, including a
  hackathon scorecard that names real developers. Rewrite the history first (for example `git filter-repo --path plans
  --invert-paths`, and the same for the other two), or publish from a fresh history. A private copy is kept outside the
  repo in `/Volumes/Workspace/memindex-research/inherited-plans/`.

<!-- CANON:BEGIN — generated from deploy-pipeline/canon/ by tools/gen-agent-md.py. Do not edit between these markers; edit canon/*.md instead. -->

> The following section is generated. Source: `deploy-pipeline/canon/`. Do not hand-edit.

# SDLC — Agent Operating Rules

Ground truth for how work gets done in this tenant. Full references live in `confluence-export/ENGOPS/` (Operating Manual, Ticket Authoring Contract, DoR/DoD, Story Authoring, Operator Runbook).

## The gate (before any code)
When work is described — feature, bugfix, refactor, anything touching code — the FIRST action is Jira, not code:
1. Find or create the Epic.
2. Ensure an active sprint exists. If none is running, create a single-day one (start today, end today; name `PROJECT YYYY-MM-DD <topic>`, ≤30 chars) and do not start it yet. If one IS running, use it — adding work to the running sprint is the normal flow. Never start a second while one is in progress.
3. Create the Story with the full template (below). Apply Story Points (leaf-only).
4. Move the issue INTO the sprint. If the sprint has not started, do it before starting — issues added after a sprint starts are flagged as unplanned scope. If a sprint is already running, put the work in it; that is the normal flow and the alternative is starting work outside a sprint, which is not allowed.
5. Start the sprint. Transition the issue to In Progress.
6. Create a branch `KEY-short-slug`. Only now write code.

## Sprint lifecycle

Corrected 2026-08-28 (EOS-1585) after enforcement hooks encoded a stricter reading than the
real rule and left no legal way to work a ticket. Michael's own words:

> "You **can** create multiple sprints at one time. If the work isn't completed in that sprint,
> that sprint should still complete. That work should be brought into a new sprint, and that
> sprint should **not be started yet** until you're ready to work it. It's fine to have multiple
> sprints ready, but it's only fine to have **one in progress** at a time."

- **Single-day sprints** (start = end = today).
- **No work starts that is not in a sprint.** In Progress requires an active sprint.
- **Putting work into the running sprint is the normal flow**, not an intrusion. It is audited,
  not blocked.
- At the end of the day, whatever did not finish is **moved out into a NEW sprint**, and the old
  sprint **still completes**. A sprint ending with unfinished work is the cycle working.
- The new sprint stays **unstarted** until you are ready to work it. Put the carried-over work in
  before starting it.
- **Create** as many sprints as useful; **start** only one. Seven sprints running at once, each
  half done, is the failure this rule exists to prevent — not the existence of future sprints.
- **Closing a sprint is Michael's**, and a sprint can only close once nothing incomplete remains
  in it.
- Agent transitions to **QA (51) only**, then stops. Michael verifies → QA Passed (61) → resolution → Done (41).
- Agent never self-transitions to QA Passed or Done unless Michael explicitly directs it.

## Documentation moves with the work (enforced)
Michael, 2026-08-26: *"bake in a rule after every sprint all documentation is updated"* — said
right after *"stale CLAUDE.md, READMEs, docs.mjashley.com, INFRASTRUCTURE.md keep costing us
because you let them go stale by doing work and not updating them."*

A doc that says "latest release vX" was TRUE when it was written. Nothing breaks when it stops
being true, nobody gets an error, and the next person reads it and believes it. Rot with no
symptom is the same shape as a guard that can never fire.

**Before a ticket goes to QA, update what the work made untrue:**
- the project `CLAUDE.md` START HERE block — it says to replace it, so replace it
- `README.md` "Current Version" and any "latest release" claim
- runbooks whose steps the work changed
- `deploy-pipeline/INFRASTRUCTURE.md` when hosts, IPs, versions or roles moved
- the wiki source when a documented procedure changed

**In `deploy-pipeline`, a documentation change lands on `main` in the same turn it is made
(Michael, 2026-09-16, INFRA-242: "when I tell you to update the infrastructure.md, I expect it to be
updated, pushed, and read the next time I open a Claude Code instance").** Edit, commit,
`git push origin main`, then `git fetch && git log -1 origin/main` to prove it landed. There is no
docs PR queue: on 2026-09-16 seven doc PRs had sat 13 days while newer sessions rewrote the same file
through fresh PRs, the runner layout that failed that day existed only in a conflicting PR, and README
named v2.3.24 as the newest tag when v2.3.51 was. A PR in that repo is only for a canon RULE change,
and the agent merges it the same turn once the repo's checks pass. Before ending any session that
touched a box, a release or a runner: grep `README.md` and `INFRASTRUCTURE.md` for the release name and
every host touched, fix what is now false, push. If a doc PR already exists for the same file, rebase or
close it in the same turn; never open a second PR on the same file. INFRA-242 adds the freshness gate
that fails the repo when either file names a release that is not the newest tag.

**Enforced, not merely written down.** `~/.claude/hooks/docs-updated-gate.py` blocks the QA
transition (id 51) when the repos touched during the window carry commits but no documentation
commit. It fires on the QA transition rather than on sprint close because `sprint-gate.sh` already
refuses sprint close outright — a hook there would be inert by construction, which is the exact
failure it exists to prevent.

It matches the id on every route: keen, twg, a python or bash heredoc, and curl in either quoting
form. That last one is not a detail. Until 2026-08-28 (EOS-1536) the gate matched only the tidy
single-quoted payload, and one written inside double quotes — which is how the agent actually
writes it — reaches the shell with the inner quotes backslash-escaped. The gate saw the endpoint,
missed the id, and returned green: **it had never once been able to fire on the common route**, and
`INFRASTRUCTURE.md` spent that time claiming a superseded release was current. The fix is to
unescape a copy of the command before matching, so the meaning is checked rather than the quoting.
`done-evidence-gate.py`, `jira-dor-gate.py` and `one-active-sprint-gate.py` carried the same hole;
all four now normalise first.

Two rules for any gate written here follow from that: a guard that cannot fire is
indistinguishable from a guard with nothing to report, so **fire every new gate against the broken
case before keeping it** — and match the ACTION, never one spelling of it.

In `eightly-os`, `scripts/check-doc-freshness.py` runs in CI and fails when a doc names a release
that is not the newest tag, or carries a "current state" block older than that tag. A record that
is SUPPOSED to age — an audit, a post-mortem, a handoff — opts out at the site with
`<!-- doc-freshness: historical -->`.

Do not phrase a claim as current when the checker cannot see it. What a remote box is running is
not knowable from a repo, so say how to ask the box instead of writing a version down once.

## Story description template (DoR rejects missing headers)
`## User Story` · `## Context` · `## Acceptance Criteria` (≥1 `- [ ]` item) · `## Out of Scope` · `## Dependencies` · `## Test Plan`

## Story Points — leaf-only rule
Points live on leaves, never on both parent and children. Atomic Story: points on the Story. Composite Story (with Sub-tasks): Story empty, points on every Sub-task. Epic: always empty. Linear scale: 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 5, 8.

## Transition gates
- Backlog → Selected for Dev: DoR (AC headers, points placement, Epic Link, Assignee, ≥1 label).
- In Progress → QA: completion comment + commit SHA; CI green.
- QA → QA Passed: QA checklist (fail → Flopped).
- QA Passed → Done: docs updated, rollback path documented. The Done transition shows the Resolve Issue Screen, so set the **resolution** when closing (a validator blocks Done without one).

## Completion comment (before QA)
What changed (1–3 bullets) · AC checklist (checked) · evidence (screenshots/curl) · deploy SHA · rollback command.

## Branch & commit conventions
One ticket = one branch = one PR. Branch `KEY-short-slug`. Commit `KEY: imperative subject`. Push feature branches and open PRs; do not merge to main without Michael's approval. If scope grows, split the ticket first.

## Tooling
Two CLIs, both authenticated off the same Atlassian API token. **keen** (`~/repos/keen/bin/keen`) stays the default driver for SDLC mechanics — bulk-create with `keen issue create-bulk --stdin --agent` takes a plain JSON array and 50 issues in one call. **twg** (`~/.local/bin/twg`, Atlassian's own CLI) is the better tool for cross-app context (GitHub PRs ↔ Jira ↔ Confluence in one query), for agent-token control (`--select`, `--agent-fields`, `--output-summary`), and when a description must keep literal `##` headers past the DoR gate (`--description-format plain`). Never call `twg login` from an agent — it stalls on a TTY it will never get. MCP Atlassian tools for single reads/comments only — never write loops. Tenant facts (cloud id, fields, transition/issue-type IDs, repo→project map, twg specifics) are in `jira-tenant.md`.

## How agent work runs (Michael, 2026-10-12/13)

These rules exist because the day was being spent waiting on builds and review rounds while the board grew. They hold in every session until Michael changes them.

- **Launch bar.** Before a launch, fix only what loses data, opens a security hole, or stops a box installing, booting or updating. Everything else goes to the After Launch sprint and is fixed while on sale.
- **Do not go looking for bugs.** No walks, sweeps or audits while a backlog exists. A new ticket is opened only when a box actually breaks or loses data; anything else found goes into an existing ticket's comments.
- **The running sprint takes nothing new.** It holds only work that can close that day. Findings go to Before Launch or After Launch.
- **Trigger, never wait.** If a proof depends on a scheduled job (backup, Shelver, update), run it now through the product. Never leave a ticket open waiting for a nightly run.
- **One PR per batch of tickets**, one commit per ticket, so a batch costs one build.
- **Review locally until clean, then push once.** Before pushing, run `codex review --base <integration branch>` at high effort on the machine, fix everything, and repeat until a round finds nothing (max 5). Local rounds cost minutes and no runner. Never push to fix one finding at a time.
- **One review round on GitHub.** Whatever it finds is fixed in the same PR, or added to an existing ticket. No second round.
- **Text-only changes skip the full build** (the CI path classifier does this; keep it that way).
- **A ticket closes only on proof from a real box** (or, where a box cannot provoke the case, on the named tests), posted to the ticket.
- The working checklist agents follow is `docs/agent-rules.md` in this repo.

<!-- CANON:END -->

# Coverage gate and feature map (AMEM-81)

CI measures how much of MemIndex the tests run, and fails a pull request that
lowers it. It also lists every feature the product has and fails a pull request
that adds one with no test. The design is copied from Eight.ly OS's coverage
gate (EOS-396).

## How it runs

All of it runs in `.github/workflows/ci.yml`, on our self-hosted runners.

1. Each of the four `test` shards runs its quarter of `bun test tests` with
   `--coverage --coverage-reporter=lcov`. The `build` job does the same for
   `bun test integrations/openclaw`, and runs the Hermes provider's Python tests
   (`tests/hermes`) under coverage.py for `integrations/hermes/memindex`.
2. Those files reach the `coverage` job through the Actions cache (the org's
   artifact storage is full). Nothing is uploaded anywhere else.
3. `scripts/coverage-check.cjs` reads them, adds up lines per area, compares each
   number with its floor, prints a table to the job log and the step summary,
   and fails on any breach. It runs no tests.
4. The `build` job also runs `scripts/feature-map.cjs` (the feature map) and its
   self-test; the `coverage` job runs the gate's self-test after the gate.

Nothing here is ever run against a real data folder. Tests run in CI only; see
`CLAUDE.md`.

## What is measured

**Lines**, as bun counts them, for TypeScript; **statements** for Python.

Bun's report only lists files some test loaded. A file no test loads would drop
out of the count and make its area look better than it is, so the gate counts it
at 0% with an estimate of its lines (non-blank lines that are not comments,
imports or bare braces). The table shows how many files in each area no test
loads.

When two shards load the same file, a line counts as covered if any shard ran it.

Areas are folders, set in `AREAS` in the script: worker, server, hooks (hook
command and handlers), cli (`npx memindex`), sdk, storage, integrations
(installers, harness plugins, openclaw), viewer, mcp, and shared. Every source
file under `src/` and `integrations/openclaw/src/` falls in exactly one; the self-test checks
that. `OVERALL` is all of them together.

Two areas are only partly measured, and the doc says so rather than the number:

- **viewer.** The browser tests drive the viewer in Chrome; the code that runs
  inside Chrome is not in bun's report. The number covers what unit tests import.
- **site** (`site/app`, memindex.ai). It has no tests and its own workflow. It is
  in the table at 0% and has **no floor**: a floor on 0% can never fail. It is
  outside `OVERALL` for the same reason Eight.ly keeps `cli/` out of its total.

The Postgres, Chroma and Docker jobs are not in the numbers. Their tests exercise
real services and run in other jobs; the floors are calibrated without them.

## A floor, not a target

The floors are what CI measured when the gate was set, less 2-3 points so normal
changes do not fail. They stop coverage falling. They do not claim any number is
good enough.

- **The floors live in `scripts/coverage-check.cjs` (`FLOORS`) and nowhere else.**
  This page does not list them on purpose: Eight.ly's copy of its floor table
  once said 30% when the gate was at 77%, and anyone setting a floor from it would
  have disarmed the gate.
- **Floors only go up.** When an area climbs, raise its floor to 2-3 points under
  the new number. Never lower a floor to get a pull request green; write the test.
- **A floor that can never fail is a defect.** The script refuses a floor of 0 or
  less, and a floor on `site`.

## Three outcomes

| exit | meaning | what to fix |
|---|---|---|
| 0 | every floor measured and held | nothing |
| 1 | BELOW FLOOR: a measured number fell under its floor | add tests |
| 2 | CANNOT MEASURE or NOT CALIBRATED: no number, or no floor | the build, the CI step, or the `FLOORS`/`AREAS` table |

A missing coverage file, a report that names no file in `src/`, an area whose
folders are gone, and an empty Python report are all exit 2. None of them is a
coverage finding, and none of them is a pass.

## The self-test

`node scripts/coverage-check.cjs --self-test` builds a small fake tree, feeds the
gate made-up coverage over it with the **real** floors, and requires:

- each area, `OVERALL` and Python, one at a time, half a point under its floor,
  to fail **by name**;
- a number exactly at its floor to pass;
- every "cannot measure" case above to exit 2 and never say BELOW FLOOR;
- a floor of 0 and a floor on `site` to be refused;
- two shards that each ran half of every file to add up to 100%;
- every real source file to belong to an area;
- the expected number of cases to have run.

It reads and writes only its own temporary folder, so it is safe to run anywhere.

## The feature map

`node scripts/feature-map.cjs` reads the code and lists:

| kind | read from |
|---|---|
| worker HTTP routes | `app.get/post/put/patch/delete/all('...')` under `src/services/` |
| server HTTP routes | the same, under `src/server/` |
| CLI commands | the `case` labels in `src/npx-cli/index.ts` (aliases folded together) |
| hook events | the `handlers` record in `src/cli/handlers/index.ts` |
| MCP tools | `name: '...', description:` in `src/servers/mcp-server.ts` and `src/server/mcp/` |
| installers | `src/services/integrations/*Installer.ts` |
| user settings | the keys of `SettingsDefaults` in `src/shared/SettingsDefaultsManager.ts` |

Nothing is typed by hand. For each feature it says whether a test **names** it,
and gives the totals and percentages in the step summary.

"Names it" is the rule, and it is a heuristic. A route counts if a file in
`tests/` (or `integrations/openclaw/src/*.test.ts`) contains its path, with `:id` matching any
value; a CLI command if a test that mentions `npx-cli` contains the quoted word; a
hook if a test imports its handler, or mentions the hook command and the quoted
event; an MCP tool if a test that mentions MCP contains its quoted name; an
installer or setting if a test contains its name. It shows a test points at the
feature, not that every branch runs. Line coverage is the other half.

The gate:

- An untested feature must be on `scripts/feature-map-allowlist.json`, the list of
  features that had no test when the gate arrived. **A new feature with no test
  fails CI.**
- The list **only shrinks.** An entry that is now tested, or whose feature is
  gone, fails until it is removed. On a pull request, an entry the base branch did
  not have fails too.
- A route registered with a path that is not a literal string fails, because the
  map cannot see it. So does a kind with no features at all (its reader broke).

`node scripts/feature-map.cjs --self-test` proves each of those fails.

## Raising coverage

The weakest areas are in the step summary of every run. Each one gets its own
ticket. When it lands, raise that area's floor in the same pull request.

### CLI data test calibration (AMEM-88)

<!-- doc-freshness: historical -->
On 17 October 2026, the saved CI reports used for the previous calibration
measured 2,109/5,891 CLI lines (35.8%). Unioning them with the new tests' lcov
measured 2,309/5,901 (39.1%). The CLI floor was raised with the usual 2–3 point
margin; its value remains single-sourced in the script. This is a calibration
against saved CI reports, rather than a new complete CI run.

`tests/npx-cli/data-*.test.ts` covers import, export, search, cleanup, transcript
replay, note ingestion, project merge, telemetry and the Kimi, Antigravity and T3
configuration commands. Each command runs against a disposable home and data
directory, checking persisted results, failures, empty/repeated operations and
source preservation. Cleanup checks the backup and the exact surviving rows.
Transcript replay substitutes the HTTP worker boundary while checking real
spool files and the import ledger; note ingestion uses the real HTTP route and
SQLite store. Interactive telemetry enabling is tested for its refusal without
a terminal; the consent prompt itself is outside this suite.

The fixture bundles the current CLI source into its distributed package layout
and invokes the committed worker/transcript scripts. Source-handler tests also
execute real commands: Bun does not include child-process lines in the parent's
lcov, so subprocess proofs alone cannot raise the line floor. Only package-root
resolution and output/exit interception are adapted for these handler tests;
data persistence is real.

Verification uses a disposable Linux container with a read-only source mount,
no host user directories, explicit child environment allowlists and telemetry
disabled. The source tests found that a failed project merge rolled back its
transaction but exited successfully; the minimal fix prints the error and exits
nonzero, and the regression checks both the exit code and every unchanged row.

### Team server test calibration (AMEM-89)

<!-- doc-freshness: historical -->
On 17 October 2026, the unchanged CI reports for commit `5b0a7419` measured
2,928/8,490 server lines (34.5%). Unioning those reports with the new tests'
non-Postgres lcov measured 4,220/8,515 (49.6%). The changed denominator includes
newly loaded files and Bun's union of executable lines, as in the regular gate.
The server floor was raised with the usual 2–3 point margin; its value remains
single-sourced in the script.

The ten least-covered executable files gained main-path tests: `auth/auth.ts`,
`runtime/hold-process-open.ts`, `middleware/rate-limit.ts`,
`middleware/usage-metering.ts`, `middleware/postgres-auth.ts`,
`services/IngestEventsService.ts`, `services/EndSessionService.ts`,
`generation/processGeneratedResponse.ts`, `generation/ReindexObservationProcessor.ts`
and `generation/ProviderObservationGenerator.ts` (all under `src/server/`).
The ranking excludes `queue/queue-health-types.ts` and
`generation/providers/shared/types.ts`, which contain only types.

The route table compares all server registrations with live SQLite and Postgres
routers. It asserts the common project-scope refusal, concealed-resource 404s,
role refusals, and explicit public/team/transport responses; these existing
contracts do not all return one identical error. Every probe checks for foreign
data and unchanged victim rows. The Postgres cases run with
`MEMINDEX_TEST_POSTGRES_URL` in their separate job and are excluded from the floor.
The new orchestration tests run without Postgres, using a small SQL boundary
fixture and the real services, repositories and parser. They prove orchestration,
not PostgreSQL's transaction or concurrency semantics.

Calibration and verification used disposable containers with a read-only source
mount, in-memory SQLite and a disposable Postgres database. No real user data
folder was mounted. The arm64 container used
`MSGPACKR_NATIVE_ACCELERATION_DISABLED=true` to avoid a Bun/native-addon crash.

### Team server access and validation checks

`tests/server/tenant-isolation.test.ts` checks every protected route against
missing and invalid credentials, cross-team access (including a member's key),
project limits and all four roles. Each route/role pair gets fresh data; allowed
roles must receive the route's successful status and expected data. The legacy
session routes get project-scoped keys because a team-wide key cannot select
their session. `tests/server/team-server-route-table.test.ts` also requires a
401 from every protected SQLite route. Public probes and invite redemption
keep their separate public or token-based contracts.

`tests/server/team-members.test.ts` exercises invalid emails, roles, expiry
bounds, invite tokens and keys, plus session, event, memory, search and context
inputs. Each rejected body must return 400 with validation issues and leave
stored rows unchanged. The snapshot excludes only the API key's `last_used_at`,
which authentication may legitimately update on a rejected request.

Run these files with `PATH=$HOME/.bun/bin:$PATH bun test <files>` and a disposable
`MEMINDEX_TEST_POSTGRES_URL` in the isolated verification environment. Do not
mount a live memory directory. Run the package's `typecheck` script too. To
prove the role checks detect a regression, temporarily bypass the `if (denial)`
refusal in `src/server/middleware/postgres-auth.ts` in the disposable copy,
run the route/role matrix and require a failure, then restore the file and
require the tests to pass again. Never keep the bypass in the worktree.

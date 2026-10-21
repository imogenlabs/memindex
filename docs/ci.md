# CI

How the checks on every pull request and on `main` are put together, and what to do when one goes red.

Every job using a `self-hosted` runner must have the job-level guard `github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository`, combined with any existing condition using `&&`, so fork pull requests cannot run on our machines.
The parsed-YAML regression in `tests/infrastructure/self-hosted-runner-guard.test.ts` checks every workflow; dependent jobs keep their existing success and skip behavior, and push and manual runs retain their other conditions.

## The test shards

The main test suite is split into four parallel jobs, `test suite (shard N/4)`. Each runs its quarter of
`bun test tests`.

Every shard has a minimum test count (`min_tests` in `.github/workflows/ci.yml`). After the run, a guard step reads
bun's own `Ran N tests across M files` line and fails the shard when N is lower than the minimum, or when bun printed
no summary at all. The guard exists because a test that calls `process.exit` ends the run early and still looks
green.

Shards are cut by file, so adding or removing test files can move tests between shards. After intentional changes,
measure all four again and set each minimum to `floor(N * 0.95)`, using Bun's reported count, which includes skipped
tests. Compare the total too: a reshuffle can shrink one shard while growing another. A missing summary or a run
that stopped early needs investigation before changing a guard.

### Calibration after AMEM-93 removals (19 Oct 2026)

The archived non-memory features and their dedicated tests were removed. Bun 1.4.3
completed all four file partitions under the worktree-only OS write/delete guard.
Shards 1–3 used `bun test tests --shard=N/4 --timeout 30000`; shard 4 used the same
command with `--isolate --no-orphans` after its initial run stalled in the context
writer. The writer now skips nonexistent folders before scanning source ancestors;
all 75 context regressions pass. No test bodies were filtered or newly skipped.
These runs did not collect coverage; they measure test counts only.

| Shard | Tests | Files | Minimum | Passed | Skipped | Failed | Errors |
|-------|------:|------:|--------:|-------:|--------:|-------:|-------:|
| 1 | 2253 | 229 | 2140 | 2192 | 14 | 47 | 0 |
| 2 | 2210 | 229 | 2099 | 2175 | 19 | 16 | 0 |
| 3 | 2232 | 229 | 2120 | 2186 | 15 | 31 | 2 |
| 4 | 2192 | 228 | 2082 | 2163 | 9 | 20 | 1 |
| Total | 8887 | 915 | | 8716 | 57 | 114 | 3 |

The fourth partition falls below its inherited floor; all four minima are reset to
`floor(reported tests * 0.95)`. These are complete count measurements, **not passing
full-suite evidence**. Broader failures include process identity, adoption, installer
and browser fixtures. The OS guard blocks `ps` even for the calling process; browser
readiness also failed in a separate probe. Other failures remain undiagnosed. Linux
CI must validate the normal shard commands; a count floor does not waive assertions.

The complete affected-file run passed **949 tests across 68 files**, covering memory
storage, session ingestion, providers, settings, context writers and repository guards.
Worker/viewer typecheck, build, shipped-content checks and the shared preflight passed.
A settings rejection fixture now seeds an existing disposable document before asserting
that an invalid value leaves it unchanged; first-use settings reads can create defaults.
The five hand-maintained skill trees pass the new drift check. `site/` is unchanged.

Verification used disposable HOME, caches and temporary directories inside this
worktree, with Git and CommonJS fixture boundaries. It did not update the installed
plugin or live memory stores. Raw local logs are `.scratch/logs/v143-shard-1.log`
through `v143-shard-3.log`, `v143-shard-4-final.log`, `affected-final.log` and their
status records. Incomplete runs and registration-only experiments were excluded.

### Calibration after the latest AMEM-113 merge (19 Oct 2026)

Merging `origin/main` at `d47f21ea` combined Codex startup memory with the incoming
search guidance, PreCompact and Hermes regressions. All four CI shard commands below
ran sequentially with coverage, Bun 1.4.3 and the 30-second default timeout on macOS.
Each printed a complete summary. Shards 2 and 3 fell below their inherited minima; all four
floors were recalculated as `floor(reported tests * 0.95)`.

| Shard | Tests | Files | Minimum | Passed | Skipped | Failed | Errors |
|-------|------:|------:|--------:|-------:|--------:|-------:|-------:|
| 1 | 2213 | 230 | 2102 | 2181 | 20 | 12 | 2 |
| 2 | 1927 | 230 | 1830 | 1907 | 10 | 10 | 1 |
| 3 | 2138 | 230 | 2031 | 2107 | 16 | 15 | 0 |
| 4 | 2717 | 230 | 2581 | 2679 | 11 | 27 | 0 |
| Total | 8995 | 920 | | 8874 | 57 | 64 | 3 |

These are completed count measurements, **not passing-suite evidence**. Failures include
worktree-adoption timeouts and viewer/browser assertions; timeout cleanup also produced
SQLite errors. A separate browser probe ran JavaScript and timers but received no animation
frame callback. Both full Chrome for Testing and Chrome Headless Shell reproduced that limit.
A bounded native Git submodule probe also timed out; its root cause remains unresolved.
Linux CI must still validate the merged branch. No tests were removed or skipped to change this result.

The separate affected-source run passed **345 tests across 24 files**, including both the Codex
subagent and Claude compaction regressions. Worker/viewer typecheck and the local build passed.
Verification used a disposable HOME, Claude configuration, temporary directory and caches
inside this worktree, including an explicit `UV_CACHE_DIR`. The OS guard refused deletion outside
the worktree and writes to live memory stores. The initial focused run exposed an inherited
external uv cache; those cleanup attempts were blocked before the cache was isolated and retested.

Local evidence is in `.scratch/amem113-merge/logs/latest-shard-N.log` and matching `.exit`
files, `latest-suite-results.json`, and `latest-focused-source.log`. These artifacts are not shipped.

### Earlier calibration after the Codex subagent merge (19 Oct 2026)

AMEM-113's Codex startup-memory regressions and the integration tests merged from
`main` changed the shard boundaries. Shards 1 and 2 fell below their previous
floors while shards 3 and 4 grew. All four were measured with Bun 1.4.3 using the
CI commands below, including coverage and the 30-second timeout:

| Shard | Reported tests | Files | Minimum |
|-------|---------------:|------:|--------:|
| 1 | 2102 | 229 | 1996 |
| 2 | 2244 | 229 | 2131 |
| 3 | 2405 | 228 | 2284 |
| 4 | 2199 | 228 | 2089 |
| Total | 8950 | 914 | |

This authorized macOS worktree run used a disposable home, temporary directory,
Claude configuration and compiler cache, with Git discovery bounded at the fixture
directory. An OS guard blocked deletion outside the worktree and writes to the
live memory stores. Chrome for Testing used a disposable profile and mock keychain.
An isolated Bash and a `mktemp` wrapper kept shell temporary files inside that
boundary. SQLite fixtures honor `tmpdir()`, installer children
inherit their fixture's temporary directory, and the Chroma SSL fixture owns its
temporary data directory and closes its manager before cleanup.
The concatenated-frame DSH replay regression waits for both dispatched events
rather than stopping the watcher after a fixed 50 milliseconds.
The Codex schema delivery fixture waits for the tailer read to finish, including
rollouts that intentionally dispatch no prompt.


### Previous calibration after the AMEM-110 merge (19 Oct 2026)

Merging `origin/main` at `db86a2ab` into AMEM-110 combined the search/project-alias regressions
with the PreCompact and Hermes additions. All four CI shard commands below ran sequentially
with coverage, Bun 1.4.3 and Node 25.8.1 on macOS. Every shard printed its complete summary;
shards 1 and 2 fell below the previous minima, so all four floors were recalculated.

| Shard | Reported tests | Files | Minimum | Failures | Errors |
|-------|---------------:|------:|--------:|---------:|-------:|
| 1 | 1949 | 230 | 1851 | 41 | 1 |
| 2 | 2116 | 230 | 2010 | 20 | 0 |
| 3 | 2746 | 230 | 2608 | 43 | 0 |
| 4 | 2171 | 229 | 2062 | 33 | 2 |
| Total | 8982 | 919 | | 137 | 3 |

These are completed count measurements, not passing-suite evidence: 8788 passed, 57 skipped,
137 failed and three errors were reported. Failures include Chrome readiness, process identity,
Git/submodule and worktree-adoption assertions; SQLite errors followed timed-out adoption fixtures.
The run used a disposable HOME, caches and temporary directories inside this worktree, with an
OS sandbox preventing external writes and deletes. A shorter temporary path did not resolve browser
readiness. After shard 1 exposed inherited Git and Node package context, the fixture Git ceiling was
corrected and an empty package boundary was added. A focused rerun of all 16 changed test files plus
four affected fixture files reported 323 passes and five failures: every changed file passed, and the
five remaining failures were restart-page browser tests where Chrome exited before readiness.
The recorded shard totals retain their original failures. Linux CI must still validate the merged branch.

Local command logs and summaries are under `.pp-scratch/amem-110-merge-2/` in the verification worktree.
The four logs are `shard-1.log` through `shard-4.log`, each with a matching `.exit` file;
`suite-results.json` records the counts and calculated floors. These local artifacts are not shipped.

### Earlier AMEM-110 calibration (19 Oct 2026)

Merging `main` at `cc654093` into AMEM-110 redistributed the test files. Shard 1
reported 2126 tests, below its previous 2143 floor. All four shards were measured
with Bun 1.4.3 on macOS using the timeout and coverage flags below:

| Shard | Reported tests | Files | Minimum |
|-------|---------------:|------:|--------:|
| 1 | 2126 | 229 | 2019 |
| 2 | 2394 | 229 | 2274 |
| 3 | 2197 | 228 | 2087 |
| 4 | 2226 | 228 | 2114 |
| Total | 8943 | 914 | |

These are complete count measurements, not passing-suite evidence: 8734 passed,
57 skipped and 152 failed. The local run kept temporary files inside the worktree
and forbade deletes elsewhere. Some fixtures discard `TMPDIR` or hard-code `/tmp`;
their cleanup was blocked. Process inspection was also unavailable, and native
parser, watcher and other assertions failed. Not every failure was diagnosed.
Linux CI still needs to verify the merged branch; a count floor never replaces
the test command's exit status.

### Calibration after the PreCompact merge (19 Oct 2026)

AMEM-105 merge verification ran all four CI shard commands below, including coverage, with Bun 1.4.3
and Node 25.8.1 on macOS. Every shard printed its complete summary. Shard 3 reported 2193 tests,
below its previous minimum of 2311, so all four minima were recalculated. The total grew by 35 tests
and three files from the Hermes and DSH calibration.

| Shard | Reported tests | Files | Minimum | Failures |
|-------|---------------:|------:|--------:|---------:|
| 1 | 2452 | 230 | 2329 | 36 |
| 2 | 2244 | 229 | 2131 | 23 |
| 3 | 2193 | 229 | 2083 | 23 |
| 4 | 2091 | 229 | 1986 | 16 |
| Total | 8980 | 917 | | 98 |

These are completed discovery counts, including skipped and failed tests. The run was red: 8825 passed,
57 skipped and 98 failed, including browser, process-identity, installer and Chroma assertions. Verification
used a disposable HOME, temporary directories and caches inside the worktree; an OS sandbox refused writes
and deletes elsewhere. Chrome Headless Shell started inside that sandbox, but an animation-frame probe
received no callback. A stale summary-skip spy expectation was corrected to require the explicit `skipped`
outcome, and its focused rerun passed all 16 tests.

### Calibration after the Hermes and DSH test additions (19 Oct 2026)

AMEM-112 merge verification ran all four shards with Bun 1.4.3 on macOS using the command below,
including coverage. Every shard printed its complete summary. Shard 2 reported 2241 tests,
below its previous minimum of 2258; the minima were recalculated for all four shards.

| Shard | Reported tests | Files | Minimum |
|-------|---------------:|------:|--------:|
| 1 | 2216 | 229 | 2105 |
| 2 | 2241 | 229 | 2128 |
| 3 | 2433 | 228 | 2311 |
| 4 | 2055 | 228 | 1952 |
| Total | 8945 | 914 | |

The local run reported 142 failures involving browser startup, installer assertions, native compiler setup
and temporary-file isolation. The table records completed test discovery; those assertions remained red.
The run's OS sandbox blocked deletion outside the worktree and writes to the real user home.
Keep SQLite fixture paths under `tmpdir()` so the runner's `TMPDIR` contains database and journal cleanup;
the foreign-key and timeline-tie regressions now follow that rule.

### Calibration after the read-gate removal (18 Oct 2026)

AMEM-98 removed the old read-gate tests. Shard 1 reported fewer tests than the
device-sync calibration measured and fell under its floor; the other shards moved
when files were redistributed, so shard 2 now reports more than before. Measured
with Bun 1.4.3 on isolated Linux (CI run on `main`, 9f5f6896):

| Shard | Reported tests | Files | Minimum |
|-------|---------------:|------:|--------:|
| 1 | 2256 | 228 | 2143 |
| 2 | 2377 | 227 | 2258 |
| 3 | 2207 | 227 | 2096 |
| 4 | 2049 | 227 | 1946 |
| Total | 8889 | 909 | |

A shard under its minimum is either a calibration failure (the shard ran all it
had and the floor is stale) or a run that stopped early, for example a test that
calls `process.exit(0)`. Tell them apart before touching a floor: a calibration
failure shows a complete summary line and a normal run time, an early stop shows a
missing summary or a short run. Then remeasure all four from the same checkout
before changing a floor.

Run from the repository root, with the locked dependencies and built plugin:

```bash
for shard in 1 2 3 4; do
  bun test tests --shard="$shard/4" --timeout 30000 \
    --coverage --coverage-reporter=lcov --coverage-dir=".coverage-ci/shard-$shard"
done
```

The local Linux arm64 measurement set `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true` to use MessagePack's JavaScript
implementation: its optional Node-native addon panicked in Bun at `uv_version_string`. SQLite fixtures ran on a
native Linux filesystem backed by an image on the external drive; the Mac shared filesystem returned
`SQLITE_READONLY_DBMOVED` during worker startup.

## Time limits

Runners differ a lot in speed. Measured on 16-17 Oct 2026, the same job took 5-16 minutes on most runners and 23-41
minutes on the slower runners. A job's `timeout-minutes` has to fit the slowest runner that can take it, or a
healthy run is cancelled with no failing test.

| Job | Limit |
|-----|-------|
| server-runtime e2e (docker · pg + valkey) | 45 min (40 min seen on the slow runners) |
| tests on macOS | 50 min |
| test suite shards, chroma, clean-room | 25 min |
| typecheck · build, postgres | 20 min |
| coverage gate, agent-cost-report | 10 min |

## Tests that wait on a clock

A test that races a child process against a fixed short timeout fails on a slow runner. Wait for the real event (the
process reporting ready or exiting), or raise the timeout and say why in a comment. `tests/worker/openclaw-ipv6-endpoint.test.ts`
is the worked example.

The observation-hook test checks that the real worker nudge is still pending when the handler returns, then waits
for it to settle before exit. A 200 ms handler budget also measured durable spool flushes and failed on a busy disk;
promise ordering catches an accidentally awaited nudge without conflating it with filesystem speed. A negative
control that awaited the nudge failed both unavailable-worker cases.

A test that builds a SQLite fixture on disk can also leave a WAL checkpoint pending until garbage collection. Build
such a fixture in memory and write it out with `serialize()` (see `tests/import/fixtures.ts`).

## Runners that stop themselves

Our self-hosted Linux runner containers have a disk guard (`runner-disk-guard.timer`). When a container's disk is short it cleans up
once, and if that is not enough it stops its listener so GitHub sends the job elsewhere. It starts again by itself
when there is room. The reason is in `/opt/actions-runner/out-of-rotation` and in
`journalctl -t runner-disk-guard`. The job-start hook uses the same limits: `DISK_LIMIT` (percent used) and
`DISK_MIN_FREE_GB`. A refused job fails in seconds with a message naming the runner and its disk; re-run it.

A runner that shows offline on GitHub while its container is RUNNING is almost always this guard, not a crash.

## Re-runs and cancelled runs

In CI and Site, a newer PR update cancels the older run for that PR. Pushes to `main` and manual runs each use
their own workflow concurrency group: later runs cannot cancel verification, even while it is pending. GitHub
keeps only one pending run per group, so disabling cancellation alone would still lose verification runs after
three quick merges.

Site runs on every main push, including worker-only changes, so a superseded site run always has a replacement
publisher scheduled. Site PR checks remain path-filtered. Image publication uses a separate shared job lock
with `queue: max`, retaining up to 100 pending publishers without cancelling the active publisher. If A holds
the lock and C finishes verification before B, B queues behind C instead of evicting it. GitHub cancels new
arrivals if that queue is full; it does not replace an already pending publisher.

Builds push only the commit tag. While holding the lock, the job checks the live main ref immediately before
promoting its built digest to `latest`; stale commits skip promotion and a failed ref lookup fails the job.
An older run cannot overwrite a newer published site, even when verification finishes out of order.

The Export button browser test waits until the saved file parses as a MemIndex export and contains every expected
session, prompt, observation and summary. An empty file, partial JSON or a valid prefix with missing rows keeps it
waiting; unchanged file size does not prove completion. The ten-second deadline is a hang guard for busy runners.

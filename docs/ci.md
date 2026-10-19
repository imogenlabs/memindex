# CI

How the checks on every pull request and on `main` are put together, and what to do when one goes red.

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
missing summary or a short run. Then remeasure all four from one run of `main`.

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
minutes on `eightly-ci-1/-2/-3`. A job's `timeout-minutes` has to fit the slowest runner that can take it, or a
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

Each `eightly-ci` runner container has a disk guard (`runner-disk-guard.timer`). When its disk is short it cleans up
once, and if that is not enough it stops its listener so GitHub sends the job elsewhere. It starts again by itself
when there is room. The reason is in `/opt/actions-runner/out-of-rotation` and in
`journalctl -t runner-disk-guard`. The job-start hook uses the same limits: `DISK_LIMIT` (percent used) and
`DISK_MIN_FREE_GB`. A refused job fails in seconds with a message naming the runner and its disk; re-run it.

A runner that shows offline on GitHub while its container is RUNNING is almost always this guard, not a crash.

## Re-runs and cancelled runs

A newer push to the same branch cancels the older run on it. A `main` run showing `cancelled` right after another
merge is that, not a failure. To judge whether `main` is stable, merge nothing and re-run the same run; three green
attempts in a row is the bar used for AMEM-73.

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

### Calibration after the Codex subagent merge (19 Oct 2026)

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

### Previous calibration after the read-gate removal (18 Oct 2026)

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

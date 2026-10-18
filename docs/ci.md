# CI

How the checks on every pull request and on `main` are put together, and what to do when one goes red.

## The test shards

The main test suite is split into four parallel jobs, `test suite (shard N/4)`. Each runs its quarter of
`bun test tests`.

Every shard has a minimum test count (`min_tests` in `.github/workflows/ci.yml`). After the run, a guard step reads
bun's own `Ran N tests across M files` line and fails the shard when N is lower than the minimum, or when bun printed
no summary at all. The guard exists because a test that calls `process.exit` ends the run early and still looks
green.

When you add or remove a lot of tests, a shard's real count moves. Look at the guard's output line
(`Ran N tests across M files (minimum X)`) and set the minimum a little below N. It is a floor, not a target. On
17 Oct 2026 shard 2 ran 2164 tests against a minimum of 2315 and failed with every test passing; the minimum is now 2100.

## Time limits

Runners differ a lot in speed. Measured on 16-17 Oct 2026, the same job took 5-16 minutes on most runners and 23-41
minutes on `eightly-ci-1/-2/-3`. A job's `timeout-minutes` has to fit the slowest runner that can take it, or a
healthy run is cancelled with no failing test.

| Job | Limit |
|-----|-------|
| server-runtime e2e (docker · pg + valkey) | 45 min (40 min seen on the slow runners) |
| tests on macOS | 50 min |
| test suite shards, chroma, clean-room | 25 min |
| typecheck · build, postgres, sync-api | 20 min |
| sync-hub | 15 min |
| coverage gate, agent-cost-report | 10 min |

## Tests that wait on a clock

A test that races a child process against a fixed short timeout fails on a slow runner. Wait for the real event (the
process reporting ready or exiting), or raise the timeout and say why in a comment. `tests/worker/openclaw-ipv6-endpoint.test.ts`
is the worked example.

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

Shards are cut by file, so adding test files can move tests from one shard to another. On 18 Oct 2026, adding the data-safety CLI tests dropped shard 1 from 2405+ to 2077 while shard 2 rose to 2489; the total went up. When one shard fails its minimum and another is well over its own, that is a reshuffle: lower the short shard's minimum a little under its new count.

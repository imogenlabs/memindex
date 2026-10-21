# CI

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main`.
Jobs:

- **typecheck · build · bundle-size**: compiles the project and checks bundle sizes.
- **test suite (shard 1/4 to 4/4)**: the unit and integration tests, split four ways with `bun test --shard`.
- **coverage floor gate**: see [coverage-gate.md](coverage-gate.md).
- **tests on macOS**: the full suite again on a Mac runner.
- **postgres-backed tests**: the server tests against a real Postgres.
- **server-runtime e2e (docker · pg + valkey)**: runs the server in Docker with Postgres and Valkey.
- **chroma round-trip · worker-recycle orphan gate**: checks that a Chroma round trip works and that recycling the worker leaves no orphan processes.
- **clean-room dependency closure smoke**: checks that the package works with only the dependencies it declares.
- **agent-cost-report skill (Python)**: tests for the Python skill.

## Shard floors

Each test shard must run at least a minimum number of tests (`min_tests` in the
workflow), so a run that stops early cannot pass. The floor sits about 5% under
the count measured in CI. Adding or removing test files moves the shard
boundaries, so measure all four shards and reset the floors together.

## Runners

Pull requests from forks are kept off the self-hosted runners.

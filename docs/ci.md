# Continuous integration reference

| Field | Value |
|---|---|
| Document | ci.md |
| Audience | Developer |
| Topic type | Reference |
| Applies to | MemIndex built from the source commit 5ba69b03 |
| Verified against | 5ba69b03 |
| Status | Current |

## 1. Purpose and scope

This document lists the jobs that `.github/workflows/ci.yml` runs and the rule for the test-count floors. It does not describe the release workflow.

## 2. Terms used in this document

| Term | Meaning |
|---|---|
| Shard | One of four parts of the test suite. `bun test --shard` splits the test files. |
| Floor | The lowest number of tests that a shard MUST run. |

The full definitions are in [glossary.md](glossary.md).

## 3. Jobs

The workflow runs on every pull request and on every push to `main`.

| Job | What it checks |
|---|---|
| typecheck · build · bundle-size | The project compiles, bundles stay inside their limits, and the Cowork hosted API mock suites pass. |
| test suite (shard 1/4 to 4/4) | The unit and integration tests, split four ways. |
| coverage floor gate | Coverage floors. See [coverage-gate.md](coverage-gate.md). |
| tests on macOS | The full suite on a Mac runner. |
| postgres-backed tests | The server tests against a real Postgres. |
| server-runtime e2e (docker · pg + valkey) | The server runs in Docker with Postgres and Valkey. |
| chroma round-trip · worker-recycle orphan gate | A Chroma round trip works. Recycling the worker leaves no orphan process. |
| clean-room dependency closure smoke | The package works with only the dependencies that it declares. |
| agent-cost-report skill (Python) | The tests of the Python skill. |

## 4. Shard floors

1. Each shard MUST run at least `min_tests` tests. The value is in the workflow file.
2. A floor sits about 5% under the count that CI measured.
3. A change that adds or removes test files moves the shard boundaries. Measure all four shards and reset the four floors together.

## 5. Runners

Pull requests from forks MUST NOT run on the self-hosted runners.

## 6. Source

`.github/workflows/ci.yml`.

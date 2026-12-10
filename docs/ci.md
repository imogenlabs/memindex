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

This document lists the jobs that `.github/workflows/ci.yml` runs and the rule for the test-count floors. It does not describe the release workflow. The separate [daily upstream watch](upstream-watch.md) checks upstream fixes and records findings in GitHub issues.

## 2. Terms used in this document

| Term | Meaning |
|---|---|
| Shard | One of four parts of the test suite. `bun test --shard` splits the test files. |
| Floor | The lowest number of tests that a shard MUST run. |

The full definitions are in [glossary.md](glossary.md).

## 3. Jobs

The workflow runs on pull requests and pushes to `main`, except for the text-only paths listed in the workflow. It also runs on `v*` release tags and supports manual dispatch. The separate `Windows` workflow runs on pushes to `main`, `v*` tags, and manual dispatch. The release gate requires both workflows to succeed for the exact commit being released; see [Versioning and releases](versioning.md).

| Job | What it checks |
|---|---|
| typecheck · build · bundle-size | The project compiles, bundles stay inside their limits, and the Cowork and eve hosted API mock suites pass. The eve provider also typechecks, verifies its declaration file, and tests the packaged npm export. |
| test suite (shard 1/4 to 4/4) | The unit and integration tests, split four ways. |
| coverage floor gate | Coverage floors. See [coverage-gate.md](coverage-gate.md). |
| tests on macOS | The full suite on a Mac runner. |
| chroma round-trip · worker-recycle orphan gate | A Chroma round trip works. Recycling the worker leaves no orphan process. |
| clean-room dependency closure smoke | The package works with only the dependencies that it declares. |

The first job also refuses a pull request that changes a built file under `plugin/` or edits `CHANGELOG.md`. See section 5.

## 4. Shard floors

1. Each shard MUST run at least `min_tests` tests. The value is in the workflow file.
2. A floor sits about 5% under the count that CI measured.
3. A change that adds or removes test files moves the shard boundaries. Measure all four shards and reset the four floors together.

## 5. Built plugin files and the changelog

1. The built files under `plugin/` have one writer: the `Plugin bundles` workflow (`.github/workflows/plugin-bundles.yml`). Every push to `main`, including documentation-only changes, schedules reconciliation. It runs `npm ci`, `npm run build`, and the bundle tests before committing any changed bundles with `[skip ci]`. That generated commit does not trigger another run. If bundles already match, it creates no commit.
2. A pull request MUST NOT change those files. `scripts/plugin-bundles.cjs pr` fails the pull request and names the files. The same script lists them (`paths`).
3. The release workflow runs `scripts/plugin-bundles.cjs stale` and fails when the committed files differ from a fresh build, so a tag cannot ship stale bundles to marketplace installs.
4. Unreleased changelog entries are files under `changes/`. `scripts/changelog-fragments.cjs pr` fails a pull request that edits `CHANGELOG.md` unless it is the release pull request.

The bundle workflow uses branch concurrency: a newer push cancels an older run.
If an older run reaches publication after `main` moves, it discards its bundle
commit instead of rebasing generated output. The newer push schedules a build
that includes the preceding source changes, even when that push changes only
the README or `docs/`. Keep this workflow free of path filters; otherwise that
replacement run could be missing and marketplace installs could receive stale code.

`bun test tests/infrastructure/plugin-bundles-workflow.test.ts` exercises the
workflow's push filters and actual publication shell in disposable Git repositories.
It covers a code push, README-only and documentation-only pushes during a build,
preservation of the newer documentation, and the no-change case. Compilation is
represented by a deterministic fixture; the workflow separately builds and tests
the real bundles.

## 6. Runners

Pull requests from forks MUST NOT run on the self-hosted runners.

## 7. Source

`.github/workflows/ci.yml` and `.github/workflows/plugin-bundles.yml`.

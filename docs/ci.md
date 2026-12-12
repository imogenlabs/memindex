# Continuous integration reference

| Field | Value |
|---|---|
| Document | ci.md |
| Audience | Developer |
| Topic type | Reference |
| Applies to | MemIndex source CI |
| Verified against | `.github/workflows/ci.yml` |
| Status | Current |

## 1. Purpose and scope

This document lists the jobs that `.github/workflows/ci.yml` runs and the rule for the test-count floors. It does not describe the release workflow. The separate [daily upstream watch](upstream-watch.md) checks upstream fixes and records findings in GitHub issues.

## 2. Terms used in this document

| Term | Meaning |
|---|---|
| Shard | One part of the test suite. `bun test --shard` splits the test files: four ways on Linux, two on macOS. |
| Floor | The lowest number of tests that a shard MUST run. |

The full definitions are in [glossary.md](glossary.md).

## 3. Jobs

The workflow runs on every pull request, including text-only changes, so the required `CI result` check always reports a result. Pushes to `main` skip the text-only paths listed in the workflow; the separate `Docs check` workflow runs the text guards for those changes. CI also runs on `v*` release tags and supports manual dispatch. The separate `Windows` workflow runs on every pull request, on pushes to `main`, on `v*` tags, and on manual dispatch. Its `Windows result` job is a required check: it fails unless every Windows job ran and passed, so a Windows break is stopped before it merges. The release gate requires both workflows to succeed for the exact commit being released; see [Versioning and releases](versioning.md).

Pull request concurrency is keyed on the PR number. A new run for the same PR cancels its older run. Other events use a unique run ID and disable cancellation, so pushes to `main`, release tags, and manual runs never cancel one another.

| Job | What it checks |
|---|---|
| typecheck · build · bundle-size | The project compiles, bundles stay inside their limits, and the Cowork and eve hosted API mock suites pass. The eve provider also typechecks, verifies its declaration file, and tests the packaged npm export. |
| test suite (shard 1/4 to 4/4) | The unit and integration tests, split four ways. |
| hosted server (Postgres) | Server typecheck, build, and tests against a disposable Postgres service. |
| coverage floor gate | Coverage floors. See [coverage-gate.md](coverage-gate.md). |
| tests on macOS (shard 1/2 to 2/2) | In the separate `macOS tests` workflow (`macos.yml`): the suite split between two parallel Mac jobs, using the Linux shards' timeout and coverage flags. |
| chroma round-trip · worker-recycle orphan gate | A Chroma round trip works. Recycling the worker leaves no orphan process. |
| clean-room dependency closure smoke | The package works with only the dependencies that it declares. |
| CI result | One final check that waits for all the jobs above and fails unless each really ran and succeeded. |

The first job also refuses a pull request that changes a built file under `plugin/` or edits `CHANGELOG.md`. See section 5.

Configure `CI result` as the single required CI check for `main`, rather than requiring individual matrix check names. Its job uses `if: always()` and explicitly needs `build`, `test`, `server`, `coverage`, `chroma-recycle-gate`, and `clean-room-deps`. A matrix need waits for all its shards. Skips are accepted: the private-repository fork guard can skip all six jobs, and coverage skips when its prerequisites do not succeed. A failed or cancelled prerequisite still fails `CI result` through its direct need, even when coverage is skipped. The final check always runs on `ubuntu-latest` and does not check out PR code.

`CI result` also reads the run's jobs from the GitHub API (it has `actions: read`, and retries the read three times). On a public repository every job must conclude `success`; a skip counts only while the repository is private. This catches a job GitHub cancelled without ever giving it a machine, which `needs` results do not always report.

macOS tests run in their own workflow, `macos.yml` ("macOS tests"), because GitHub is sometimes short of macOS machines and cancels a job without starting it. CI and pull request merges therefore never wait on a macOS machine. npm still never gets a release without them: the release gate also requires a successful `macos.yml` run on the exact release commit (see [Versioning and releases](versioning.md)). Its last job, `macOS result`, is the second required check for `main`: it fails when a macOS job failed, timed out, or was cancelled after starting, and only warns when GitHub never gave a job a machine (skips count only while the repository is private).

When that happens, `ci-rerun-unstarted.yml` reruns the run's failed jobs on its own, up to the run's third attempt, so the macOS tests still run. It runs after every failed `CI` or `macOS tests` run and acts only when a job was cancelled with no runner and no other job failed, timed out, or was cancelled after starting. A real test failure is never rerun.

Both test matrices set `fail-fast: false`, so a failing shard does not cancel its siblings. Public CI uses two macOS jobs per run, within the five-job macOS concurrency limit; GitHub queues jobs across concurrent runs when runner limits are reached.

Jobs that install npm dependencies use `actions/setup-node`'s npm download cache, keyed on `package-lock.json`. This also caches downloads for the existing pinned Bun installation; each job still runs `npm ci`. The clean-room job separately caches Bun's plugin dependency downloads by platform, architecture, plugin lockfile, plugin manifest, and tool pins. No dependency versions change, and caches do not replace frozen-lockfile or clean-room checks.

## 4. Shard floors

1. Each Linux shard MUST run at least `min_tests` tests. The value is in the workflow file: 1700 for each of the four shards.
2. A floor sits about 5% under the count that CI measured.
3. A change that adds or removes test files moves the shard boundaries. Measure all four Linux shards and reset the four floors together.

macOS has no minimum-test floor; splitting it into two shards does not introduce one. Its coverage output is separate from the Linux coverage collected by the coverage gate.

## 5. Built plugin files and the changelog

1. The built files under `plugin/` have one writer: the `Plugin bundles` workflow (`.github/workflows/plugin-bundles.yml`). Every push to `main`, including documentation-only changes, schedules reconciliation. It runs `npm ci`, `npm run build`, and the bundle tests before committing any changed bundles with `[skip ci]`. That generated commit does not trigger another run. If bundles already match, it creates no commit. It pushes with a repository deploy key (secret `BUNDLES_DEPLOY_KEY`), the one actor the `main` ruleset lets push without a pull request.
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

Except for the authenticated PR-Agent reviewer described below, every job that
previously used self-hosted Linux labels keeps those exact labels
while the repository is private and selects `ubuntu-latest` when it is public.
The macOS shards similarly select `[self-hosted, macOS]` or `macos-latest`.
`MEMINDEX_MACOS_RUNNER=true` is required only for the private repository's Mac;
public CI always enables the hosted macOS job. Jobs already using GitHub-hosted
Ubuntu or Windows runners keep their existing runners.

Runner selection requires `github.event.repository.private == true` before
choosing self-hosted labels. An absent repository field selects GitHub-hosted
runners. [GitHub's webhook payload reference](https://docs.github.com/en/webhooks/webhook-events-and-payloads)
includes `repository` for branch and tag `push`, `pull_request`,
`pull_request_target`, `issue_comment`, `workflow_dispatch`, and `release`.
No workflow currently uses the `release` trigger; releases start from `v*` tag
pushes. GitHub also documents empty `pull_request` payloads for forks and merged
pull requests; missing fields must therefore never opt into self-hosted runners.

The [schedule event has no documented webhook payload](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
The upstream watch's `visibility` job always runs on `ubuntu-latest` and reads
repository visibility through the GitHub API. Its `watch` job uses the returned
`private` output for both scheduled and manual runs. An API failure prevents
`watch` from starting; an absent or non-`true` output cannot select self-hosted.

Pull requests from forks MUST NOT run on the self-hosted runners. CI skips fork
pull requests while private and runs them on GitHub-hosted runners when public.
The npm release jobs retain their same-repository pull request guards in both
modes. Plugin bundles only accepts pushes to `main` and manual dispatch;
upstream watch only accepts schedule and manual dispatch. Those triggers do not
run a fork pull request in this repository.

PR-Agent is the one self-hosted exception in both visibility modes: its ChatGPT
login exists only on the runner labelled `pr-review`. Its `fork-check` job always
runs on `ubuntu-latest`, uses the GitHub API to resolve the pull request's head
repository, and passes that name to the reviewer. The reviewer's job-level
condition requires the returned name to equal `github.repository` before a
self-hosted runner can be scheduled. This also covers trusted `/review` and
`/improve` comments on fork pull requests: `issue_comment` includes a PR URL,
but not the head repository. Missing/deleted head repositories or failed API
lookups cannot start the reviewer. The existing bot, draft, and commenter
association filters remain in force, and no PR code is checked out or run.

Ubuntu's hosted runners support Docker and service containers, including the
Postgres test service. Workspace ownership repair runs only when
`runner.environment == 'self-hosted'`; hosted jobs start with a fresh workspace.
The existing `visual-baselines` label is preserved in private runner selection,
but no checked-in test compares screenshot baselines: the viewer browser tests
inspect DOM state and behavior through Chrome's debugging protocol. No job needs
a public self-hosted exception for baseline images, and no tests, baseline
images, or shard floors change.

## 7. Source

`.github/workflows/*.yml`.

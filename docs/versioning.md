# Versioning and releases

| Field | Value |
|---|---|
| Document | versioning.md |
| Audience | Maintainer, Contributor |
| Topic type | Concept |
| Status | Current |

## 1. Purpose

This document states how MemIndex numbers its releases and how a release is made.

## 2. Version numbers

MemIndex follows [Semantic Versioning 2.0.0](https://semver.org/). A version is `MAJOR.MINOR.PATCH`.

| Part | Raise it when |
|---|---|
| MAJOR | A change breaks an existing setting, command, file format or API. |
| MINOR | A change adds behavior and breaks nothing. |
| PATCH | A change fixes a defect and adds no behavior. |

1. The first release is `1.0.0`.
2. A pre-release carries a suffix, for example `1.1.0-rc.1`.
3. Security fixes ship as a PATCH unless they break a documented behavior.
4. The version in `package.json` and the plugin manifests MUST be the same number.

## 3. Tags

1. Each release has one tag, written `v` followed by the version, for example `v1.0.0`.
2. A tag MUST point at the commit that was released.
3. A published release and its tag MUST NOT be changed or deleted. A mistake is fixed by a new release.

## 4. Commits

Commits and pull request titles use Conventional Commits, as described in [CONTRIBUTING.md](../CONTRIBUTING.md). They decide the next version:

| Commit | Next version |
|---|---|
| `fix:` | PATCH |
| `feat:` | MINOR |
| `!` or `BREAKING CHANGE:` | MAJOR |

## 5. Making a release

1. Confirm the checks on `main` pass and that the `Plugin bundles` workflow has committed its rebuild of the last merge.
2. Set the new version in `package.json` and run `npm run build`, which updates the plugin manifests. Do not commit the built bundles; the workflow does.
3. Run `node scripts/changelog-fragments.cjs release X.Y.Z "Title"`. It writes the `## [X.Y.Z]` section of `CHANGELOG.md` from `## [Unreleased]` and the files under `changes/`, and removes those files. Change notes are for customers: tooling, CI and contributor changes get no file under `changes/`, and the release title names only customer changes. The release workflow refuses to publish a release without the section, or while files remain in `changes/`; a pre-release needs neither.
4. Commit with the title `chore(release): vX.Y.Z` and merge it.
5. Wait for the `Plugin bundles` workflow to commit the rebuild of that merge. Run `CI`, `Windows` and `macOS tests` for that exact commit and wait for all three to succeed before publishing. Bundle commits use `[skip ci]` and do not automatically run these checks; dispatch the three workflows on the `vX.Y.Z` tag (or a branch) pointing at the bundle commit. A macOS job GitHub never gave a machine is rerun until it runs. A successful check on its parent does not count.
6. The release workflow queries the GitHub Actions API for the exact release commit. The newest push or manually dispatched run of each workflow (`ci.yml`, `windows.yml` and `macos.yml`) must be completed with a `success` conclusion. Missing, pending, failed, canceled, skipped, or neutral runs block publishing, as do API errors. Pull request runs do not count because they test a merge commit. No runner-availability exception bypasses the Windows or macOS requirement.
7. The functional workflows also run when a `v*` tag is pushed (unless the tagged commit is marked `[skip ci]`). If they are unfinished when the release gate checks them, the release fails safely. Wait for all three to succeed, then dispatch the release workflow on the tag with `dry_run` off, or rerun the failed one. The release also fails when the committed bundles differ from a fresh build. After all checks pass, it publishes the npm package, checks that the registry serves it (it waits up to 90 minutes for npm to list the version and serve its package file, because npm has taken an hour to do so; if that check still times out, rerun the failed jobs once `npm view memindex@X.Y.Z version` answers and the package file downloads), and publishes the GitHub release with the changelog section as its notes. Do not create the GitHub release by hand.
8. When the release run ends green, `announce-release.yml` posts one message about it in the Imogen Labs Discord announcements channel, built from the GitHub release's notes by `scripts/announce-release.cjs` (webhook "MemIndex releases" in the `DISCORD_IMOGENLABS_WEBHOOK` repository secret). Prereleases are not announced. The post leaves a receipt in the release body, so reruns do not post twice. Preview a message with `node scripts/announce-release.cjs --tag vX.Y.Z --notes-file <notes> --url <release page> --print`; announce a release by hand by running the workflow with its tag.

### Proving the functional test gate without publishing

After the gate is merged into `main`, use a full 40-character SHA for each check. Choose `RED_SHA` with failed or missing functional checks and `GREEN_SHA` with successful `CI` and `Windows` runs for that exact commit. Inspect their workflow results first:

```sh
gh run list --repo imogenlabs/memindex --workflow ci.yml --commit "$RED_SHA"
gh run list --repo imogenlabs/memindex --workflow windows.yml --commit "$RED_SHA"
gh run list --repo imogenlabs/memindex --workflow ci.yml --commit "$GREEN_SHA"
gh run list --repo imogenlabs/memindex --workflow windows.yml --commit "$GREEN_SHA"
```

If the candidate green commit needs checks, dispatch them on a branch or tag pointing at that commit, then wait for both runs to succeed. Confirm each run's `headSha` matches `GREEN_SHA`:

```sh
gh workflow run ci.yml --repo imogenlabs/memindex --ref "$GREEN_REF"
gh workflow run windows.yml --repo imogenlabs/memindex --ref "$GREEN_REF"
gh run view "$CI_RUN_ID" --repo imogenlabs/memindex --json headSha,conclusion,url
gh run view "$WINDOWS_RUN_ID" --repo imogenlabs/memindex --json headSha,conclusion,url
```

Dispatch the current release workflow twice. `check_commit` checks the selected historical commit's API results using the workflow from `main`; it skips every packaging and publishing job and is rejected unless `dry_run=true`.

```sh
gh workflow run npm-publish.yml --repo imogenlabs/memindex --ref main -f dry_run=true -f check_commit="$RED_SHA"
gh workflow run npm-publish.yml --repo imogenlabs/memindex --ref main -f dry_run=true -f check_commit="$GREEN_SHA"
gh run list --repo imogenlabs/memindex --workflow npm-publish.yml --event workflow_dispatch --limit 5
gh run watch "$RED_RUN_ID" --repo imogenlabs/memindex --exit-status
gh run watch "$GREEN_RUN_ID" --repo imogenlabs/memindex --exit-status
```

The red run must fail in `exact commit passed CI and Windows`; the green run must pass that job. Record both run URLs and conclusions. The green summary links the two successful functional runs. Leave `check_commit` empty for a normal full package dry run on the selected workflow ref; that path enforces the same functional prerequisite before packaging.

## 6. Support

Only the latest release receives fixes. A deprecated feature is announced in a MINOR release and removed in the next MAJOR release.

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
3. Run `node scripts/changelog-fragments.cjs release X.Y.Z "Title"`. It writes the `## [X.Y.Z]` section of `CHANGELOG.md` from `## [Unreleased]` and the files under `changes/`, and removes those files. The release workflow refuses to publish a release without the section, or while files remain in `changes/`; a pre-release needs neither.
4. Commit with the title `chore(release): vX.Y.Z` and merge it.
5. Wait for the `Plugin bundles` workflow to commit the rebuild of that merge. Then tag the commit it made (or any later commit) with `vX.Y.Z` and push the tag. The release workflow fails when the committed bundles differ from a fresh build. It then publishes the npm package, checks that the registry serves it, and publishes the GitHub release with the changelog section as its notes. Do not create the GitHub release by hand.

## 6. Support

Only the latest release receives fixes. A deprecated feature is announced in a MINOR release and removed in the next MAJOR release.

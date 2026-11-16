---
name: version-bump
description: Prepare a MemIndex version update for maintainer review without publishing or modifying an installed plugin.
---

# Prepare a version update

This skill prepares a release change in the MemIndex source repository.
Publishing requires separate maintainer authorization and registry permissions.

## Scope — check this first

```sh
git remote get-url origin   # must identify github.com/imogenlabs/memindex
node -p "require('./package.json').name"   # must print memindex
```

If either check fails, stop: this skill applies only to this repository and package.

## Preparation

1. Confirm the repository and package checks above passed.
2. Agree on the next semantic version and write release notes describing changes.
3. Find version-bearing manifests with `git grep -n '"version"'` and inspect
   `scripts/sync-plugin-manifests.js` for the generated copies. Update the source
   manifests, integration packages, and README version badge consistently.
   Do not change dependency versions as part of a product version bump.
4. Run `npm run typecheck`, `npm run build`, and the relevant tests from the
   repository root. Review regenerated manifests and packaged artifacts.
   Use a disposable data directory for any install or worker checks.
   Do not stage the built bundles under `plugin/` (`node scripts/plugin-bundles.cjs paths`
   lists them): the "Plugin bundles" workflow commits them after the merge.
   Write the release section with `node scripts/changelog-fragments.cjs release X.Y.Z "Title"`.
5. Audit the packed package with `node scripts/check-release-package.cjs <tarball>`
   and follow the current release checks in `.github/workflows/npm-publish.yml`.
6. Stage only the reviewed files and prepare a commit and pull request with the
   release notes and verification results. Report any failed or unavailable checks.

Do not run `build-and-sync` during release preparation: it changes installed
plugins and restarts their worker. Do not push tags, publish packages, create
releases, or send notifications as part of this preparation skill. Maintainers
handle publishing through the repository's release workflow after review.

When a maintainer tags the release, the tag goes on the commit after the merge: the "Plugin bundles"
workflow adds `chore: rebuild plugin/ from <merge sha>` a minute later, and the npm workflow refuses any
commit whose built plugin files differ from a fresh build. Check `git log -2 origin/main` and tag that
rebuild commit. Tagging the merge itself failed v1.7.0 and v1.7.1.

The release is not finished at npm. memindex.ai builds its docs from a pinned copy of this
repository: within the hour of a new tag, imogenlabs/memindex-site opens a PR that moves the pin
to that tag and runs the site's docs checks. Fix any page those checks name on that branch; the
release is finished only when that PR is merged and the live docs show the new version.

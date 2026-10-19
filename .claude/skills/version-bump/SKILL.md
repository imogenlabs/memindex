---
name: version-bump
description: Maintainer-only release workflow for the smashingtags/memindex repository. Handles version increments across package.json, marketplace.json, plugin.json manifests, build verification, git tagging, GitHub releases, and changelog generation, then runs npm publish for the memindex package. Does not apply to any other repository or npm package.
---

# Version Bump & Release Workflow

## Scope — check this first

This workflow is for **one repository and one npm package**: `smashingtags/memindex`,
published as `memindex`. It is a maintainer-only recipe, kept out of `plugin/` so it
never ships to users. Do not adapt any step of it, especially the npm token and
publish steps, to another repository, package, or user.

Before doing anything else, run:

```bash
git remote get-url origin   # must be github.com/smashingtags/memindex(.git)
node -p "require('./package.json').name"   # must print memindex
```

If either check fails, stop and tell the user this skill does not apply here.

**IMPORTANT:** Plan and write detailed release notes before starting.

**CRITICAL:** Commit EVERYTHING (including build artifacts). At the end of this workflow, NOTHING should be left uncommitted or unpushed. Run `git status` at the end to verify.

## Preparation

1.  **Analyze**: Determine if the change is **PATCH** (bug fixes), **MINOR** (features), or **MAJOR** (breaking).
2.  **Environment**: Identify repository owner/name from `git remote -v`.
3.  **Paths — every file that carries the version string**:
    - `package.json` — **the npm/npx-published version** (`npx memindex@X.Y.Z` resolves from this)
    - `plugin/package.json` — bundled plugin runtime deps
    - `.claude-plugin/marketplace.json` — version inside `plugins[0].version`
    - `.claude-plugin/plugin.json` — top-level Claude-plugin manifest
    - `plugin/.claude-plugin/plugin.json` — bundled Claude-plugin manifest
    - `.codex-plugin/plugin.json` — Codex-plugin manifest
    - `plugin/.codex-plugin/plugin.json` — bundled Codex-plugin manifest
    - `.qoder-plugin/plugin.json` — Qoder plugin manifest
    - `plugin/.qoder-plugin/plugin.json` — bundled Qoder plugin manifest
    - `integrations/openclaw/openclaw.plugin.json` — OpenClaw plugin manifest
    - `.grok-plugin/plugin.json` — Grok plugin manifest
    - `integrations/cursor/.cursor-plugin/plugin.json` — Cursor plugin manifest
    - `integrations/grok-bot/.cursor-plugin/plugin.json` — Grok Bot Cursor plugin manifest
    - `integrations/dsh/package.json` — bundled DSH plugin package
    - `README.md` — the version badge (`version-X.Y.Z-green`), not a `"version"` key

    Verify coverage before editing: `git grep -l "\"version\": \"<OLD>\""` should list the fourteen JSON files above, and `git grep -n "version-<OLD>-green"` the README badge. If a new manifest has been added since this doc was last updated, update this list.

## Workflow

1.  **Update**: Increment the version string in every path above. Do NOT touch `CHANGELOG.md` — it's regenerated.
2.  **Verify**: `git grep -n "\"version\": \"<NEW>\""` — confirm all fourteen JSON files match, and the README badge reads `version-<NEW>-green`. `git grep -n "\"version\": \"<OLD>\""` — should return zero hits.
3.  **Build and sync**: `npm run build-and-sync` to regenerate artifacts, sync the local marketplace copy, restart the worker, and clear the queue. Do not use plain `npm run build` for release validation because it can leave the local marketplace/worker out of sync.
4.  **Commit**: `git add -A && git commit -m "chore: bump version to X.Y.Z"`.
5.  **Tag**: `git tag -a vX.Y.Z -m "Version X.Y.Z"`.
6.  **Push**: `git push origin main && git push origin vX.Y.Z`.
7.  **GitHub release**: `gh release create vX.Y.Z --title "vX.Y.Z" --notes "RELEASE_NOTES"`.
8.  **Changelog**: Regenerate via the project's changelog script:
    ```bash
    npm run changelog:generate
    ```
    (Runs `node scripts/generate-changelog.js`, which pulls releases from the GitHub API and rewrites `CHANGELOG.md`.)
9.  **Sync changelog**: Commit and push the updated `CHANGELOG.md`.
10. **Pre-publish audit**: Verify the release commit, tag, GitHub release, and
    changelog are pushed; confirm the release worktree has no pending tracked
    changes; and ensure its build dependencies are present because
    `prepublishOnly` rebuilds the package. If `npm view memindex@X.Y.Z version`
    already resolves, skip the publish and continue with post-publish checks.
11. **Publish to npm — CI does it from the tag (AMEM-51).** Pushing the
    `vX.Y.Z` tag runs `.github/workflows/npm-publish.yml` on the self-hosted
    runners: build, clean-room smoke, `npm pack`, the release gate
    (`scripts/check-release-package.cjs`: no secrets, no maintainer paths, no
    old product names outside the listed legacy identifiers), an install of the
    packed tarball into a throwaway HOME that boots the worker
    (`scripts/release-install-proof.cjs`), then `npm publish` with the
    `NPM_TOKEN` repository secret, a check that the registry serves the same
    sha512, and the same install proof from the registry. Never publish from a
    laptop. Run the workflow by hand with `dry_run` on to rehearse a release.
    `NPM_TOKEN` is an npm granular access token (read and write, Bypass 2FA).
    npm caps write tokens at 90 days, so it has to be re-issued before it
    expires; an expired or missing token fails the publish step with a message
    that says so. Trusted publishing (OIDC) would remove the token, but npm does
    not support it on self-hosted runners.
12. **Post-publish verification and notification**: After publishing, verify
    both the exact version and the latest dist-tag:
    ```bash
    npm view memindex@X.Y.Z version
    npm view memindex version
    ```
    If the publish build touched tracked artifacts, run `npm run build-and-sync`,
    review the result, and commit/push any legitimate changes. Then run the
    Discord notification from `~/Scripts/memindex/`, where the `.env` with
    webhook details lives:
    ```bash
    cd ~/Scripts/memindex/ && npm run discord:notify vX.Y.Z
    ```
    Do this only after npm verification, and even when the release worktree does
    not have a local `.env`.
13. **Finalize**: `git status` — working tree must be clean and everything must
    be pushed.

## Checklist

- [ ] All fifteen version files (fourteen JSON manifests and the README badge) have matching versions
- [ ] `git grep` for old version returns zero hits
- [ ] `npm run build-and-sync` succeeded
- [ ] Git tag created and pushed
- [ ] GitHub release created with notes
- [ ] `CHANGELOG.md` updated and pushed
- [ ] Pre-publish audit passed
- [ ] The tag's "Release (npm)" run is green, publish step included
- [ ] Exact npm version and `latest` both verified after publishing
- [ ] Discord notification run from `~/Scripts/memindex/` only after npm verification
- [ ] `git status` shows clean tree

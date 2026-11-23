# Contributing to MemIndex

Thank you for helping. This page explains how to send a change.

## Before you start

- Search the open issues and pull requests first.
- For a large change, open an issue and describe it before you write code.
- Report security problems privately. See [SECURITY.md](SECURITY.md).

## Set up

You need Node.js 20.12 or newer and Bun 1.1.31 or newer.

```
git clone https://github.com/imogenlabs/memindex.git
cd memindex
npm ci
npm run typecheck
npm run build
bun test tests
```

Builds and installs use the dependency versions in `plugin/bun.lock`. When deliberately
changing plugin dependencies, run `node scripts/gen-plugin-lockfile.cjs --update`
after generating the plugin manifest, review the lockfile diff, then rebuild and test.
Commit the manifest and lockfile; leave the built bundles to the plugin bundles workflow.

### Run your own build

MemIndex never runs or registers a worker, hook or MCP script from the folder you are in, so a cloned repository cannot run its code with your memory and keys. That includes this checkout. To try your build, do one of these:

- Set `MEMINDEX_WORKER_SCRIPT_PATH` to `plugin/scripts/worker-service.cjs` in your checkout (an absolute path). MemIndex uses that file first.
- Set `MEMINDEX_DEV_HOOK_SOURCE=1` and run the command from the checkout. The current folder is then used only when no MemIndex is installed: an installed copy always wins, whatever version the checkout claims. The same setting lets the integration installers read their files from the checkout.

Use a separate data folder for a development worker, for example `MEMINDEX_DATA_DIR=/tmp/mi-dev MEMINDEX_WORKER_PORT=38799`, so it never touches your real memory.

## Branches

Create a branch from `main`. Name it with a type, a slash and a short description:

| Type | Use it for |
|---|---|
| `feature/` | New behavior |
| `fix/` | A bug fix |
| `docs/` | Documentation only |
| `refactor/` | A change that keeps behavior the same |
| `test/` | Tests only |
| `chore/` | Tooling, dependencies, build |

Example: `fix/worker-empty-transcript`.

## Commits and pull request titles

Use [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`.

- `feat:` adds a feature. It raises the minor version.
- `fix:` fixes a bug. It raises the patch version.
- Add `!` after the type, or a `BREAKING CHANGE:` line in the body, for a breaking change. It raises the major version.
- `docs:`, `refactor:`, `test:`, `chore:`, `ci:` and `perf:` do not raise the version by themselves.

Write the summary in the imperative mood and keep it under 72 characters.

## Sign your work

Every commit needs a `Signed-off-by` line. Add it with `git commit -s`.

It states the [Developer Certificate of Origin](https://developercertificate.org/): you wrote the change, or you have the right to submit it, under the license of this project. We do not ask you to sign a separate agreement.

## Pull requests

- One pull request, one purpose.
- Run `npm run typecheck`, `npm run build` and the tests before you push.
- Do not commit the built files in `plugin/` (the worker, MCP server and other `.cjs` bundles with their maps, `plugin/ui`, `plugin/sqlite`). CI builds and tests them from your source, and after your pull request merges a workflow rebuilds them on `main` and commits them. CI fails a pull request that changes them. Manifests, `plugin/package.json` and `plugin/bun.lock` are still committed by `npm run build`.
- Do not edit `CHANGELOG.md`. Add one file under `changes/` named `<slug>.<kind>.md`; see `changes/README.md`. The release assembles them.
- Do not add code comments. Put explanations in `docs/`.
- A maintainer reviews every pull request. We squash-merge, and the title of the pull request becomes the commit message.

## Code of conduct

Everyone who takes part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Verify a change

Run tests and builds in an isolated verification environment with disposable
data, separate from installed plugins and live memory stores. From the
repository root:

```sh
npm ci
npm run typecheck
npm run test:worker-auth
npm run build
bun test tests
```

Run Bun tests from the repository root so `bunfig.toml` loads
`tests/preload.ts` before application modules. The preload isolates memory data
and guards filesystem operations while preserving discovery environment variables.
Installer suites that use fallback plugin discovery call `isolateInstallerDiscovery`
from `tests/installer-discovery-fixture.ts` to scope a temporary Claude config,
plugin-root overrides, and cached marketplace paths to their suite. Tests of
installed-folder resolution should pass an owned config directory to a child
process before importing modules that cache paths.

## Repository map

Every tracked top-level folder and each package under `integrations/` is listed
below. See [layout decisions and reference evidence](docs/repository-layout.md).
The [documentation index](docs/README.md) covers the guides in this checkout.
The [MemIndex product docs](https://memindex.ai/docs) are maintained separately.

- `.agents/` — Local plugin marketplace registration used by agent installers.
- `.claude-plugin/` — Claude Code plugin and marketplace manifests.
- `.claude/` — Maintainer commands and release skill.
- `.codex-plugin/` — Codex plugin manifest pointing to shared hooks, skills and search tools.
- `.cursor-plugin/` — Marketplace entries for the separate Cursor and Grok Bot plugins.
- `.github/` — CI, plugin bundle rebuild, npm release and Windows workflows, issue forms, the pull request template, Dependabot and release-note settings.
- `.grok-plugin/` — Grok Bot plugin manifest pointing to its skills and search configuration.
- `.qoder-plugin/` — Qoder plugin manifest pointing to shared hooks, skills and search configuration.
- `changes/` — One small file per unreleased change, assembled into the changelog at release; see its README.
- `docs/` — MemIndex operating guides, integration notes and implementation decisions.
- `fixtures/` — OpenCode MCP configuration fixture consumed by installer tests.
- `integrations/` — Agent integration packages and their manifests, installers, skills, tests and required notices.
- `integrations/cowork/` — Cowork hooks and skills for MemIndex hosting; see its README for API key and project setup.
- `integrations/cursor/` — Cursor plugin package with hooks, skills and search configuration.
- `integrations/dsh/` — DeepSeek Harness plugin packaging, transcript schema and required license notices.
- `integrations/grok-bot/` — Grok Bot plugin package with skills and search configuration.
- `integrations/hermes/` — Hermes Agent memory provider and setup guide.
- `integrations/omp/` — Oh My Pi lifecycle hook adapter and setup guide.
- `integrations/openclaw/` — OpenClaw memory integration, installers and tests.
- `integrations/pi/` — Pi extension license and provenance files required by its bundle and installer.
- `plugin/` — Distributed hooks, skills, observation modes and the built scripts and viewer. A workflow commits the built files after each merge; a pull request never does.
- `scripts/` — Build, release, safety checks and maintenance commands.
- `src/` — Worker, server, command line, agent integrations and viewer source.
- `tests/` — Automated regression tests, test helpers and isolated fixtures.
- `vitest/` — Focused local-worker authorization and installer regression tests.

Root files are kept for these purposes:

- `AGENTS.md` and `CLAUDE.md` — Contributor workflow and current project context.
- `README.md`, `CHANGELOG.md` and `SECURITY.md` — Product overview, MemIndex release history and security reporting.
- `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SUPPORT.md` — How to contribute, the community rules and where to get help.
- `.editorconfig` — Editor settings shared by every contributor.
- `LICENSE` and `NOTICE` — License terms and required attribution.
- `THIRD_PARTY_LICENSES` — The MIT license of the project that some of the branch handling is adapted from.
- `package.json` and `package-lock.json` — Package metadata, commands and pinned dependencies.
- `tsconfig.json`, `bunfig.toml` and `vitest.config.ts` — Compiler and test runner configuration.
- `tsconfig.server.json` — Typecheck of the hosted server alone, from its entry point
- `docker/` — Images for the hosted server and its Postgres, and the Docker end-to-end test
- `docker-compose.yml` — The hosted stack: server, note worker, queue and Postgres
- `.dockerignore` — Keeps local files out of the hosted server image
- `.gitignore`, `.gitattributes` and `.npmignore` — Source and package file boundaries.
- `.npmrc` — Package manager settings.

`.git/` is Git's local metadata and `node_modules/` holds installed dependencies;
neither is tracked product source. Build output such as `dist/` is generated.

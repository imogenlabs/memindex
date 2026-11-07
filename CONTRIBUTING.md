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

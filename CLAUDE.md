# MemIndex contributor guide

MemIndex gives coding agents persistent memory across sessions. It records
session activity, stores searchable observations, and supplies relevant context
to later sessions. The local worker serves the API and memory viewer; MemIndex
hosting keeps one memory across machines.

## Repository layout

- `src/`: worker, server, CLI, viewer, and integration source.
- `plugin/`: packaged hooks, scripts, skills, memory modes, and viewer assets.
- `integrations/`: agent-specific adapters and installation assets.
- `.claude-plugin/`, `.codex-plugin/`, `.cursor-plugin/`, `.qoder-plugin/`,
  `.grok-plugin/`, and `.agents/`: plugin manifests and discovery metadata.
- `tests/`, `vitest/`, and `fixtures/`: automated checks and fixtures.
- `scripts/`: build, packaging, and repository checks.
- `docs/`: architecture and development references.

## Build and test

Use Node.js 20.12 or newer, Bun 1.1.31 or newer, and uv. From the repository root:

```sh
npm ci
npm run typecheck
npm run build
npm test
```

`typecheck` checks both the worker and viewer. `build` regenerates packaged
artifacts in this checkout. Do not commit the built bundles under `plugin/`
(`plugin/scripts/*.cjs` and maps, `plugin/ui`, `plugin/sqlite`): after a merge to
`main` the "Plugin bundles" workflow rebuilds and commits them, and CI refuses a
pull request that changes them. Do not edit `CHANGELOG.md` either; add a
`changes/<slug>.<kind>.md` file (see `changes/README.md`).
Run tests from this root so `bunfig.toml` loads `tests/preload.ts`, which isolates
test data and guards filesystem operations. Keep fixtures in disposable temporary
directories; never point tests at an existing memory database.

Focused suites include `npm run test:sqlite`, `test:agents`, `test:search`,
`test:context`, `test:infra`, and `test:server`. Service-dependent checks need
their supporting services; see `docs/ci.md` and `docs/coverage-gate.md`.

## Run the local worker

Build first, then select the local port and start the worker:

```sh
export MEMINDEX_WORKER_PORT=38701
npm run worker:start
npm run worker:status
```

Open `http://localhost:38701` for the viewer. Memory is stored in `~/.memindex`
by default, including `memindex.db`. For development, set `MEMINDEX_DATA_DIR`
to a separate disposable directory before starting the worker. Use the same
environment for `npm run worker:stop`, `worker:restart`, and `worker:status`.
`npm run worker:logs` prints logs; `npm run worker:tail` follows them.

MemIndex never takes a worker, hook or MCP script from the current folder. So a
checkout worker that restarts itself, and every `npx memindex` command, uses
the installed copy unless you also set
`MEMINDEX_WORKER_SCRIPT_PATH="$PWD/plugin/scripts/worker-service.cjs"`, or set
`MEMINDEX_DEV_HOOK_SOURCE=1` on a machine with no installed copy. See
`CONTRIBUTING.md`.

`npm run dev` invokes `build-and-sync`, which updates installed plugin copies
and restarts their worker. Use `npm run build` for checkout-only builds.

## Code and commit conventions

- Follow the surrounding TypeScript, naming, and formatting conventions.
- Keep changes focused; add regression coverage when behavior changes.
- Preserve Apache-2.0 license headers and upstream attribution in `NOTICE`.
- Remove directory trees only with `removeTree(target, within)` from
  `src/shared/safe-remove.ts` or its script twin `scripts/safe-remove.cjs`.
- Keep secrets, machine-specific paths, and generated memory context out of Git.
- Use a descriptive branch and imperative commit subject. When work has an
  issue identifier, prefix the subject with that identifier.
- Update documentation when commands or user-visible behavior change.

## Open a pull request

Create a focused branch from `main`, make your changes, and run the relevant
checks above. Push your branch to your fork and open a pull request against
`imogenlabs/memindex` on `main`. Explain the problem, the resulting behavior,
and the checks run, including any failures or checks you could not run.
Respond to review feedback and keep the PR focused until maintainers accept it.

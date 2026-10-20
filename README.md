# MemIndex

Persistent memory for coding agents.

Your agent forgets everything when a session ends. MemIndex remembers it. It watches what the agent does, writes short notes about the work, and brings the right ones back at the start of the next session. Decisions, fixes and dead ends carry over, so you stop explaining the same project twice.

It works with Claude Code and Codex.

> **Status:** private. The rename is done: the plugin is `memindex`, memory lives in `~/.memindex`, and the worker listens on port 38777. There is no MemIndex install yet; install steps go here when it ships.

## What it does

- **Remembers across sessions.** Every session's work is saved as short observations and summaries in a local database.
- **Brings context back on its own.** A new session starts with the notes that matter for the project you are in.
- **Keeps long sessions going (Endless Mode).** When Claude Code compacts a long session, MemIndex writes the whole session down and Claude picks up exactly where it was, instead of from a short summary.
- **Lets the agent search its memory.** Three search tools work in steps: a short index first, then the timeline around a result, then full details only for what is needed. That keeps searches cheap.
- **Keeps everything on your machine.** Memory lives in a local SQLite database, with a local vector store for searching by meaning.
- **Shows you what it knows.** A local web viewer lists every session and observation.
- **Your memory is yours to take.** The Export button in the viewer, or `npx memindex export`, downloads all of it (or one project's) as one file that any MemIndex brings back in with `npx memindex import`.
- **Brings your memory with you.** Switching from another memory plugin? `npx memindex import` copies your existing memory in, with its original dates and projects, and the installer offers to do it when it finds one. Running it twice adds nothing twice.

## How it works

1. **Hooks** run when a session starts, when you send a message, after each tool call, and when a session ends. They hand what happened to the worker.
2. **The worker** is a small local service. It turns raw activity into observations and summaries and serves search.
3. **SQLite** stores sessions, observations and summaries.
4. **The vector store** lets search match meaning, not just exact words.
5. **The search tools** are what the agent calls to look things up.

## Local access

The local worker requires a private installation key before accepting changes. Hooks and the command line send it automatically. Open the viewer using the link from MemIndex to authorize changes there. Reading memory keeps its existing access rules.

The key is stored with owner-only permissions. This protects the HTTP interface; programs running under your account or as root can still read the key. See [local worker security](docs/local-worker-security.md).

## Requirements

- Node.js 20 or newer
- Bun (installed automatically if missing)
- uv, for the vector store (installed automatically if missing)
- Claude Code with plugin support, or Codex

## Development

```sh
npm install
npm run typecheck
npm run test:worker-auth
npm run build
bun test tests
```

## Repository map

Every tracked top-level folder and each package under `integrations/` is listed
below. See [layout decisions and reference evidence](docs/repository-layout.md).

- `.agents/` — Local plugin marketplace registration used by agent installers.
- `.claude-plugin/` — Claude Code plugin and marketplace manifests.
- `.claude/` — Maintainer commands, permissions and release skill.
- `.codex-plugin/` — Codex plugin manifest pointing to shared hooks, skills and search tools.
- `.codex/` — Maintainer workspace MCP configuration with machine-specific paths.
- `.cursor-plugin/` — Marketplace entries for the separate Cursor and Grok Bot plugins.
- `.github/` — CI, release and deployment workflows, issue templates and review instructions.
- `.grok-plugin/` — Grok Bot plugin manifest pointing to its skills and search configuration.
- `.qoder-plugin/` — Qoder plugin manifest pointing to shared hooks, skills and search configuration.
- `docker/` — Container build and startup scripts plus server end-to-end checks.
- `docs/` — Architecture, operating guides, reference material and documentation sources.
- `evals/` — Read-hook evaluation cases and fixtures, including historical blocking behavior.
- `fixtures/` — OpenCode MCP configuration fixture consumed by installer tests.
- `install/` — Hosted bootstrap installer assets and deployment configuration.
- `integrations/` — Agent integration packages and their manifests, installers, skills, tests and required notices.
- `integrations/cowork/` — Unlisted Cowork hook and skill package; its README describes its endpoint limitations.
- `integrations/cursor/` — Cursor plugin package with hooks, skills and search configuration.
- `integrations/dsh/` — DeepSeek Harness plugin packaging, transcript schema and required license notices.
- `integrations/grok-bot/` — Grok Bot plugin package with skills and search configuration.
- `integrations/hermes/` — Hermes Agent memory provider and setup guide.
- `integrations/omp/` — Oh My Pi lifecycle hook adapter and setup guide.
- `integrations/openclaw/` — OpenClaw memory integration, installers, skills and tests.
- `integrations/pi/` — Pi extension license and provenance files required by its bundle and installer.
- `plugin/` — Distributed hooks, built scripts, viewer, skills and observation modes.
- `scripts/` — Build, release, safety checks, maintenance commands and data-generation tools.
- `site/` — Marketing site, public documentation, assets and checkout pages.
- `src/` — Worker, server, command line, agent integrations and viewer source.
- `tests/` — Automated regression tests, test helpers and isolated fixtures.
- `vitest/` — Focused local-worker authorization and installer regression tests.

Root files are kept for these purposes:

- `AGENTS.md` and `CLAUDE.md` — Contributor workflow and current project context.
- `README.md`, `CHANGELOG.md` and `SECURITY.md` — Product overview, MemIndex release history and security reporting.
- `LICENSE` and `NOTICE` — License terms and required attribution.
- `package.json` and `package-lock.json` — Package metadata, commands and pinned dependencies.
- `tsconfig.json`, `bunfig.toml` and `vitest.config.ts` — Compiler and test runner configuration.
- `docker-compose.yml` — Local server container stack; test overlays live in `docker/`.
- `.gitignore`, `.gitattributes`, `.dockerignore` and `.npmignore` — Source, container and package file boundaries.
- `.npmrc` and `.markdownlint.json` — Package manager and Markdown lint settings.

`.git/` is Git's local metadata and `node_modules/` holds installed dependencies;
neither is tracked product source. Build output such as `dist/` is generated.

## License

Apache License 2.0. See [LICENSE](LICENSE).

MemIndex includes code from another Apache 2.0 project. Its copyright notice is kept in [NOTICE](NOTICE), as the license requires.

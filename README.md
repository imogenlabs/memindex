# MemIndex

MemIndex gives your coding agent a memory: it writes short notes about your work and brings the right ones back at the start of the next session.

```sh
npx memindex@latest install
```

The installer asks which agent and note writer you want, then starts everything. Restart your agent when it finishes.

## What you get

- **Your agent remembers.** Decisions, fixes and dead ends from past sessions show up when the next one starts, so you stop explaining the same project twice.
- **Memory that knows your branch.** Notes from the branch you are on come first. Pin a note (`npx memindex pin <id>`) and every session on that branch starts with it.
- **Long sessions that keep going.** With Endless Mode, Claude Code picks up exactly where it was after it compacts a conversation.
- **Search by meaning.** Ask for "the login timeout fix" and find the note even if it never uses those words. It runs on your machine.
- **Bring your history in.** Import Jira tickets with `npx memindex import jira --project KEY`, or move memory between machines with `npx memindex export` and `npx memindex import`.
- **Rules from your own habits.** `npx memindex distill` suggests CLAUDE.md and AGENTS.md rules and skills from what your memory keeps repeating. It changes nothing until you approve each one.
- **A viewer for everything it knows.** Browse every session and note in your browser, with the link the installer prints.
- **29 languages.** Have notes written in Korean, Portuguese, Arabic and more. See [Modes](#modes).
- **Yours to keep.** Memory lives on your computer, and you can export all of it any time.

## Works with

Claude Code, Codex, Grok Build, Muse Code, Cursor, OpenCode, Windsurf, Hermes Agent, OpenClaw, Antigravity CLI, Kimi Code, DeepSeek Harness and OMP record your sessions and bring context back. Claude Desktop, Copilot CLI, Goose, Roo Code, Warp and Pi can search the memory you already have. Each agent's page on [memindex.ai/docs](https://memindex.ai/docs) says exactly what it can do.

To install for one agent, name it: `npx memindex@latest install --ide codex-cli`. Check your setup any time with `npx memindex doctor`.

## Memory skills

The plugin ships 14 memory skills. Use `/import-jira`, `/import-reviews` or `/import-chats` to preview an import, `/distill` to choose rules from recurring notes, `/savings` to see tokens and estimated dollars saved, and `/pin` to keep a note at the top of the next session on this branch.

The other skills are `/mem-search`, `/how-it-works`, `/cloud-sync`, `/handoff`, `/knowledge-agent`, `/mode-creator`, `/timeline-report` and `/weekly-digests`. See the [skills reference](docs/hooks-and-integrations.md#9-plugin-skills-reference) for details.

## Modes

A mode decides what MemIndex writes down, and in which language. The default is `code`, which writes in English and records the work that matters for software projects.

| Mode | What it does |
| --- | --- |
| `code` | The default. Notes in English. |
| `code--chill` | Fewer notes. Keeps only what would be painful to rediscover: shipped features, fixed bugs, decisions and their reasons, gotchas. |
| `personal` | For everyday conversations rather than code: people, rules, preferences, commitments and decisions. |
| `code--<language>` | The same as `code`, with notes and summaries written in another language. 29 are built in. |

| Language | Mode | Language | Mode |
| --- | --- | --- | --- |
| Arabic | `code--ar` | Italian | `code--it` |
| Bengali | `code--bn` | Japanese | `code--ja` |
| Brazilian Portuguese | `code--pt-br` | Korean | `code--ko` |
| Chinese | `code--zh` | Norwegian | `code--no` |
| Czech | `code--cs` | Polish | `code--pl` |
| Danish | `code--da` | Romanian | `code--ro` |
| Dutch | `code--nl` | Russian | `code--ru` |
| Finnish | `code--fi` | Spanish | `code--es` |
| French | `code--fr` | Swedish | `code--sv` |
| German | `code--de` | Thai | `code--th` |
| Greek | `code--el` | Turkish | `code--tr` |
| Hebrew | `code--he` | Ukrainian | `code--uk` |
| Hindi | `code--hi` | Urdu | `code--ur` |
| Hungarian | `code--hu` | Vietnamese | `code--vi` |
| Indonesian | `code--id` |  | |

To switch, add the mode to `~/.memindex/settings.json`, then run `npx memindex restart`:

```json
{
  "MEMINDEX_MODE": "code--ko"
}
```

New notes use the new mode. Notes you already have stay as they were. Combine overrides with another `--`: `code--chill--ko` keeps fewer notes and writes them in Korean. Overrides apply from left to right.

## Private and local

- Memory is stored in `~/.memindex` on your computer. Nothing is sent to MemIndex unless you choose hosting.
- Notes are written by the service you pick during install (your Claude or Codex plan, Gemini, OpenRouter, or a model you run). That service sees the activity it is asked to summarize, under its own terms.
- Wrap anything in `<private>` tags and it stays out of your notes.
- The worker on your machine needs a private key before it accepts changes. See [local worker security](docs/local-worker-security.md).
- Usage reporting is off unless you turn it on.

## Hosting

Prefer not to run anything yourself? MemIndex hosting writes your notes on our server and keeps one memory across all your machines. Lite is $30 a month after a 30-day trial, Plus is $70, Power is $100, and Team is $40 a seat. Everything above works without it. See [memindex.ai/pricing](https://memindex.ai/pricing).

`npx memindex distill` groups hosted notes by meaning, keeping only notes that also share wording. If the server's search fails, it groups by shared words and says so in the run summary. Rules use the oldest decision's title, or a decision the notes state in their text, or else the oldest fix's title. Rules you have already applied are not proposed again.

## Learn more

- [Documentation](https://memindex.ai/docs): install, settings, every agent, privacy and troubleshooting
- [How it works](https://memindex.ai/docs/how-it-works)
- [Changelog](CHANGELOG.md)
- [Security](SECURITY.md)

Built by Imogen Labs. Licensed under Apache 2.0.

## How it works

1. **Hooks** run when a session starts, when you send a message, after each tool call, and when a session ends. They hand what happened to the worker.
2. **The worker** is a small local service. It turns raw activity into notes and summaries and serves search.
3. **SQLite** stores sessions, notes and summaries, and a local vector store lets search match meaning, not just exact words.
4. **The search tools** are what your agent calls to look things up: a short index first, then the timeline around a result, then full details only for what it needs.

## Requirements

- Node.js 20.12 or newer
- Bun (installed automatically if missing)
- One of the agents above

On Windows, install Git for Windows with Git Bash. If something looks off after an update, run `npx memindex repair` and restart your agent.

## Development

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
- `.gitignore`, `.gitattributes` and `.npmignore` — Source and package file boundaries.
- `.npmrc` — Package manager settings.

`.git/` is Git's local metadata and `node_modules/` holds installed dependencies;
neither is tracked product source. Build output such as `dist/` is generated.

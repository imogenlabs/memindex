<p align="center">
  <a href="https://memindex.ai"><img src="https://memindex.ai/brand/memindex-owl.svg" alt="MemIndex" width="120"></a>
</p>

<h1 align="center">MemIndex</h1>

<p align="center"><strong>Never start from zero again.</strong><br>
Memory for your coding agent. It remembers what you decided, fixed and tried, and brings it back when you need it.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/memindex"><img src="https://img.shields.io/npm/v/memindex?color=1a2340&label=npm" alt="npm version"></a>
  <a href="https://github.com/imogenlabs/memindex/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-1a2340" alt="License: Apache 2.0"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520.12-1a2340" alt="Node.js 20.12 or newer">
  <img src="https://img.shields.io/badge/works%20with-19%20agents-1a2340" alt="Works with 19 agents">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-you-get">What you get</a> ·
  <a href="#works-with">Works with</a> ·
  <a href="#private-and-local">Privacy</a> ·
  <a href="#hosting">Hosting</a> ·
  <a href="https://memindex.ai/docs">Docs</a>
</p>

Every new session, your coding agent starts from zero. It reads the same files again, asks the same questions again, and walks back into mistakes you already fixed together.

MemIndex watches the work, writes short notes about what mattered, and starts the next session with them. Your agent picks up where you left off.

<p align="center">
  <img src="https://memindex.ai/screens/viewer-timeline.png" alt="The MemIndex viewer showing decisions saved from code review, each with its source and a one-line summary" width="720">
</p>

## Quick start

```sh
npx memindex@latest install
```

The installer asks which agent you use and who should write your notes, then starts everything. Restart your agent when it finishes. Memory builds from your first prompt, and your second session in a project starts with it.

Open your memory in the browser any time:

```sh
npx memindex viewer
```

Something not right? `npx memindex doctor` checks your setup and says what to fix.

## What you get

- **Your agent remembers.** Decisions, fixes and dead ends from past sessions come back when the next one starts, so you stop explaining the same project twice.
- **Memory that knows your branch.** Notes from the branch you are on come first. Pin a note with `npx memindex pin <id>` and every session on that branch starts with it.
- **Long sessions that keep going.** With Endless Mode, Claude Code picks up exactly where it was after it compacts a conversation.
- **Search by meaning.** Ask for "the login timeout fix" and find the note even if it never uses those words. It runs on your machine.
- **Bring your history in.** Import Jira tickets, settled code-review decisions from GitHub, or past chats from other agents, so your agent starts out knowing your project.
- **Rules from your own habits.** `npx memindex distill` suggests project rules from what your memory keeps repeating. Nothing changes until you approve each one.
- **See everything it knows.** Browse every session and note in your browser.
- **29 languages.** Have your notes written in Korean, Portuguese, Arabic and more.
- **Yours to keep.** Memory lives on your computer, and you can export all of it any time.

## Works with

| Records your sessions and brings context back | Searches the memory you already have |
| --- | --- |
| Claude Code, Codex, Cursor, OpenCode, Windsurf, Grok Build, Muse Code, Hermes Agent, OpenClaw, Antigravity CLI, Kimi Code, DeepSeek Harness, OMP | Claude Desktop, Copilot CLI, Goose, Roo Code, Warp, Pi |

To set up one agent directly, name it: `npx memindex@latest install --ide codex-cli`. Each agent's page in the [docs](https://memindex.ai/docs) says exactly what it can do.

## Memory skills

Slash commands for the things you do with memory:

| Command | What it does |
| --- | --- |
| `/mem-search` | Search your memory |
| `/pin` | Keep a note at the top of every session on this branch |
| `/import-jira`, `/import-reviews`, `/import-chats` | Preview and run an import |
| `/distill` | Turn repeated decisions into project rules |
| `/savings` | See the tokens and money memory saved you |
| `/handoff` | Write a handoff so a fresh session continues the work |

More: `/how-it-works`, `/cloud-sync`, `/knowledge-agent`, `/mode-creator`, `/timeline-report`, `/weekly-digests`.

## Modes and languages

A mode decides what MemIndex writes down, and in which language. The default, `code`, writes in English and records the work that matters in software projects. `code--chill` keeps fewer notes, and `personal` is for everyday conversations rather than code.

To switch, set the mode in `~/.memindex/settings.json` and run `npx memindex restart`:

```json
{ "MEMINDEX_MODE": "code--ko" }
```

New notes use the new mode. Notes you already have stay as they were. Combine overrides with another `--`: `code--chill--ko` keeps fewer notes and writes them in Korean. Overrides apply from left to right.

<details>
<summary>All 29 languages</summary>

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

</details>

## Private and local

- Your memory is stored in `~/.memindex` on your computer. Nothing is sent to MemIndex unless you choose hosting.
- Notes are written by the service you pick: your Claude or Codex plan, Gemini, OpenRouter, or a model you run yourself. Only that service sees the activity it summarises.
- Wrap anything in `<private>` tags and it stays out of your notes.
- Usage reporting is off unless you turn it on.

More in [Privacy](https://memindex.ai/docs/privacy).

## Hosting

Prefer not to run anything yourself? MemIndex hosting writes your notes on our servers and keeps one memory across all your machines. Lite is $30 a month after a 30-day trial, Plus is $70, Power is $100, and Team is $40 a seat. Everything above works without it. See [pricing](https://memindex.ai/pricing).

## Learn more

- [Documentation](https://memindex.ai/docs): install, settings, every agent, privacy and troubleshooting
- [How MemIndex works](https://memindex.ai/docs/how-it-works)
- [Troubleshooting](https://memindex.ai/docs/troubleshooting)
- [What's new](https://github.com/imogenlabs/memindex/blob/main/CHANGELOG.md)
- [Report a security issue](https://github.com/imogenlabs/memindex/blob/main/SECURITY.md)
- [Contributing](https://github.com/imogenlabs/memindex/blob/main/CONTRIBUTING.md)

## Requirements

- Node.js 20.12 or newer
- Bun (installed for you if missing)
- One of the agents above

On Windows, install Git for Windows with Git Bash. If something looks off after an update, run `npx memindex repair` and restart your agent.

---

<p align="center">Built by <a href="https://imogenlabs.ai">Imogen Labs</a>. Licensed under Apache 2.0.</p>

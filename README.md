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
  <img src="https://img.shields.io/badge/works%20with-23%20agents-1a2340" alt="Works with 23 agents">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-you-get">What you get</a> ·
  <a href="#works-with">Works with</a> ·
  <a href="#memory-skills">Commands</a> ·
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

The installer asks which agent you use and [who should write your notes](https://memindex.ai/docs/providers), then starts everything. Restart your agent when it finishes. Memory builds from your first prompt, and your second session in a project starts with it. The [quick start](https://memindex.ai/docs/quick-start) walks through your first session, and the [install guide](https://memindex.ai/docs/install) covers every option.

Open your memory in the browser any time:

```sh
npx memindex viewer
```

Something not right? `npx memindex doctor` checks your setup and says what to fix. See [Troubleshooting](https://memindex.ai/docs/troubleshooting).

## What you get

- **Your agent remembers.** Decisions, fixes and dead ends from past sessions come back when the next one starts, so you stop explaining the same project twice. [How it works](https://memindex.ai/docs/how-it-works)
- **Memory that knows your branch.** Notes from the branch you are on come first. Pin a note with `npx memindex pin <id>` and every session on that branch starts with it. [Branches and pins](https://memindex.ai/docs/branches-and-pins)
- **Long sessions that keep going.** With Endless Mode, Claude Code picks up exactly where it was after it compacts a conversation. [Long sessions](https://memindex.ai/docs/long-sessions)
- **Search by meaning.** Ask for "the login timeout fix" and find the note even if it never uses those words. It runs on your machine. [Search your memory](https://memindex.ai/docs/search-your-memory)
- **Bring your history in.** Import [Jira tickets](https://memindex.ai/docs/import-jira), [settled code-review decisions from GitHub](https://memindex.ai/docs/import-github-reviews), or [past chats from other agents](https://memindex.ai/docs/import-past-chats), so your agent starts out knowing your project.
- **Rules from your own habits.** `npx memindex distill` suggests project rules from what your memory keeps repeating. Nothing changes until you approve each one. [Turn decisions into rules](https://memindex.ai/docs/distill-rules)
- **See everything it knows.** Browse every session and note in your browser with `npx memindex viewer`. [Your first week](https://memindex.ai/docs/first-week)
- **One memory on every machine.** With MemIndex hosting, Cloud Sync shares your notes between all your computers. [Sync your machines](https://memindex.ai/docs/sync-your-machines)
- **29 languages.** Have your notes written in Korean, Portuguese, Arabic and more. [Modes and languages](https://memindex.ai/docs/modes-and-languages)
- **Yours to keep.** Memory lives on your computer, and you can export all of it any time. [Export, import and move](https://memindex.ai/docs/export-import-move)

Linked Git worktrees save new notes under their repository's project, including worktrees kept outside the main checkout. Earlier worktree notes remain readable. [Project identity](docs/memory-pipeline.md#462-project-identity) explains the naming rules.

Sessions started in a system temporary root or a folder directly inside it save new notes under `unknown-project` unless a project name, configured environment, Git repository or MemIndex marker identifies the project. Deeper folders keep their usual names. This changes where new notes are saved; read scope stays the same.

## Works with

| Records your sessions and brings context back | Searches the memory you already have |
| --- | --- |
| [Claude Code](https://memindex.ai/docs/integration-claude-code), [Codex](https://memindex.ai/docs/integration-codex), [Cursor](https://memindex.ai/docs/integration-cursor), [OpenCode](https://memindex.ai/docs/integration-opencode), [Windsurf](https://memindex.ai/docs/integration-windsurf), [Grok Build](https://memindex.ai/docs/integration-grok-build), [Muse Code](https://memindex.ai/docs/integration-muse-code), [Muse agent](https://memindex.ai/docs/integration-muse-agent), [Devin](https://memindex.ai/docs/integration-devin), [Hermes Agent](https://memindex.ai/docs/integration-hermes), [OpenClaw](https://memindex.ai/docs/integration-openclaw), [Antigravity CLI](https://memindex.ai/docs/integration-antigravity-cli), [Kimi Code](https://memindex.ai/docs/integration-kimi-code), [DeepSeek Harness](https://memindex.ai/docs/integration-deepseek-harness), [OMP](https://memindex.ai/docs/integration-omp), [T3 Code](https://memindex.ai/docs/integration-t3-code), [Copilot CLI](https://memindex.ai/docs/integration-copilot-cli) | [Claude Desktop](https://memindex.ai/docs/search-only-connections#claude-desktop), [Goose](https://memindex.ai/docs/search-only-connections#goose), [Roo Code](https://memindex.ai/docs/search-only-connections#roo-code), [Warp](https://memindex.ai/docs/search-only-connections#warp), [Grok Bot](https://memindex.ai/docs/integration-grok-bot) (records chats only when it writes transcript files; see its page), [Pi](https://memindex.ai/docs/search-only-connections#pi) |

To set up one agent directly, name it: `npx memindex@latest install --ide codex-cli`. Each agent's name above links to its page, which says exactly what it records and how to set it up. All of them are on [Supported agents](https://memindex.ai/docs/agents).

## Memory skills

Slash commands for the things you do with memory. Type the command, or describe what you want and your agent picks the right one. Each command links to its guide: what it needs first, how to run it, and what you get.

| Command | What it does |
| --- | --- |
| [`/mem-search`](https://memindex.ai/docs/search-your-memory) | Searches your memory for earlier decisions, fixes and work, starting with a short list and reading only the notes that matter |
| [`/pin`](https://memindex.ai/docs/branches-and-pins) | Keeps a note at the top of every session on this branch, with an optional reason; the pin covers the whole project once the branch merges |
| [`/savings`](https://memindex.ai/docs/savings) | Shows estimated token and dollar savings, by day and by project |
| [`/handoff`](https://memindex.ai/docs/handoff) | Writes a `HANDOFF.md` with the goal, current state, files touched, failed attempts and next steps, so a fresh session can continue |
| [`/import-jira`](https://memindex.ai/docs/import-jira) | Brings a Jira project's tickets into memory; shows a preview with counts and cost, and imports only after you say yes |
| [`/import-reviews`](https://memindex.ai/docs/import-github-reviews) | Brings settled GitHub pull request review decisions into memory; shows a preview first, and imports only after you say yes |
| [`/import-chats`](https://memindex.ai/docs/import-past-chats) | Brings chats saved by Codex, Gemini or Claude Code into memory; shows a preview with the estimated cost first |
| [`/distill`](https://memindex.ai/docs/distill-rules) | Suggests rules for `CLAUDE.md` (and `AGENTS.md` if you have one) and step-by-step skills from what your memory keeps repeating; writes only the ones you pick |
| [`/knowledge-agent`](https://memindex.ai/docs/knowledge-agents) | Builds a focused collection of your notes on one topic, filtered by project, type, files or dates, and answers questions from it |
| [`/mode-creator`](https://memindex.ai/docs/modes-and-languages#write-your-own) | Walks you through making a custom mode, with its own note types and tags, then switches it on and checks that it works |
| [`/timeline-report`](https://memindex.ai/docs/project-history#timeline-report) | Writes a narrative report of a project's whole history from its timeline |
| [`/weekly-digests`](https://memindex.ai/docs/project-history#weekly-digests) | Writes one chapter for each week of a project's history, each building on the last |
| [`/how-it-works`](https://memindex.ai/docs/how-it-works) | Explains what MemIndex records, when memory starts showing up, and where your data lives |
| [`/cloud-sync`](https://memindex.ai/docs/sync-your-machines) | Checks whether syncing between your machines through MemIndex hosting is on, and explains how to turn it on |

Estimated savings assume that reading each note replaces repeating the work recorded for it. The report selects notes by creation date; it does not measure reuse or avoided work, and excludes capture, summarizing, retrieval and injected-context costs. Dollar estimates use input-token prices and do not represent a bill or a measured reduction in spending.

All of them on one page: [Slash commands](https://memindex.ai/docs/slash-commands). The same features from the terminal: [Command-line reference](https://memindex.ai/docs/command-line-reference).

## Modes and languages

A mode decides what MemIndex writes down, and in which language. The default, `code`, writes in English and records the work that matters in software projects. `code--chill` keeps fewer notes, and `personal` is for everyday conversations rather than code.

To switch, set the mode in `~/.memindex/settings.json` and run `npx memindex restart`:

```json
{ "MEMINDEX_MODE": "code--ko" }
```

New notes use the new mode. Notes you already have stay as they were. Combine overrides with another `--`: `code--chill--ko` keeps fewer notes and writes them in Korean. Overrides apply from left to right. To record something other than code, [write your own mode](https://memindex.ai/docs/modes-and-languages#write-your-own) or run `/mode-creator`. Every setting is in [Settings](https://memindex.ai/docs/settings).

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

- Your memory is stored in `~/.memindex` on your computer. Hosting is optional. [Where memory lives](https://memindex.ai/docs/how-it-works#where-memory-lives)
- Notes are written by the service you pick: your Claude or Codex plan, Gemini, OpenRouter, or a model you run yourself. Only that service sees the activity it summarises. [Who writes your notes](https://memindex.ai/docs/providers)
- Wrap anything in `<private>` tags and it stays out of your notes. Recognized secrets are replaced before anything is saved. [Private tags](https://memindex.ai/docs/private-tags) · [Secret filtering](https://memindex.ai/docs/secret-filtering)
- Anonymous usage reporting is on by default and goes to MemIndex's PostHog project. It reports feature use, version and platform, provider and model choices, counts, timings, token use, costs and scrubbed error diagnostics, never your notes, prompts or code. Turn it off with `npx memindex telemetry disable`, `DO_NOT_TRACK=1` or `MEMINDEX_TELEMETRY=off`. [Usage reporting](https://memindex.ai/docs/usage-reporting)

More in [Privacy](https://memindex.ai/docs/privacy).

## Hosting

Prefer not to run anything yourself? MemIndex hosting writes your notes on our servers and keeps one memory across all your machines. Lite is $30 a month after a 30-day trial, Plus is $70, Power is $100, and Team is $40 a seat. Everything above works without it. See [pricing](https://memindex.ai/pricing), [Hosting and plans](https://memindex.ai/docs/hosting-and-plans), [the Team plan](https://memindex.ai/docs/team-plan) and [Sync your machines](https://memindex.ai/docs/sync-your-machines).

## Learn more

- [Documentation](https://memindex.ai/docs): install, settings, every agent, privacy and troubleshooting
- [How MemIndex works](https://memindex.ai/docs/how-it-works)
- [Settings](https://memindex.ai/docs/settings)
- [Command-line reference](https://memindex.ai/docs/command-line-reference)
- [Backups and restore](https://memindex.ai/docs/backups-and-restore)
- [Troubleshooting](https://memindex.ai/docs/troubleshooting)
- [What's new](https://github.com/imogenlabs/memindex/blob/main/CHANGELOG.md)
- [Report a security issue](https://github.com/imogenlabs/memindex/blob/main/SECURITY.md)
- [Contributing](https://github.com/imogenlabs/memindex/blob/main/CONTRIBUTING.md)

## Requirements

- Node.js 20.12 or newer
- Bun (installed for you if missing)
- One of the agents above

On Windows, install Git for Windows with Git Bash. If something looks off after an update, run `npx memindex repair` and restart your agent. See [Updates and repair](https://memindex.ai/docs/updates).

If Windows reserves the usual worker port after a restart, MemIndex finds and remembers another available port. Run `npx memindex status` or `npx memindex doctor` to see the port in use. A port you set yourself is never replaced. If Windows refuses it, choose another value or remove `MEMINDEX_WORKER_PORT`, then run `npx memindex start`. See [Worker and network settings](docs/settings.md#5-worker-and-network-settings).

`npx memindex update`, `start`, and `restart` wait while your memory is being prepared. With a large memory, a safety copy and a one-time upgrade can take several minutes. Keep the command open when it says "Preparing your memory..."; it finishes when the worker is ready or reports a startup failure.

---

<p align="center">Built by <a href="https://imogenlabs.ai">Imogen Labs</a>. Licensed under Apache 2.0.</p>

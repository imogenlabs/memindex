# Changelog

## [1.1.0] — Recall before every message, Cloud Sync, and four more agents

Your agent now gets related memories before each message without having to
search, your memory can follow you between machines, and MemIndex works with
Grok Build, Muse Code, Antigravity and Cowork.

### Added

- **Recall before every message.** Before each prompt, MemIndex adds the most
  related past work: observations, session summaries and earlier prompts. It is
  on in personal mode and off in code mode; set `MEMINDEX_SEMANTIC_INJECT` to
  `true` or `false` to choose. Set `MEMINDEX_READ_ONLY=1` to recall without
  saving anything.
- **Cloud Sync.** `npx memindex sync connect`, `sync status` and
  `sync disconnect` keep one memory across all your machines through MemIndex
  hosting.
- **Bring your memory to hosting.** `npx memindex import` can now send existing
  local memory to a MemIndex hosting project.
- **Nothing lost when hosting is unreachable.** If the hosted server can't be
  reached, prompts, tool use and summaries wait on your computer and are sent
  when it comes back. You're told once per session while it is down.
- **Automatic snapshots.** The worker saves a checked copy of your memory
  database on a schedule. `npx memindex snapshot`, `snapshot list` and
  `snapshot restore` manage them.
- **Personal memory.** A personal mode that remembers the people, rules,
  preferences, commitments and decisions in everyday conversations, not just
  code. Prompt search now matches several words, not just one.
- **Grok Build and Muse Code.** `npx memindex grok` and `npx memindex muse`
  install hooks and memory search for each.
- **Antigravity.** Install MemIndex from the Antigravity plugin marketplace.
  Where Antigravity supports it, memory is added once at session start instead
  of on every model call, so its prompt cache keeps working.
- **Cowork.** The Cowork plugin now talks to MemIndex hosting.
- **Hosting offer.** Each session start shows one line about MemIndex hosting.
  Set `MEMINDEX_HOSTING_OFFER` to `false` to hide it.

### Fixed

- On Windows, hooks no longer flash a console window.
- A test run with a temporary home can no longer take over your real memory
  worker and write your sessions into a temporary folder.

### Removed

- **Running your own MemIndex server.** `memindex server start`, `stop`,
  `restart`, `status`, `api-key`, `keys rotate`, `worker start` and `jobs` are
  gone. Use MemIndex hosting to share memory between machines. The local worker
  is unchanged, and `memindex server` now manages the API keys of the local
  worker's REST API.
- **The Redis job queue.** `MEMINDEX_QUEUE_ENGINE`, `MEMINDEX_REDIS_URL`,
  `MEMINDEX_REDIS_HOST`, `MEMINDEX_REDIS_PORT`, `MEMINDEX_REDIS_MODE` and
  `MEMINDEX_QUEUE_REDIS_PREFIX` are no longer read.
- **The Grok Bot and CCS Align add-ons**, with their settings: every
  `MEMINDEX_GROK_BOT_*` and `MEMINDEX_CCS_ALIGN_*` key. These keys are now
  ignored if they're still in your settings file.

## [1.0.0] — First MemIndex release

MemIndex remembers what an agent did, so later sessions can find its work,
decisions and discoveries. This release line starts with MemIndex; the inherited
project's release history is not part of this changelog.

- Record sessions and tool activity through supported agent integrations.
- Search saved observations, surrounding history and session summaries.
- Browse and manage memory with the local viewer and command line.

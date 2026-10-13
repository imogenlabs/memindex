# Agent Mem

Persistent memory for coding agents.

Your agent forgets everything when a session ends. Agent Mem remembers it. It watches what the agent does, writes short notes about the work, and brings the right ones back at the start of the next session. Decisions, fixes and dead ends carry over, so you stop explaining the same project twice.

It works with Claude Code and Codex.

> **Status:** private. The rename is done: the plugin is `agent-mem`, memory lives in `~/.agent-mem`, and the worker listens on port 38777. There is no Agent Mem install yet; install steps go here when it ships.
>
> Agent Mem is built on [claude-mem](https://github.com/thedotmack/claude-mem) by Alex Newman (Apache-2.0). See `NOTICE`.

## What it does

- **Remembers across sessions.** Every session's work is saved as short observations and summaries in a local database.
- **Brings context back on its own.** A new session starts with the notes that matter for the project you are in.
- **Lets the agent search its memory.** Three search tools work in steps: a short index first, then the timeline around a result, then full details only for what is needed. That keeps searches cheap.
- **Keeps everything on your machine.** Memory lives in a local SQLite database, with a local vector store for searching by meaning.
- **Shows you what it knows.** A local web viewer lists every session and observation.

## How it works

1. **Hooks** run when a session starts, when you send a message, after each tool call, and when a session ends. They hand what happened to the worker.
2. **The worker** is a small local service. It turns raw activity into observations and summaries and serves search.
3. **SQLite** stores sessions, observations and summaries.
4. **The vector store** lets search match meaning, not just exact words.
5. **The search tools** are what the agent calls to look things up.

## Requirements

- Node.js 20 or newer
- Bun (installed automatically if missing)
- uv, for the vector store (installed automatically if missing)
- Claude Code with plugin support, or Codex

## Development

```sh
npm install
npm run typecheck
npm run build
bun test tests
```

## License

Apache License 2.0. See [LICENSE](LICENSE).

Agent Mem includes code from another Apache 2.0 project. Its copyright notice is kept in [NOTICE](NOTICE), as the license requires.

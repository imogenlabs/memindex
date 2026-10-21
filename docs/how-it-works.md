# How MemIndex works

MemIndex gives a coding agent a memory that survives between sessions. Four
parts do the work.

## Hooks

Each supported agent calls MemIndex at fixed moments. The Claude Code hook file
(`plugin/hooks/hooks.json`) registers Setup, SessionStart, UserPromptSubmit,
PreToolUse, PostToolUse, PostToolUseFailure, PreCompact, Stop and SessionEnd.
Every hook command ends in a wrapper that prints a one-line warning and exits
cleanly if it fails, so a broken hook never blocks the agent.

## The worker

The worker is a local HTTP process the hooks talk to. By default it listens on
`127.0.0.1` at port 38700 plus your user id modulo 100 (`MEMINDEX_WORKER_HOST`
and `MEMINDEX_WORKER_PORT` change that). `GET /api/health` reports whether it is
up. It starts on demand, writes what the hooks send into storage, and answers
search and context requests.

## Storage

Everything lives under `~/.memindex` unless `MEMINDEX_DATA_DIR` points
elsewhere: a SQLite database and `settings.json`. Search by meaning uses Chroma
and is on unless `MEMINDEX_CHROMA_ENABLED` is `false`.

## Notes

After a tool call or a turn, a model writes a short note about what happened.
`MEMINDEX_PROVIDER` picks which one does it; the default is `claude`. The code
for the Claude, Codex, Gemini, OpenRouter and OpenAI-compatible providers is in
`src/services/worker/`. A provider that fails or runs out of quota can fall back
to another from that list.

## Reading it back

At session start the worker builds a context block from recent notes and the
hook hands it to the agent. During a session the agent can search memory
through the MCP server in `src/servers/mcp-server.ts`.

## Two runtimes

`MEMINDEX_RUNTIME` is `worker` by default: everything above, on your machine.
Setting it to `server` sends the same events to the [server runtime](server.md)
instead.

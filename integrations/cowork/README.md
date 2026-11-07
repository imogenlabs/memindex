# MemIndex for Claude Cowork

Carry memory between Claude Cowork and your coding agents with MemIndex hosting.
Use the same hosted project in each agent to share what they learn.

## Connect your memory

Install **memindex-cowork** from the MemIndex marketplace. Use the **mem-setup**
skill to enter your MemIndex API key and the project ID from your MemIndex account.
The key needs permission to read memory and write events in that project.

You can also edit the plugin's `config.json`:

```json
{
  "apiKey": "<your MemIndex API key>",
  "projectId": "<project ID from your MemIndex account>"
}
```

The server defaults to `https://memindex.ai`. Set `apiBase` only when you need a
different MemIndex hosting address; use the origin without a path suffix.
Credentials are read in this order:

1. `MEMINDEX_API_KEY`, `MEMINDEX_PROJECT_ID`, and optional `MEMINDEX_API_BASE` environment variables.
2. `apiKey`, `projectId`, and `apiBase` in the plugin's `config.json`.
3. The same fields in `~/.memindex/settings.json`.

The hosted project ID is required. It is never inferred from a working folder.
Cowork containers are temporary: keep your configured plugin package private
and reinstall it to carry configuration into a new container. Never publish a
package containing your key.

Check the connection without revealing your key:

```sh
node scripts/memindex-hook.mjs status
```

## How memory works

The plugin sends session starts, prompts, tool use, agent completions, turn
boundaries and session ends to MemIndex. Hosting processes those events into
memory asynchronously. A new session receives prior memory from the configured
project; spawned agents receive memory relevant to their task. When an enabled
local MemIndex plugin is registered, it supplies context instead.

Use the **mem-search** skill to find prior work, or run:

```sh
node scripts/memindex-hook.mjs search "your query" --limit 20
```

Search reads the same hosted project, including memories from other agents.
The [API reference](V1-API.md) lists the requests this plugin makes.

## When hosting is unavailable

- Without both an API key and project ID, hooks do nothing.
- Failed event requests are saved in `~/.memindex/cowork-spool.jsonl`, with
  user-only file permissions, and retried on later successful events in batches of up to 200 events and 1 MiB.
  Only records for the configured project are retried. A temporary Cowork
  container can lose these pending events when it is discarded.
- Failed or empty context requests leave the agent's prompt unchanged.
- Requests have time limits; hook failures never require approval or stop the agent.

## Privacy and controls

Private tags and common secrets are removed before prompts and tool fields
are sent or spooled. Tool fields that are objects are cleaned value by value
before they are joined into text, so a quoted password in a file or a command is
removed too. Tool input and output fields are capped at 16,000 characters;
prompts are capped at 4,000. Review captured content before relying on automated
redaction for sensitive work.

`capture.skipTools` excludes named tools. Calls matching `mcp__memory__*` are
always excluded. The `inject.sessionStart` and `inject.agents` toggles control
context injection; `inject.maxChars` caps injected memory at 6,000 characters by
default.

Injected memory is written by members of the project, so the plugin treats it
as data: common secrets are removed from it, `<` and `>` are escaped so it cannot
close its `<memindex-context>` wrapper, and the agent call it adds memory to is
not approved for you. Your own permission rules for agents still apply.

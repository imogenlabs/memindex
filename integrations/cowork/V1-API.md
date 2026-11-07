# Cowork hosting API

All requests use the configured MemIndex hosting origin (default
`https://memindex.ai`), `Content-Type: application/json`, and
`Authorization: Bearer <MemIndex API key>`. Every request is scoped to the
configured `projectId`, shown in your MemIndex account.

| Request | Body | Purpose |
| --- | --- | --- |
| `POST /v1/events` | One event, as below | Capture each hook event for asynchronous memory generation |
| `POST /v1/events/batch` | An array of events, at most 200 and 1 MiB | Retry spooled events, oldest first |
| `POST /v1/context` | `{ "projectId": "…", "query": "optional task" }` | Retrieve recent memory at session start or relevant memory for an agent; also used by `status` without a query |
| `POST /v1/search` | `{ "projectId": "…", "query": "…", "limit": 20 }` | Search memory from the bundled CLI |

An event follows `CreateAgentEventSchema`:

```json
{
  "projectId": "<hosted project ID>",
  "sourceType": "hook",
  "eventType": "observation",
  "platformSource": "cowork",
  "contentSessionId": "<Cowork session ID>",
  "occurredAtEpoch": 1790000000000,
  "payload": {
    "session_id": "<Cowork session ID>",
    "tool_name": "Read",
    "tool_use_id": "<tool use ID>",
    "tool_input": "<cleaned input>",
    "tool_response": "<cleaned result>"
  }
}
```

`occurredAtEpoch` is Unix time in milliseconds. `contentSessionId` is null when
Cowork supplies no session ID. Event types are `session-start`, `session-init`,
`observation`, `subagent-stop`, `summarize`, and `session-end`; their payloads
carry the corresponding hook fields. The server links content sessions and
queues generation; the plugin does not wait for generation to finish.

Context responses contain a `context` string. Empty, malformed or failed reads
inject nothing. Search responses contain an `observations` array with `content`
and `projectId` fields. Search output includes only the configured project.
The plugin does not call the MCP, direct-memory or session-management endpoints.

Event failures are spooled for later retry. Network requests time out after
three seconds for events and status, or five seconds for context and search.
A replay may add one three-second request, except at session end, where replay
is deferred to keep within the five-second hook limit. Hook errors exit successfully so
Cowork can continue working.

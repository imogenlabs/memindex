# Muse Code integration contract

This records what was checked against the installed Muse Code 1.4.12
(1.4.12-R6909.1) without login or a model request. It is a development record;
a live authenticated session remains an acceptance check.

## Verified

- [Extending and automating](https://dev.meta.ai/docs/muse-code/extending#hooks)
  declares project hooks at `<project>/.muse/hooks.json`, user hooks in the
  settings `hooks` block, and managed hooks via `managed_hooks_path`. The hooks
  link is a section of that page, not a separate payload reference.
- The same page declares ordered `PostToolBatch` calls, and MCP settings under
  `mcp_servers`, with `transport: "stdio"`, `command`, `args`, and `env`.
- [Configuration and context](https://dev.meta.ai/docs/muse-code/configuration)
  gives the default settings path `~/.config/muse/settings.json`. The installed
  binary's bundled configuration instructions explicitly resolve
  `$XDG_CONFIG_HOME/muse/settings.json` when `XDG_CONFIG_HOME` is set, otherwise
  `$HOME/.config/muse/settings.json`. No `MUSE_CONFIG_DIR` override was found.
- An isolated `muse serve --provider echo --no-session-log` with stdin closed
  reported the temporary XDG settings path when rejecting malformed settings.
  Existing JSON requires root `schema_version: 1`; `{}` fails with
  `missing field schema_version`. A schema-1 document with hooks and stdio
  `mcp_servers` passed bootstrap. EOF starts no session and makes no model call.
- `muse plugins validate` accepted a compatibility bundle with
  `{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"cat","timeout":120}]}],"PostToolBatch":[{"hooks":[{"type":"command","command":"cat","timeout":120}]}]}}`.
  It resolved both events, a shell command, and `timeout_ms: 120000`, with
  `valid: true` and an empty diagnostics array.
- An isolated echo MSP `initialize`, `session/start`, and `hook/list` returned
  enabled user-origin `sessionStart` and `postToolBatch` handlers from the
  temporary settings file using that same grouped hook shape. No turn was
  submitted. This verifies actual user hook admission, beyond bootstrap.
- `muse plugins hook test` executed an isolated native plugin's SessionStart
  command using a fixture shaped as `{"event":"SessionStart","stdin":{...}}`.
  Its stdout
  `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"offline context"}}`
  produced `additional_contexts: ["offline context"]`, `status: "completed"`,
  and `effects: ["context"]`. This verifies the context output parser, not the
  runtime-produced input fixture.
- `muse schema generate-json-schema` and `generate-ts` exported the installed
  binary's offline MSP schema. It includes hook names/catalog entries but no
  command stdin payload schema. `muse trace inspect --help` only exposes recorded
  trace/session/run/task inputs. `muse plugins --help` exposes validation and a
  fixture-driven hook runner; there is no active `muse hooks` command family.
- The installed binary's serde field metadata contains
  `PostToolBatchCalltool_nametool_inputtool_use_idtool_response`; runtime literals
  contain `hook_event_nametool_callsPostToolBatch`. The hook executor also
  contains `MUSE_SESSION_ID` and `MUSE_THREAD_ID`. This is static binary evidence
  for names, not a captured runtime batch.

## Verification of the built integration

A fresh throwaway environment ran the source installer against the rebuilt
`plugin/scripts/worker-service.cjs`, with worker autostart disabled and the
worker endpoint set to loopback port 1. The test seeded the normal context cache
for the temporary project; it started no worker and contacted no model.

- A compatibility plugin containing the installer's exact generated hook groups
  passed `muse plugins validate` with `valid: true` and no diagnostics.
- Muse's native fixture runner executed the generated SessionStart command and
  accepted its `hookSpecificOutput`; the returned context was
  `AMEM65 verified native SessionStart context`, with terminal exit code 0.
- The native runner executed PostToolBatch with a constructed two-call payload.
  It completed with exit code 0 and wrote exactly two real spool entries, in
  call order: `read_file` / `native-call-1`, then `write_file` / `native-call-2`,
  both tagged `muse`. These are queued observations, not proof of worker-side
  model summarization or an authenticated Muse session.
- Starting an idle echo MSP session with the actual generated settings and MCP
  registration succeeded. `hook/list` reported all five user-source handlers
  enabled: SessionStart, UserPromptSubmit, PostToolBatch, Stop, and SessionEnd.

Raw stdout/stderr, settings, source harness, fixtures, and spool records are in
the temporary directory named by `/tmp/amem65-muse-native-path`. The reproducible
local harness is `/tmp/amem65-native-verify.py`. The runner supplied synthetic
stdin; it did not capture a live runtime-produced batch.

## Inferred and awaiting an authenticated session

The batch envelope is expected to contain `hook_event_name: "PostToolBatch"`
and `tool_calls`, whose ordered entries use `tool_name`, `tool_input`,
`tool_use_id`, and `tool_response`. Common `session_id` and `cwd` fields are
compatibility assumptions; the adapter also accepts the executor's
`MUSE_SESSION_ID` environment variable. SessionStart's `source` value and full
common payload have not been captured. The `user_input` prompt alias is accepted
based on a runtime literal next to `hook_event_name`; that prompt field remains
an inference rather than a captured event. An offline echo MSP `initialize` and
`session/start` creates an idle, ephemeral session but does not fire the
SessionStart hook before a turn is submitted; no turn was submitted.

User hook admission is verified through the MSP hook catalog. A real session
must still confirm startup context, one stored observation per batch call, and
MCP search answers.

## Local evidence

Raw CLI outputs, fixture/plugin files, schema exports, and isolated environment
values are retained outside the repository under the temporary directory named
in `/tmp/amem65-muse-contract-path`. Every invocation used a throwaway `HOME`,
`XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, and `XDG_STATE_HOME`, with
`MUSE_NO_AUTO_UPDATE=1` and `MUSE_LOGIN=0`. No real Muse, Claude, or MemIndex
configuration directory was read or modified by these Muse commands.

The integration owns its registrations through
`$XDG_CONFIG_HOME/muse/.memindex-install.json` (or the default config root).
This receipt records exact hook/MCP objects across runtime and data-directory
changes. Uninstall compares those complete objects, preserving foreign
replacements and commands that merely mention MemIndex. The receipt is written
before the single settings mutation and retains both prior and new identities
so a failed settings write cannot discard prior ownership.

Static binary byte offsets in this installed build:

```text
PostToolBatchCalltool_nametool_inputtool_use_idtool_response: 334881983
hook_event_nametool_callsPostToolBatch: 317529728, 321654040, 334879657
hook_event_nameSessionStartsource: 321904552
MUSE_SESSION_IDMUSE_THREAD_IDevent: 336274296
```

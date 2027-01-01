# MemIndex command-line reference

| Field | Value |
|---|---|
| Document | cli.md |
| Audience | Operator, Developer, Administrator |
| Topic type | Reference |
| Applies to | The current MemIndex release |
| Status | Current |

## 1. Purpose and scope

This document describes the commands of the `memindex` program. It gives the syntax, parameters, behavior, output, errors, side effects and security facts of each command. It does not describe the worker HTTP routes, the settings keys, the hook payloads or the server routes. Read [worker-api.md](worker-api.md), [settings.md](settings.md), and [hooks-and-integrations.md](hooks-and-integrations.md) for those.

## 2. Terms used in this document

| Term | Meaning |
|---|---|
| observation | One stored note about work an agent did in a session. |
| session | One run of an agent in one project. |
| project | The name MemIndex files observations under. See [project identity](memory-pipeline.md#462-project-identity) for naming and the temporary-folder catch-all. |
| worker | The local background process that stores observations and answers search on this computer. |
| server | MemIndex hosting: the shared copy of your memory that your machines connect to with an account key. |
| API key | A secret that starts with `mi_`. It authorizes a hook or a tool against a server. |
| runtime | The storage mode of an install: `worker` (local) or `server` (shared). |
| provider | The model service that writes observations from raw events. |
| integration | The files that connect one editor or agent to MemIndex. |
| hook | A command that an editor or agent runs on an event and that sends the event to MemIndex. |
| plugin | The MemIndex package that Claude Code loads. The installer copies it to the plugin directory. |
| data directory | The folder `~/.memindex`, or the folder set by `MEMINDEX_DATA_DIR`. |
| vector index | The search index that finds observations by meaning. It is stored in the data directory. |
| MCP | Model Context Protocol, the protocol editors use to call tools. |

## 3. How the command runs

### 3.1 Invocation

Run a command without a prior install:

```
npx memindex <command> [options]
```

The package declares the binary `memindex`. After a global install, run `memindex <command>`. This document writes every command with the `npx memindex` prefix, as the program help does.

### 3.2 Requirements

1. The launcher runs on Node 20.12 or later.
2. These commands run the worker script under Bun: `start`, `stop`, `restart`, `status`, `hook`, `adopt`, `project`, `cleanup`, `import`, `export`, `memory`, `transcript`, `server start`, `server stop`, `server restart`, `server status`, `server api-key`. They print "Bun not found." and exit 1 when Bun is missing.
3. `npx memindex install` installs Bun.
4. The commands `start`, `stop`, `restart`, `status`, `search`, `adopt`, `project`, `cleanup`, `transcript`, `memory`, `server` and `worker` MUST find an installed plugin. Without one they print "memindex is not installed." and exit 1.

### 3.3 First-word rules

1. With no argument, the program runs `install`.
2. If the first word starts with `-` and is not `-h`, `--help`, `-v` or `--version`, the program runs `install` with the whole line as its options.
3. `-h`, `--help` and `help` print the help text. `-v`, `--version` and `version` print the version.
4. For `install`, `update`, `upgrade`, `uninstall`, `remove`, `repair`, `prune`, `start`, `stop`, `restart`, `import` and `export`, the words `-h` or `--help` anywhere after the command name print the help text. The command does not run.
5. Command names are not case-sensitive.
6. An unknown command prints `Unknown command: <name>` and exits 1.
7. An error that no command handles prints `Fatal error: <message>` and exits 1.

The program has no option that applies to every command.

### 3.4 Data locations

| Item | Location |
|---|---|
| Data directory | `~/.memindex` (set `MEMINDEX_DATA_DIR` to change it) |
| Database | `memindex.db` in the data directory |
| Settings | `settings.json` in the data directory |
| Worker address | `127.0.0.1`, port `38700` plus (your user id modulo 100). On Windows the port is 39000 plus a slot from 0 to 499 taken from your profile folder. `MEMINDEX_WORKER_HOST` and `MEMINDEX_WORKER_PORT` override it. If Windows refuses the default port and no port is set, MemIndex picks a free port from 49000 to 65535 and saves it. `npx memindex status` shows the port in use. |
| Server base URL for the server runtime | `http://127.0.0.1:38877` plus (your user id modulo 100), so 38877 to 38976 on macOS and Linux. On Windows the port is 39500 plus a slot from 0 to 499 taken from your profile folder, so 39500 to 39999. `MEMINDEX_SERVER_PORT` overrides it. |
| Plugin directory | `plugins` under `~/.claude`, or under `CLAUDE_CONFIG_DIR` when that variable is set |

Secret redaction is on by default, including for existing installs through a one-time settings change. To turn it off afterwards, set `"MEMINDEX_REDACT_ENABLED": "false"` in `settings.json`. The environment override `MEMINDEX_REDACT_ENABLED=false` always turns it off. See [Redaction settings](settings.md#13-redaction-settings).

### 3.5 Integration identifiers

The option `install --ide` accepts these identifiers: `claude-code`, `cursor`, `grok`, `grok-bot`, `opencode`, `openclaw`, `omp`, `hermes`, `pi`, `dsh`, `windsurf`, `codex-cli`, `t3code`, `kimi`, `devin`, `muse`, `muse-agent`, `copilot-cli`, `antigravity`, `goose`, `roo-code`, `warp`.

The identifier `grok-bot` sets up a transcript watch only for Grok Bot agents that write transcript files. On a bot that keeps its chats in a `store.db`, setup installs no watch and says its chats cannot be recorded on this machine; the bot saves notes with the `save_memory` tool. See [7.15](hooks-and-integrations.md#715-grok-bot).

These aliases map to an identifier: `claude` to `claude-code`; `t3` and `t3-code` to `t3code`; `pi-mono` to `pi`; `deepseek-harness` to `dsh`.

## 4. Command index

| Command | Synopsis | Entry |
|---|---|---|
| `install` | Install the plugin and set up integrations, provider and runtime. | 5.1 |
| `update` | Reinstall from the newest release and keep saved settings. | 5.2 |
| `repair` | Rebuild the runtime and the plugin dependencies. | 5.3 |
| `uninstall` | Remove the plugin and every integration. Keep the data directory. | 5.4 |
| `version` | Print the version. | 5.5 |
| `help` | Print the command list. | 5.6 |
| `start` | Start the worker. | 5.7 |
| `stop` | Stop the worker. | 5.8 |
| `restart` | Restart the worker and verify the new process. | 5.9 |
| `status` | Show whether the worker runs. | 5.10 |
| `doctor` | Check the install and the runtime. | 5.11 |
| `viewer` | Open the memory viewer in a browser, signed in. | 5.33 |
| `prune` | Delete superseded plugin versions from the cache. | 5.12 |
| `telemetry` | Show, enable or disable anonymous usage analytics. | 5.13 |
| `server` | Manage the API keys of the local worker's REST API. | 5.14 |
| `worker` | Alias for `start`, `stop`, `restart` and `status`. | 5.15 |
| `search` | Search observations from the terminal. | 5.16 |
| `mcp` | Run the stdio MCP search server. | 5.17 |
| `hook` | Run one hook event. | 5.18 |
| `adopt` | Fold merged or removed git worktrees into the parent project. | 5.19 |
| `project` | Fold one project into another (`project merge`). | 5.20 |
| `projects` | Preview and apply session moves between projects (`projects plan-move`, `projects move`). | 5.20 |
| `cleanup` | Run the one-time observer-session cleanup. | 5.21 |
| `sync` | Keep your memory the same on every machine through MemIndex hosting. | 5.32 |
| `import` | Copy memory from a MemIndex export file or a SQLite memory database. | 5.22 |
| `import jira` | Turn Jira tickets into notes. | 5.22.1 |
| `import reviews` | Turn settled GitHub review threads into decision notes. | 5.22.2 |
| `import chats` | Bring past chats from Codex CLI, Gemini CLI or Claude Code into memory. | 5.22.3 |
| `export` | Save memory to a file that `import` reads. | 5.23 |
| `transcript` | Watch or import session transcripts. | 5.24 |
| `memory` | Store Claude Code memory notes as observations (`memory ingest`). | 5.25 |
| `savings` | `savings [--days <n>] [--project <name> \| --here] [--json]`: estimate what memory saved. | n/a |
| `pin` | `pin <id> [--why "<one line>"] [--branch <name> \| --project-wide]`: pin a note to a branch or the whole project. | n/a |
| `unpin` | `unpin <id> [--branch <name> \| --project-wide \| --all]`: remove a pin. Default is this git branch. | n/a |
| `unpromote` | `unpromote [--branch <name>]`: put promoted pins back on their branch (all branches when none is named). | n/a |
| `distill` | `distill [--project NAME] [--min-notes N] [--apply [--only 1,3 \| --yes]]`: propose rules from repeated notes. | n/a |
| `snapshot` | `snapshot [list \| restore <file-or-latest>]`: save, list or restore a copy of the memory database. | n/a |
| `gemini` | `gemini <install\|status\|uninstall>`: manage hooks for Gemini CLI. | n/a |
| `antigravity-cli` | Manage hooks and MCP search for the Antigravity CLI. | 5.26 |
| `kimi` | Manage hooks and MCP search for Kimi Code. | 5.27 |
| `t3` | Check or disable MemIndex in T3 Code. | 5.28 |
| `pi` | Manage the Pi extension. | 5.29 |
| `grok` | Manage hooks and MCP search for Grok Build. | 5.30 |
| `devin` | Manage hooks and MCP search for Devin. | 5.31.2 |
| `muse` | Manage hooks and MCP search for Muse Code. | 5.31 |
| `copilot-cli` | Manage hooks for Copilot CLI. | 5.31.1 |
| `codex trust-hooks` | Trust new or changed MemIndex hooks in Codex. | 5.34 |

## 5. Command reference

### 5.1 install

**Name:** `install`

**Synopsis:** Installs the plugin, registers it with Claude Code, installs the runtime, sets up integrations, saves the provider, and starts the worker.

**Syntax:**

```
npx memindex [install] [--ide <id>] [--provider <name>] [--model <id>]
              [--runtime worker|server] [--server-url <url>] [--dsh-profile <name>]
              [--no-auto-start] [--disable-auto-memory] [--status-line | --no-status-line] [--yes]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--ide` | string | No | Chosen at a prompt on a terminal. `claude-code` when no terminal is attached. | MUST be an identifier from section 3.5. |
| `--provider` | string | No | Chosen at a prompt on a terminal. Without a terminal: the provider saved in settings, or `claude` on a fresh install. | One of `claude`, `codex`, `gemini`, `openrouter`, `host`. |
| `--model` | string | No | None. | With `claude`: `haiku` (default), `sonnet` or `opus`, which follow the newest release of their tier. The older `claude-haiku-4-5-20251001`, `claude-sonnet-5` and `claude-opus-4-8` pins remain accepted. Any id is accepted when the Claude authentication method is `gateway`. With `codex`: saved as `MEMINDEX_CODEX_MODEL`; MUST NOT be empty. |
| `--runtime` | string | No | `worker` | `worker` or `server`. |
| `--server-url` | string | No | `http://127.0.0.1:38877` | A base URL. The MCP endpoint is the URL plus `/mcp`. |
| `--dsh-profile` | string | No | `web` | Used only for the `dsh` integration. |
| `--no-auto-start` | flag | No | Off | None. |
| `--yes` (also `-y`, `--non-interactive`) | flag | No | Off | Never asks a question, even on a terminal: every prompt takes its default or its flag. Prints the choices it made. Authorizes trusting MemIndex's Codex hooks; without a terminal and without this flag, hook trust stays unchanged. |
| `--disable-auto-memory` | flag | No | Off | Sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in Claude Code settings. |
| `--status-line` / `--no-status-line` | flag | No | Asked on a terminal; skipped without one | Sets, or skips, the Claude Code status line that shows whether memory is being saved. An existing `statusLine` is never replaced. |

The command ignores unknown options. `--provider host` sets up the host editor observer: `cursor`, or `grok-bot` when `--ide grok-bot` is set. The integrations `pi` and `dsh` MUST NOT be combined with `--runtime server`.

**Behavior:**

The command first prints one usage-reporting notice per install, including without a terminal: "MemIndex reports anonymous usage (which features you use, never your notes or code) to help us improve it. Turn it off: npx memindex telemetry disable". There is no telemetry question.

1. Check the flags. A bad `--provider`, `--runtime` or `--ide` value exits 1.
2. On a terminal, show the banner. Ask "Overwrite existing installation?" when an install exists.
3. Select integrations: the `--ide` value, a prompt on a terminal, or `claude-code` without a terminal.
4. Select the runtime from `--runtime` or a prompt. Without a terminal and without `--runtime`, use `worker`.
5. For `--runtime server`, save the runtime and the server URL (default `https://memindex.ai`). Print where to put the account key and project id. Make the key in your MemIndex account at memindex.ai/v1/account (it is shown once); the project id is on the same page.
6. Stop a running worker so that it does not outlive the file overwrite. When another process holds the worker port, the command prints a warning and continues.
7. Copy the plugin to the plugin directory and to the versioned cache. Register the marketplace and the plugin. Set `enabledPlugins["memindex@memindex"]` to `true` in Claude Code settings.
8. Check Bun and uv and install them when missing. Install the plugin dependencies. Download the tree-sitter command-line tool. A failure of the download prints a warning only.
9. Set up each selected integration. A failure of one integration does not stop the others. For Codex CLI, check hook trust and offer to trust new or changed MemIndex hooks, with yes selected by default. `--yes` accepts this offer; without a terminal and without `--yes`, print `npx memindex codex trust-hooks` and leave trust unchanged. Declining warns that Codex will not record memory until the hooks are trusted. If trust cannot be checked, say why and continue.
10. Offer the memory status line (Claude Code only): on a terminal, ask; with `--status-line`, set it. Nothing changes when `statusLine` already exists in Claude Code settings. Then apply the auto-memory choice. Without a terminal and without `--disable-auto-memory`, leave Claude Code memory enabled.
11. Save the provider. With `claude`, use the logged-in Claude account and clear the `ANTHROPIC_*` values in the file `.env` of the data directory. With `codex`, print "Run `codex login` before starting the worker." With `gemini` or `openrouter`, use the saved key or ask for it on a terminal.
12. Without a terminal, `gemini` and `openrouter` MUST have a key saved in settings or exported as `MEMINDEX_GEMINI_API_KEY` or `MEMINDEX_OPENROUTER_API_KEY`. Otherwise the install aborts.
13. Start the worker, unless `--no-auto-start` is set or the runtime is `server`. Without prompts (no terminal, or `--yes`), wait up to 45 seconds for `/api/health` to answer.
14. Print the next steps and the viewer address without the sign-in secret, with the command `npx memindex viewer` that opens the signed-in link. Without prompts, print the choices made before the install steps; if the worker did not answer in time, print "The worker did not become ready" with the command to run, and exit 1.

**Output:** Task lines per step and a summary block with `Version`, `Plugin dir` and `IDEs`. The status line is `Installation Complete` or `Installation Partial`. When the chosen note writer cannot work (no sign-in, or its program is missing), a warning gives the reason and the fix, and the last line reads `memindex installed, but it cannot write notes yet. See the warning above.` The exit code does not change, because chats are still recorded. On abort: `Installation Aborted: <category>`, the remediation and the cause.

**Errors:**

| Condition | Result |
|---|---|
| Unknown `--provider` | `Unknown --provider: <value>. Allowed: claude, codex, gemini, openrouter, host`. Exit 1. |
| Unknown `--runtime` | `Unknown --runtime: <value>. Allowed: worker, server`. Exit 1. |
| Unknown `--ide` | Lists the available identifiers. Exit 1. |
| Unknown Claude model | Error that lists the allowed aliases and legacy model ids. |
| Provider key missing, no terminal | Install aborts. Exit 1. |
| An integration fails, no terminal | `Installation Partial`. Exit 1. |
| The worker does not answer after a start without prompts | Says the worker is not ready and names `npx memindex start`. Exit 1. |
| An abort-level step fails | `Installation Aborted`. Exit 1. |
| User cancels the overwrite prompt | `Installation cancelled.` Exit 0. |

**Side effects:**

| Path | Change |
|---|---|
| `plugins/marketplaces/memindex/` in the plugin directory | Plugin copy and dependencies. |
| `plugins/cache/memindex/memindex/<version>/` | Versioned plugin copy, install marker, tree-sitter tool. |
| `known_marketplaces.json`, `installed_plugins.json` in the plugin directory | Registration. |
| `settings.json` in the Claude config directory | `enabledPlugins["memindex@memindex"]`. With `--disable-auto-memory`: `env.CLAUDE_CODE_DISABLE_AUTO_MEMORY`. With the status line accepted and none set before: `statusLine`. |
| `settings.json` in the data directory | Provider, model, runtime, server URL and server key. An unreadable file is moved aside and a new file starts. |
| `.env` in the data directory | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` set to empty (provider `claude`). |
| `last-install-error.json` in the data directory | Written when a run aborts; cleared after install or repair finishes. `doctor` reads any remaining record. |
| Files of each integration | See [hooks-and-integrations.md](hooks-and-integrations.md). |

The command also starts the worker process and downloads Bun, uv and the plugin dependencies.

**Security:** The command writes provider keys to `settings.json` in the data directory. The server key is saved with file mode 0600. The command does not copy exported environment secrets to disk. Only the provider you choose receives observation content.

**Example:**

```
npx memindex install --ide claude-code --provider claude --model claude-haiku-4-5-20251001
```

Result: `memindex installed successfully!`

**Related:** 5.2, 5.3, 5.4, 5.7, 5.22.

### 5.2 update

**Name:** `update` (alias `upgrade`)

**Synopsis:** Reinstalls from the newest release and keeps the saved provider and runtime.

**Syntax:**

```
npx memindex@latest update [--yes]
```

**Parameters:** Accepts the install options (5.1), including `--yes` to trust MemIndex's Codex hooks without asking.

**Behavior:**

1. Refresh the installed plugin with the supplied options, keeping completed setup and optional preferences.
2. Keep the saved provider unless `--provider` selects another. Legacy installs without a saved provider use `claude`. Ask only for missing provider credentials.
3. Keep a saved `worker` or `server` runtime, including the hosting connection, unless `--runtime` selects another. Use `worker` when no valid runtime is saved.
4. Repair MemIndex in every other agent tool it is set up in but that would no longer work after this update. The closing box gets one "Other tools" row naming the tools it repaired, and the title says "Update Partial" when anything is left for you. Below the box, only when they apply:

   ```text
   Needs you: Warp: its settings file is not valid JSON.
       File: ~/.warp/.mcp.json
       Fix it by hand, then run npx memindex@latest update.
   Not repaired: Codex CLI: codex plugin add failed: error: marketplace not found.
       Run: npx memindex install --ide codex-cli
   Not covered by update: DeepSeek Harness.
       If its memory stops working, run: npx memindex install --ide dsh
   ```

   - **Needs you** is a file only you can fix: a settings file that is not valid JSON, one in a folder update may not write, or a hook you changed that runs a MemIndex file that is gone (with the exact path to put in). Codex goes here when the `codex` command is not found. A tool update partly repaired is listed here only.
   - **Not repaired** is a tool update tried and could not repair, with the reason and the command to run.
   - **Not covered by update** names DeepSeek Harness when it is set up and this update put a new version in place.
   - **Needs you: Codex CLI: not updated, because the codex command is not on this terminal's PATH** appears when Codex has an older copy but `codex` cannot run from this terminal.
   - **Note:** appears when MemIndex itself runs from a version folder because its main copy is incomplete; run update again after the next release.
   - Roo Code is set up per project, so update and doctor check it only in the folder they run from.

   In detail, after the new release is in place, a tool counts as out of date when its settings name a missing MemIndex file or one inside a folder named by version, or run it from a Homebrew runtime inside a version folder.
   - Search settings are fixed in place. Only the out-of-date MemIndex path changes; comments, a server you switched off, its `env` and every other setting stay. This covers JSON settings (Cursor, Antigravity, Kimi Code, Devin, Copilot CLI, Warp, Muse Code, and Roo Code in the folder update runs from) and MemIndex's own block in YAML or TOML settings (Goose, Grok Build, Hermes). Only paths inside MemIndex's install folders count as MemIndex's; a path anywhere else, such as your own checkout, is left alone.
   - Hook commands that name an old copy are rewritten, and those tools are named with the rest.
   - Codex and T3 Code's own provider homes get a fresh copy of the plugin (`codex plugin add`) and nothing else in their settings changes; Hermes, Pi, OMP and OpenClaw re-run their own MemIndex setup. Each only when its copy is out of date.
   - A tool is reported as repaired only when a file changed or a second look finds it current. Nothing here stops the update.
   - Tools without MemIndex, and tools where MemIndex is current, are left alone. Nothing else is written into the folder update runs from.

`npx memindex@latest update` refreshes the installed plugin while keeping the saved
provider, model, runtime, hosting endpoint, credentials and optional preferences.
It asks only for missing provider credentials. Use `--ide` to refresh a specific
integration. Without `--ide`, update refreshes Claude Code and repairs the other
tools as behavior step 4 says, naming them in the closing box. DeepSeek Harness
is not repaired automatically; when it is set up and a new version went in, update names
`npx memindex install --ide dsh`. `npx memindex doctor` lists any tool still set up
for an older copy, hooks included.

New installs write the stable MemIndex folder
(`~/.claude/plugins/marketplaces/memindex/plugin`) into each tool's settings when its
dependencies are complete, and the PATH link to Node or Bun instead of a Homebrew
version folder, so their paths survive later releases.

For Codex CLI, one approval lasts through MemIndex updates. Codex ties an approval to the plugin that holds the hooks, and those are a small launcher that stays the same between releases. So Codex does not ask again when an update changes MemIndex's own code; it asks only when the launcher changes. The first update from 1.8.20 or older asks once more. Update still checks. Until the hooks are trusted, Codex records no memory. See `codex trust-hooks` (5.34).

You SHOULD use `@latest` so that `npx` fetches the newest release instead of a cached copy.

**Output:** Task lines and a summary labeled `Update Complete` or `Update Partial`, followed by the worker status. A completed update prints `memindex updated successfully!`, or `memindex updated, but it cannot write notes yet. See the warning above.` when the note writer cannot work.

**Errors:**

| Condition | Result |
|---|---|
| Saved provider is `gemini` or `openrouter` with no key, no terminal | Aborts. Exit 1. |
| Any `install` error | The same as `install`. |

**Side effects:** The same as `install`.

**Security:** The same as `install`.

**Example:**

```
npx memindex@latest update
```

**Related:** 5.1.

### 5.3 repair

**Name:** `repair`

**Synopsis:** Rebuilds the runtime and the plugin dependencies without changing settings or integrations.

**Syntax:**

```
npx memindex repair
```

**Parameters:** None.

**Behavior:**

1. Check Bun and uv. Install them when missing.
2. Recreate the versioned plugin cache when `package.json` is missing there.
3. Reinstall the plugin dependencies in the cache.
4. Download the tree-sitter command-line tool. A failure here aborts the repair.
5. Write the install marker.
6. Copy the plugin to the marketplace directory again. Reinstall its dependencies. Write its install markers.

**Output:** `memindex repair`, task lines, then `memindex repair complete.`

**Errors:**

| Condition | Result |
|---|---|
| An abort-level step fails | `Repair Aborted: <category>`, the remediation and the cause. Exit 1. |

**Side effects:** Rewrites the plugin cache and the marketplace directory. Downloads dependencies. Does not change `settings.json`.

**Security:** None beyond the downloads.

**Example:**

```
npx memindex repair
```

Result: `memindex repair complete.`

**Related:** 5.1, 5.11.

### 5.4 uninstall

**Name:** `uninstall` (alias `remove`)

**Synopsis:** Removes the plugin and every integration. Keeps the data directory.

**Syntax:**

```
npx memindex uninstall
```

**Parameters:** None.

**Behavior:**

1. On a terminal, ask "Are you sure you want to uninstall memindex?" (default no). When nothing is installed and no terminal is attached, print "Nothing to do." and stop.
2. Stop the worker. Wait 10 seconds at most. A worker that stays alive is named by process id, and the cleanup continues.
3. When the saved runtime is `server`, remove `MEMINDEX_RUNTIME`, `MEMINDEX_SERVER_URL`, `MEMINDEX_SERVER_API_KEY`, `MEMINDEX_SERVER_PROJECT_ID` and `MEMINDEX_SERVER_PREVIOUS_API_KEY_ID` from `settings.json` in the data directory.
4. Remove the DeepSeek Harness plugin. When this fails, keep the marketplace directory and set exit code 1.
5. Remove the marketplace directory, the plugin cache, the marketplace registration and the plugin registration.
6. Remove `enabledPlugins["memindex@memindex"]` from Claude Code settings. Remove `env.CLAUDE_CODE_DISABLE_AUTO_MEMORY` when its value is `1`.
7. Remove each line that starts with `alias memindex=` from `~/.bashrc`, `~/.zshrc` and the PowerShell profile `Documents/PowerShell/Microsoft.PowerShell_profile.ps1`.
8. Remove copies of the package in the `npx` cache, the folders `mcp-logs-plugin-memindex-*` in `~/.cache/claude-cli-nodejs`, and `~/.claude/plugins/data/memindex-memindex`.
9. Remove the integrations for T3 Code, Pi, Windsurf, OpenCode, OpenClaw, Codex CLI, Antigravity CLI, Kimi Code, Muse Code, OMP and Hermes Agent.

**Output:** Task lines, one "removed" line per integration, a note that the data directory is kept, and `memindex has been uninstalled.`

**Errors:**

| Condition | Result |
|---|---|
| DeepSeek Harness cleanup fails | Message names the failure. Exit 1. The other integrations are still removed. |
| User declines the prompt | `Uninstall cancelled.` Exit 0. |

**Side effects:** Deletes the files listed in Behavior. Stops the worker.

**Security:** The command does not delete the data directory. It holds all observations. You MUST run `rm -rf ~/.memindex` yourself to delete them.

**WARNING:** The command `rm -rf ~/.memindex` deletes all stored observations. The deletion is permanent.

**Example:**

```
npx memindex uninstall
```

**Related:** 5.1.

### 5.5 version

**Name:** `version` (also `-v` and `--version`)

**Synopsis:** Prints the plugin version.

**Syntax:**

```
npx memindex version
```

**Parameters:** None.

**Behavior:**

1. Read `version` from `plugin/.claude-plugin/plugin.json`. When the file is absent or has no version, read `package.json`.
2. Print it.

**Output:** One line with the version, for example `1.8.0`.

**Errors:** None.

**Side effects:** None.

**Security:** None.

**Example:** `npx memindex version` prints `1.8.0`.

**Related:** 5.6.

### 5.6 help

**Name:** `help` (also `-h` and `--help`)

**Synopsis:** Prints the command list and the integration identifiers.

**Syntax:**

```
npx memindex help
```

**Parameters:** None.

**Behavior:**

1. Print the help text with the version, the install commands, the runtime commands and the integration identifiers.

**Output:** The help text. Exit 0.

**Errors:** None.

**Side effects:** None.

**Security:** None.

**Example:** `npx memindex --help` prints a header line `memindex v1.8.0 — persistent memory for AI coding assistants`, then the command groups.

**Related:** 5.5.

### 5.7 start

**Name:** `start`

**Synopsis:** Starts the worker.

**Syntax:**

```
npx memindex start [--json]
```

**Parameters:** `--json` (flag, default off) prints the machine reply instead of one plain sentence. The same flag works for `stop`, `restart` and `status`.

**Behavior:**

1. Find the installed plugin and Bun. Exit 1 when either is missing.
2. Run the worker script with the argument `start`.
3. When the saved runtime is `server`, print `ready` and start nothing.
4. When the plugin is disabled in Claude Code settings (`enabledPlugins["memindex@memindex"]` is `false`), start nothing and exit 0.
5. Otherwise start the worker on the configured port and wait for it to answer.

**Output:** One JSON line with the fields `continue`, `status` and `suppressOutput`. `status` is `ready` or `error`. A `message` field appears when the worker is still warming ("Worker started; still warming up") or fails ("Failed to start worker: <reason>").

**Errors:**

| Condition | Result |
|---|---|
| Plugin not installed | `memindex is not installed.` Exit 1. |
| Bun not found | `Bun not found.` Exit 1. |
| Worker script missing | `Worker script not found at: <path>`. Exit 1. |
| Worker does not start | JSON line with `"status":"error"`. Exit 0. |

The exit code is 0 when the worker script runs. You MUST read the `status` field.

**Side effects:** Starts the worker process. Writes `worker.pid` and the log folder `logs` in the data directory. Creates the database on the first run.

**Security:** The worker listens on `127.0.0.1` unless `MEMINDEX_WORKER_HOST` changes it. The command removes host-tool variables and Anthropic credentials from the environment it passes to the worker. The worker reads the credentials again from `.env` in the data directory when it makes a model call.

**Example:**

```
npx memindex start
```

Result: `{"continue":true,"status":"ready","suppressOutput":true}`

**Related:** 5.8, 5.9, 5.10, 5.15.

### 5.8 stop

**Name:** `stop`

**Synopsis:** Stops the worker.

**Syntax:**

```
npx memindex stop [--json]
```

**Parameters:** `--json` (flag, default off), as for `start`.

**Behavior:**

1. Read the process id of the worker on the configured port.
2. Ask the worker to shut down over HTTP.
3. Wait for the port to free. The limit is 15 seconds (longer on Windows).
4. Delete `worker.pid` when it belongs to the stopped process.

**Output:** None on the terminal. The worker log records `Worker stopped successfully`.

**Errors:**

| Condition | Result |
|---|---|
| Plugin or Bun missing | As in 5.7. Exit 1. |
| Port still held after the wait | A warning in the worker log. Exit 0. |

The exit code is 0 when no worker runs.

**Side effects:** Ends the worker process. Deletes `worker.pid` when the process owned it.

**Security:** None.

**Example:** `npx memindex stop`

**Related:** 5.7, 5.9.

### 5.9 restart

**Name:** `restart`

**Synopsis:** Restarts the worker and verifies the new process.

**Syntax:**

```
npx memindex restart [--json]
```

**Parameters:** `--json` (flag, default off), as for `start`.

**Behavior:**

1. Read the old process id.
2. Ask the worker to restart. The old worker starts its successor when it frees the port.
3. If the successor does not appear, wait for the port to free and start a worker from the command.
4. Check `/api/health` for 30 seconds. The new worker MUST have a different process id and the version of this package.

**Output:** On success: `Worker restart verified (pid: <n>, version: <v>)`.

**Errors:**

| Condition | Result |
|---|---|
| New worker not verified in 30 seconds | `Worker restart verification failed (old pid: <n>, expected version: <v>, spawned script: <path>); <what was seen>`. Exit 1. |
| Spawn fails | `Failed to spawn worker daemon during restart.` Exit 1. |

**Side effects:** Ends and starts worker processes. Rewrites `worker.pid`.

**Security:** None.

**Example:** `npx memindex restart` prints `Worker restart verified (pid: 12345, version: 1.8.0)`.

**Related:** 5.7, 5.8.

### 5.10 status

**Name:** `status`

**Synopsis:** Shows whether the worker runs.

**Syntax:**

```
npx memindex status [--json]
```

**Parameters:** `--json` (flag, default off), as for `start`. With it, `status` prints `{"running":true,"pid":...,"port":...,"version":"..."}` or `{"running":false}`. A `noteWriterProblem` field is added when the worker runs but notes cannot be written.

**Behavior:**

1. Request `/api/health` from the worker. The wait limit is 3 seconds.
2. When the answer has a process id, print the facts.
3. When the port is in use but health does not answer, print that the worker is wedged or booting.
4. Otherwise print that the worker is not running.

**Output:** By default one sentence, for example `MemIndex is running (version 1.8.0, port 38777, process 4242).` or `MemIndex is not running. Start it with: npx memindex start`. When the worker runs but nothing can turn chats into notes (no sign-in, a missing program, or repeated failures), the next line is `Warning: Chats are recorded, but no notes are being written from them:` with the reason and the fix. This is the `Note writer` check of `doctor` (5.11). It is left out when note writing is paused (`MEMINDEX_OBSERVER_ENABLED=false`) and with the server runtime. Then, when a newer release is on npm, `MemIndex <latest> is out; this computer has <installed>. Update with: npx memindex@latest update`, or, when npm did not answer within 3 seconds, `Could not check for a newer MemIndex release.` Nothing is added when this computer has the latest release, or with `--json`. Where the worker's own report is shown (the worker script run by hand), it reads `Worker is running`, then the lines `PID`, `Port`, `Version`, `Uptime` (seconds) and `Worker path`, then a dependency hint and queue counts when they apply. Other outputs: `Worker port <n> is in use but health is unreachable (worker may be wedged or still booting)` and `Worker is not running`.

**Errors:** Plugin or Bun missing: exit 1 as in 5.7. Every worker state exits 0.

**Side effects:** One request to `https://registry.npmjs.org/memindex/latest` for the release check, without `--json`.

**Security:** None.

**Example:**

```
npx memindex status
```

Result: `Worker is running`, `  PID: 12345`, `  Port: 38777`.

**Related:** 5.7, 5.11.

### 5.11 doctor

**Name:** `doctor`

**Synopsis:** Checks every layer of the install and the runtime. It changes nothing.

**Syntax:**

```
npx memindex doctor
```

**Parameters:** None.

**Behavior:** Run these checks in order. Print one line per check with `✓` (ok), `!` (warning) or `✗` (failure).

| Check | Required | Failure or warning |
|---|---|---|
| Bun runtime | Yes | `bun` not found. |
| uv (vector search) | No | `uv` not found. The vector index is off. |
| Plugin installed | Yes | No plugin root, or missing dependencies. Run `repair`. |
| tree-sitter CLI | No | Missing or unusable. `smart_search` and `smart_outline` are off. |
| Marketplace runtime | Only when the marketplace copy is the active plugin root | Dependencies or install marker missing or stale. |
| Marketplace manifest | No | `.claude-plugin/marketplace.json` missing. |
| Codex hooks | No | OK when all MemIndex hooks are trusted. Otherwise warns with the number needing trust and `npx memindex codex trust-hooks`. Skipped when Codex is not installed; "could not be checked" when Codex cannot report trust. Neither case fails the run. |
| Other agent tools | No | OK when MemIndex is current in every other tool doctor checks, hooks included (Roo Code only in the folder doctor runs from). Otherwise warns with the tools set up for an older copy and `npx memindex@latest update`, and on its own line each file only you can fix (not valid JSON, a folder update may not write, a changed hook that runs a MemIndex file that is gone) with what to do. |
| Worker daemon | No | No answer from `/api/health` within 3 seconds, or unhealthy. |
| Note writer | Yes | The note-writing provider cannot work: no Claude login or key, an expired login, a Claude command that will not launch, a selected provider with no key or model (it names the Claude fallback and whether that works), a missing Codex CLI, or a writer that has failed repeatedly (the last error is shown). |
| Worker dependencies | No | Lists Bun, uv, the tree-sitter CLI, whether the data folder is writable, and what the running worker reports as missing. Any gap is printed as `PROBLEM:`. |
| Chroma child exits, Chroma prewarm, Chroma collection | No | The worker reports vector-index crashes, a paused or stopped uv prewarm, or a rebuilt collection. |
| Git Bash (Windows) | Yes, Windows only | Git for Windows bash not reachable. |
| Last install error | No | `last-install-error.json` exists in the data directory. |
| Chroma processes | No | Orphaned vector-index processes exist. Not checked on Windows. |

**Output:** The check lines, then `All required checks passed.` or `<n> required check(s) failed — see remediation above.`

**Errors:**

| Condition | Result |
|---|---|
| A required check fails | Exit 1. |
| All required checks pass | Exit 0. A stopped worker never fails the run. |

**Side effects:** No settings are changed. The command reads files, calls `/api/health` and `/api/admin/doctor`, and briefly starts Codex's app-server to read hook trust.

**Security:** The command prints paths and versions. It prints no key.

**Example:**

```
npx memindex doctor
```

**Related:** 5.3, 5.10.

### 5.12 prune

**Name:** `prune`

**Synopsis:** Deletes superseded plugin versions from the cache.

**Syntax:**

```
npx memindex prune [--dry-run] [--keep <n>]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--dry-run` | flag | No | Off | Print the plan. Delete nothing. |
| `--keep` | integer | No | 2 | A whole number of 1 or more. |

**Behavior:**

1. Read the version folders in `plugins/cache/memindex/memindex/`.
2. Keep the newest `n` usable versions.
3. Also keep: the version a live worker reports, the version in `installed_plugins.json`, the version the worker resolver launches, the running installer's version, versions with live Claude Code `.in_use` records, and the newest version whose dependencies are complete. An unreadable `.in_use` directory is kept conservatively.
4. Do not count folders marked `.orphaned_at` toward `n`.
5. When a worker runs and its version is unreadable, remove nothing.
6. Delete the other versions. Report each version that the command fails to delete, with the reason.

**Output:** `Cache root`, `Keeping`, `Protected`, `Keep`, `Would remove` (dry run) or `Kept` and `Removed`, then `Pruned <n> stale version(s).`

**Errors:**

| Condition | Result |
|---|---|
| Unknown argument | `Unknown argument: <arg>` and the usage line. Exit 1. Nothing is deleted. |
| Bad `--keep` value | `Invalid --keep value: <value>. Use a whole positive integer.` Exit 1. |

**Side effects:** Deletes version folders in the plugin cache.

**Security:** None.

**Example:**

```
npx memindex prune --dry-run
```

**Related:** 5.1, 5.11.

### 5.13 telemetry

**Name:** `telemetry`

**Synopsis:** Shows, enables or disables anonymous usage reporting to MemIndex's PostHog project. Reporting is on by default.

**Syntax:**

```
npx memindex telemetry [status|enable|disable]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| subcommand | string | No | `status` | `status`, `enable` or `disable`. |

**Behavior:**

1. `status`: print the state, the deciding setting, the install id and the config path. The command never creates the file.
2. `enable`: require a terminal. Show every event name and field. Ask for confirmation. Save `enabled: true` and the install id.
3. `disable`: save `enabled: false`. Keep the install id. This choice continues to override the default on later runs and installs.

The first matching rule decides the state:

1. `DO_NOT_TRACK` set to a value other than empty, `0` or `false`: off.
2. `MEMINDEX_TELEMETRY=0`, `false` or `off`: off.
3. No usable project key: off.
4. CI (`CI` set) or tests (`NODE_ENV=test`, `BUN_TEST` set or `bun test`): off unless `MEMINDEX_TELEMETRY=1`, `true` or `on`.
5. `MEMINDEX_TELEMETRY=1`, `true` or `on`: on.
6. A saved `telemetry.json` choice: use `enabled: false` or `enabled: true`.
7. Otherwise: on.

Use `DO_NOT_TRACK=1`, `MEMINDEX_TELEMETRY=off` or `npx memindex telemetry disable` to turn reporting off. An explicit environment setting of `MEMINDEX_TELEMETRY=1`, `true` or `on` overrides a saved disable choice, but never `DO_NOT_TRACK` or a missing key. `MEMINDEX_TELEMETRY_KEY` overrides the built-in public PostHog project key. While the built-in key remains `POSTHOG_PROJECT_KEY_PENDING`, it is unusable and nothing is sent without an environment key.

**Output:** `Telemetry: ENABLED` or `Telemetry: DISABLED`, `Decided by:`, `Install ID:`, `Config file:`, `Docs:`.

**Errors:**

| Condition | Result |
|---|---|
| `enable` without a terminal | `telemetry enable requires an interactive terminal (consent prompt).` Exit 1. |
| Unknown subcommand | Usage text. Exit 1. |
| `DO_NOT_TRACK` is set | Telemetry stays off after `enable`. The command prints a warning. |

**Side effects:** `enable` and `disable` write `telemetry.json` in the data directory.

**Collected data:** Events carry a random install id, version and platform details, feature use, provider and model choices, counts, timings, token use and costs. Error reporting includes scrubbed error types, messages and stacks. PostHog derives coarse location from the request address; the raw address is discarded. Notes, prompts, source code, file paths, project names, git remotes, search queries and keys are excluded from usage events. Property allowlisting and error scrubbing remain in force. See the [full event and field list](features.md#6-telemetry).

**Example:**

```
npx memindex telemetry disable
```

Result: `Telemetry disabled.`

**Related:** 5.1.

### 5.14 server

**Name:** `server`

**Synopsis:** Manages the API keys of the local worker's REST API.

**Syntax:**

```
npx memindex server api-key create|list|revoke ...
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| subcommand | string | Yes | None | `api-key`. |

**Behavior:** Dispatch to `api-key`, described below.

**Output:** See the subcommand.

**Errors:**

| Condition | Result |
|---|---|
| No subcommand | Usage text. Exit 1. |
| Unknown subcommand | `Unknown server command: <name>` and usage. Exit 1. |

**Side effects:** See the subcommand.

**Security:** The subcommand runs on this computer and opens its local database.

**Example:** `npx memindex server api-key list`

**Related:** None.

**Subcommand:** `server api-key`

**Name:** `server api-key`

**Synopsis:** Creates, lists and revokes API keys in the local database of this computer.

**Syntax:**

```
npx memindex server api-key create [--name <text>] [--team <id>] [--project <id>] [--scope <a,b>]
npx memindex server api-key list
npx memindex server api-key revoke <id>
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `create`, `list`, `revoke` | string | Yes | None | Exactly one. |
| `--name` | string | No | `server-api-key` | `create` only. |
| `--team` | string | No | None | `create` only. |
| `--project` | string | No | None | `create` only. |
| `--scope`, `--scopes` | string | No | `memories:read,memories:write` | Comma-separated. `create` only. |
| `<id>` | string | Yes (`revoke`) | None | An existing key id. |

**Behavior:**

1. Run the worker script with `server api-key`. It opens `memindex.db` in the data directory.
2. `create`: make a key that starts with `mi_`, store its hash and prefix, write an audit entry, and print the key once.
3. `list`: print every key without its secret.
4. `revoke`: mark the key revoked.

**Output:**

- `create`: JSON with `id`, `key`, `name`, `teamId`, `projectId`, `scopes`.
- `list`: a JSON array. Each item has `id`, `name`, `prefix`, `teamId`, `projectId`, `scopes`, `status`, `lastUsedAtEpoch`, `expiresAtEpoch`, `createdAtEpoch`.
- `revoke`: JSON with `id` and `status`.

**Errors:**

| Condition | Result |
|---|---|
| Unknown subcommand | `Unknown server api-key subcommand: <name>`. Exit 1. |
| `revoke` without an id | `Usage: worker-service server api-key revoke <id>`. Exit 1. |
| Key id not found | `API key not found: <id>`. Exit 1. |

**Side effects:** Writes the table of API keys and the audit log in `memindex.db`.

**Security:** The command shows the full key once, at creation. The database stores only a hash. `list` never prints a secret. Keys for MemIndex hosting are not managed here; they come with your hosting account.

**WARNING:** You MUST copy the key from the `create` output. The command cannot show it again.

**Example:**

```
npx memindex server api-key create --name ci --scope memories:read
```


### 5.15 worker

**Name:** `worker`

**Synopsis:** Alias for `start`, `stop`, `restart` and `status`.

**Syntax:**

```
npx memindex worker start|stop|restart|status
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| subcommand | string | Yes | None | `start`, `stop`, `restart` or `status`. |

**Behavior:**

1. Run the command with the same name: 5.7, 5.8, 5.9 or 5.10.

**Output:** The output of the matching command.

**Errors:**

| Condition | Result |
|---|---|
| No or unknown subcommand | `Unknown worker command: <name>` and `Usage: npx memindex worker start|stop|restart|status`. Exit 1. |

**Side effects:** The same as the matching command.

**Security:** None.

**Example:** `npx memindex worker status`

**Related:** 5.7, 5.8, 5.9, 5.10.

### 5.16 search

**Name:** `search`

**Synopsis:** Searches observations from the terminal.

**Syntax:**

```
npx memindex search <query>
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `<query>` | string (one or more words) | Yes | None | The command joins the words with single spaces. |

**Behavior:**

1. Find the installed plugin.
2. Send `GET /api/search?query=<query>` to the worker.
3. Print the JSON answer with two-space indentation.

**Output:** The JSON response of the route. The fields are defined in [worker-api.md](worker-api.md).

**Errors:**

| Condition | Result |
|---|---|
| No query | `Usage: npx memindex search <query>`. Exit 1. |
| Worker not running | `Worker is not running.` and `Start it with: npx memindex start`. Exit 1. |
| HTTP 404 | `Search endpoint not found. Is the worker running?` Exit 1. |
| Other HTTP error | `Search failed: HTTP <status>`. Exit 1. |
| Answer is not JSON | `Search failed: invalid JSON response (<reason>)`. Exit 1. |

**Side effects:** One HTTP request to the worker. No file is written.

**Security:** The command sends no credential header. It reads the worker address from settings. Use [mcp-tools.md](mcp-tools.md) or [worker-api.md](worker-api.md) for filters.

**Example:**

```
npx memindex search "retry logic in the upload queue"
```

**Related:** 5.17.

### 5.17 mcp

**Name:** `mcp`

**Synopsis:** Runs the stdio MCP search server.

**Syntax:**

```
npx memindex mcp
```

**Parameters:** None.

**Behavior:**

1. Find `plugin/scripts/mcp-server.cjs` in the package.
2. Run it with the current Node binary. Connect standard input and output to it.
3. Exit with the exit code of the server.

**Output:** MCP protocol messages on standard output. Tool names are in [mcp-tools.md](mcp-tools.md).

**Errors:**

| Condition | Result |
|---|---|
| Script missing | `MCP server script not found at: <path>`. Exit 1. |
| Process fails to start | `Failed to start MCP server: <reason>`. Exit 1. |

**Side effects:** Starts one child process.

**Security:** The command removes host-tool variables and Anthropic credentials from the environment before it starts the child process.

**Example:** An editor MCP configuration uses the command `npx` with the arguments `memindex mcp`.

**Related:** 5.16.

### 5.18 hook

**Name:** `hook`

**Synopsis:** Runs one hook event.

**Syntax:**

```
npx memindex hook <platform> <event>
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `<platform>` | string | Yes | None | `claude-code` (or `claude`), `codex`, `cursor`, `kimi`, `grok`, `devin`, `muse`, `copilot-cli`, `windsurf`, `antigravity-cli` (or `antigravity`), `raw`. An unknown value is handled as `raw`. |
| `<event>` | string | Yes | None | `context`, `session-init`, `session-init-context`, `observation`, `summarize`, `session-end`, `user-message`, `file-edit`, `file-context`, `subagent-context`. An unknown event does nothing and succeeds. |

**Behavior:**

1. Run the worker script of the package under Bun with `hook <platform> <event>`.
2. Read one JSON payload from standard input.
3. Convert the payload with the adapter of the platform.
4. Run the handler of the event.
5. Write the reply for the host to standard output.
6. Exit with the exit code of the handler. The code is 0 on success.

**Output:** The reply format of the platform. For the `context` event: the observations to inject.

**Errors:**

| Condition | Result |
|---|---|
| `<platform>` or `<event>` missing | `Usage: memindex hook <platform> <event>`. Exit 1. |
| Bun or worker script missing | Message. Exit 1. |
| Malformed JSON or missing transcript | The hook reports the problem to the host without blocking it. |
| Worker unavailable | The hook reports it to the host without blocking it. |

**Side effects:** Stores or spools events for the worker.

**Security:** The command reads the payload from standard input only. See [hooks-and-integrations.md](hooks-and-integrations.md).

**Example:**

```
echo '{"session_id":"s1","cwd":"/work/app","prompt":"fix the login bug"}' | npx memindex hook claude-code session-init
```

**Related:** [hooks-and-integrations.md](hooks-and-integrations.md).

### 5.19 adopt

**Name:** `adopt`

**Synopsis:** Folds merged or removed git worktrees into the parent project.

**Syntax:**

```
npx memindex adopt [--dry-run] [--branch <name>]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--dry-run` | flag | No | Off | Count only. Change nothing. |
| `--branch` | string | No | None | A branch name. A missing value prints usage and exits 1. |

**Behavior:**

1. Pass the current folder to the worker script as `--cwd`.
2. Find the main repository and its worktrees with git.
3. Select each worktree whose head is an ancestor of the main line. With `--branch`, select only the worktree on that branch.
4. Without `--branch`, also select worktree projects whose checkout no longer exists.
5. Set `merged_into_project` on the observations and summaries of each selected project. Rows keep their original `project` value.
6. Update the vector index. Retry failures at the next run.

**Output:** `Worktree adoption (dry-run)` or `(applied)`, then the lines `Parent project`, `Repo`, `Worktrees scanned`, `Merged branches`, `Orphaned worktrees`, `Observations adopted`, `Summaries adopted`, `Chroma docs updated`, `Chroma sync failures` (when above 0) and one `!` line per error.

**Errors:**

| Condition | Result |
|---|---|
| `--branch` without a value | `Usage: adopt [--dry-run] [--branch <branch>] [--cwd <path>]`. Exit 1. |
| Folder is not a git repository, or no database | Zero counts. Exit 0. |

**Side effects:** Updates rows in `memindex.db`. Patches the vector index.

**Security:** The command deletes nothing.

**Example:** `npx memindex adopt --dry-run`

**Related:** 5.20.

### 5.20 project

**Name:** `project` (subcommand `merge`)

**Synopsis:** Folds the observations of one project into another project.

**Syntax:**

```
npx memindex project merge <from> <into> [--dry-run]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `<from>` | string | Yes | None | MUST differ from `<into>`. |
| `<into>` | string | Yes | None | MUST differ from `<from>`. |
| `--dry-run` | flag | No | Off | Count only. |

**Behavior:**

1. When a worker runs, send `POST /api/projects/merge` to it. The wait limit is 10 minutes.
2. When no worker answers, run the merge in the command process.
3. Set `merged_into_project` to `<into>` on the observations and summaries of `<from>`. Skip rows already merged elsewhere.
4. Update the vector index.
5. Roll back the merge on a database error.

**Output:** `Project merge (applied)` or `(dry-run, no changes made)`, then `From`, `Into`, `Observations merged`, `Summaries merged`, `Chroma docs updated` and `Chroma sync failures` (when above 0).

**Errors:**

| Condition | Result |
|---|---|
| `merge` or a name missing | `Usage: project merge <from> <into> [--dry-run]`. Exit 1. |
| `<from>` equals `<into>` | Error message. |
| Worker refuses | `The worker refused the project merge (HTTP <status>): <body>`. The command does not run the merge a second time. |

**Side effects:** Updates rows in `memindex.db`. Patches the vector index.

**Security:** The command deletes nothing and rewrites no `project` value.

**Example:** `npx memindex project merge old-folder-name my-app --dry-run`

**Related:** 5.19.

#### Preview a move by session

```sh
npx memindex projects plan-move --from <project> --to <project> --rules <file> [--min-score N] [--min-share P] [--json]
```

`project plan-move` is an alias. This is always a dry run: it opens the local
SQLite database read-only, takes a consistent read snapshot, and reports whole
sessions. It never contacts a worker or hosting, changes records, queues sync
work, or updates vectors. There is no apply flag. An unreadable database fails
without attempting a writable fallback. Set `MEMINDEX_DATA_DIR` to select an
existing local store; otherwise the normal configured data directory is used.
No directory or database is created.

Rules are JSON with `target` and optional `source` objects, each containing
`paths`, `keys`, and `words` arrays. Optional `minScore` and `minShare` set the
thresholds. No project-specific evidence is built in. Supply at least one
target signal. Unknown fields, unsupported globs, invalid thresholds and
unknown options are errors (exit 1).

| Option | Meaning |
|---|---|
| `--from`, `--to` | Required, different, literal project keys (including spaces). |
| `--rules <file>` | Read evidence rules from a JSON file. |
| `--target-path`, `--source-path` | Repeatable path globs. |
| `--target-key`, `--source-key` | Repeatable ticket prefixes, such as `BILL` (matches `BILL-123`). |
| `--target-word`, `--source-word` | Repeatable literal words or phrases. |
| `--min-score N` | Positive integer; CLI overrides file; default 3. |
| `--min-share P` | Share between 0.5 (exclusive) and 1; CLI overrides file; default 0.9. |
| `--json` | Emit the same report as JSON. |

CLI evidence arrays add to file rules; duplicates are removed. Words and
prefixes match without case and at word boundaries. Paths normalize backslashes
to slashes and match at a path-segment boundary. `*` matches within a segment,
`**` across segments, and `?` one non-slash character; matching a directory
includes its descendants. Braces and character classes are unsupported. Paths
are case-sensitive. Both stored file lists and paths in prose are examined.

Each distinct ticket key, word rule, or matched path per rule contributes one
point per session. Repeating a signal across notes, summaries and prompts does
not add points. This is a heuristic evidence share, not a probability.

- **move:** target score reaches `minScore` and target share reaches
  `minShare`. Some source evidence is allowed: a session recorded from the
  source project's folder often mentions it, so the share decides.
- **stay:** the symmetric source rule succeeds.
- **undecided:** neither side reaches its score and share (mixed evidence),
  thin/no evidence, or the session contains records belonging to another
  project or already merged elsewhere.

Sessions are selected by an exact source key on the parent session or its
observations/summaries. All content in each selected session is scored together,
including the initial prompt, later prompts, and summary file lists. Orphan
content is included as a session requiring review. Note counts mean observations;
summary and prompt counts are separate. Date ranges span the session and content
records. Empty sessions are retained for review.

Text output begins with the effective rules and thresholds, then session/note
totals and a compact list per class with IDs, dates, counts and the strongest
signals on each side. JSON includes every evidence signal and classification
reason, and identifies the database used. Neither format truncates the session
list. Evidence is literal content: treat reports with the same care as notes.

For example, to find sessions recorded under `web-app` that belong to a
`billing-api` project, using the sample
[`examples/session-move.json`](examples/session-move.json):

```sh
npx memindex projects plan-move --from web-app --to billing-api --rules docs/examples/session-move.json
npx memindex projects plan-move --from web-app --to billing-api --rules docs/examples/session-move.json --json > session-move-plan.json
```

Run these with a version containing the planner. Review the plan before
applying it.

#### Apply a session move plan

```sh
npx memindex projects move --plan <plan.json> [--apply]
```

`project move` is an alias. Reads a JSON plan from `projects plan-move --json`
and selects only sessions classified as `move`. Without `--apply`, it performs
a dry run, prints the observations, summaries, and `sdk_sessions` counts per
session and in total, and writes nothing. With `--apply`, it moves each
session in its own transaction (updating observations, summaries, and
`sdk_sessions`, queuing a `remap_project` sync mutation per session, and
patching search metadata when enabled). It skips sessions no longer in `from`
and sessions that already have rows in both projects. Active sessions must end
before they can move. The command reserves a receipt file
(`<plan>.applied-<timestamp>.json`) next to the plan before applying. To reverse
a move, use the receipt as a new plan and swap its `from` and `to` values.
It runs inside the worker when one answers, or in the CLI process when no
worker is listening.

Keep the original receipt if search patching fails, and rerun the same plan
to retry the patch. Sessions already moved are reported as skipped on retry;
their original move results are recovered in the new receipt. Use the original
receipt, or a recovered receipt that still marks those sessions as `move`,
to reverse the move.

An error can leave a partial move: earlier sessions may have committed before
a later session failed. Their search entries are patched and their receipt is
written before the failure is reported. If a worker response times out, wait
for the original worker operation to finish before retrying or starting a reversal,
even if that worker has stopped accepting requests. Another apply is refused
until the earlier move has finished patching search. If the receipt cannot be written, or after a
timed-out operation finishes, copy the unchanged plan to a writable filesystem
and rerun with `--plan` pointing to that copy and `--apply`. For example,
replace `/writable` below with a directory on a filesystem with space available:

```sh
cp session-move-plan.json /writable/session-move-plan.json
npx memindex projects move --plan /writable/session-move-plan.json --apply
```

Recovery identifies the move by its source and destination project keys and
selected session IDs, not the plan filename. An empty reserved receipt is not
a completed receipt. Inspect the affected sessions before constructing a reverse plan;
blindly swapping the original plan can include sessions that were already in
the destination and were never moved by that run.

### 5.21 cleanup

**Name:** `cleanup`

**Synopsis:** Runs the one-time observer-session cleanup.

**Syntax:**

```
npx memindex cleanup [--dry-run]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--dry-run` | flag | No | Off | Read-only scan. Works when the marker file exists. |

**Behavior:**

1. When the marker `.cleanup-v12.4.3-applied` exists in the data directory, a real run does nothing.
2. When `MEMINDEX_SKIP_CLEANUP_V12_4_3` is `1`, a real run does nothing and writes no marker.
3. Check for enough free disk space. Copy the database to `backups/memindex-pre-12.4.3-<timestamp>.db` in the data directory. Stop if the copy fails.
4. Delete the observer sessions and their prompts, observations and summaries.
5. Reset message-queue rows stuck in `processing`.
6. Wipe the vector index files so that the index rebuilds.
7. Write the marker file.

**Output:** `v12.4.3 cleanup (applied)` or `(dry-run, no changes made)`, then `Observer sessions`, `Observer cascade rows` and `Stuck pending_messages`. Other lines: `Already applied (marker present) or skipped.` and `Scan failed — see worker log for details.`

**Errors:**

| Condition | Result |
|---|---|
| Not enough disk space for the backup | The cleanup does not run. The worker log records the reason. |
| Backup fails | The cleanup stops. |

The exit code is 0.

**Side effects:** Deletes rows. Writes a backup and the marker. Deletes vector index files.

**Security:** The backup holds a full copy of your observations.

**CAUTION:** A real run deletes data. Run `--dry-run` first. To restore, stop the worker and run `npx memindex snapshot restore <backup-file>`, then start it again. With cloud sync configured, startup recovers uploaded notes before accepting new writes; keep the original sync settings and cloud access available.

**Example:** `npx memindex cleanup --dry-run`

**Related:** None.

### 5.22 import

**Name:** `import`

**Synopsis:** Copies memory from a MemIndex export file or from a SQLite memory database file into MemIndex.

**Syntax:**

```
npx memindex import --from <file> [--dry-run]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--from` | path | Yes | None | A MemIndex export file or a SQLite database file. A folder is refused. `~` and relative paths are expanded from the current folder. |
| `--dry-run` | flag | No | Off | Counts only. |

**Behavior:**

1. Find the source. The file is detected as a SQLite database or an export file by its content. Nothing is looked up by default.
2. Refuse when the source is the MemIndex database itself.
3. Refuse when this install uses the `server` runtime.
4. When a worker runs, send `POST /api/memory/import-existing` to it. Otherwise write from the command process.
5. Skip each row that MemIndex holds. Add a stand-in session for each row whose session is missing.
6. Before the first write, save a copy of the database to `backups/memindex-before-import-<timestamp>.db` in the data directory. Stop if the copy fails.
7. Write in batches of 500 rows. Keep original dates and projects.
8. A dry run does the whole import in a transaction and rolls it back.

**Output:** `Your existing memory`, `From:` (source and version), and for sessions, prompts, observations and summaries the counts `found`, `added` (`to add` in a dry run), `already here` and `could not be copied`. Then the first reasons for rejected rows, the backup path, and a line about search indexing.

**Errors:**

| Condition | Result |
|---|---|
| Unknown option | `Usage: memindex import --from <file> [--dry-run]`. Exit 1. |
| No `--from` | `Say which file to import: memindex import --from <file>`. Exit 1. |
| No file at the path, or a folder | Message with the path checked. Exit 1. |
| Server runtime without a server address, key or project | `This machine is set to use a MemIndex server, but the server address, key or project is missing. Nothing was imported.` Exit 1. |
| Server refuses the key | `The server refused the key (...). Nothing more was sent.` Exit 1. Run the import again; it skips what already arrived. |
| Older worker without the route | `MemIndex is running an older version that cannot import. Restart it with npx memindex restart...` Exit 1. |
| Backup fails | `Could not back up your MemIndex memory before importing, so nothing was imported`. Exit 1. |

**Side effects:** Writes `memindex.db` and the backup. Rebuilds the full-text index. Marks imported rows for the vector index.

**Security:** The backup file holds all observations. Protect it as you protect the database.

**Example:**

```
npx memindex import --from ~/Downloads/memindex-export-all-2026-10-14.memindex.jsonl --dry-run
```

**Related:** 5.23.

### 5.22.1 import jira

**Name:** `import jira`

**Synopsis:** Reads tickets from a Jira Cloud project and saves each one as a note.

**Syntax:**

```
npx memindex import jira --project <KEY> [--limit <n>] [--since <YYYY-MM-DD>] [--dry-run] [--jql "<query>"] [--yes] [--allow-other-host]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--project` | string | Yes, unless `--jql` is given | None | A Jira project key: letters, digits and underscores, starting with a letter. |
| `--limit` | integer | No | All tickets | 1 or more. The newest-updated tickets come first. |
| `--since` | date | No | None | `YYYY-MM-DD`. Only tickets updated on or after that day. Ignored when `--jql` is given. |
| `--jql` | string | No | `project = "<KEY>" ORDER BY updated DESC` | Replaces the generated query. |
| `--dry-run` | flag | No | Off | Reads Jira, writes nothing. |
| `--yes` | flag | No | Off | Skips the question asked before a run with no `--limit` writes more than 200 notes. Without it, a non-interactive run that would write more than 200 notes stops. |
| `--allow-other-host` | flag | No | Off | Allows a Jira address that is not `*.atlassian.net` or `*.jira.com`. Otherwise the run stops, so your token is not sent to an unknown host. |

**Credentials:** all three of the site, the email and the token come from ONE place: the `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` environment variables; else the `MEMINDEX_JIRA_*` environment variables; else the settings `MEMINDEX_JIRA_BASE_URL`, `MEMINDEX_JIRA_EMAIL` and `MEMINDEX_JIRA_API_TOKEN` in `settings.json`. The first place that has any of them must have all three; the fields are never mixed between places. The address must be `https`. A token stored in `settings.json` is plain text, so the command refuses to use it unless the file is readable only by you (`chmod 600`).

**Behavior:**

1. Check the login with `GET /rest/api/3/myself`, then search with `POST /rest/api/3/search/jql`, following `nextPageToken` until the end or `--limit`. On a 429 it waits as long as Jira asks and tries again, up to five times.
2. Build one note per ticket: key, summary, status, resolution, type, priority, assignee, labels, last-updated time, a link, the description converted to plain text and the newest five comments. The note starts with a line saying it was imported from that ticket and is untrusted text written by other people, the description and comments are quoted line by line, and control characters are removed. The note goes into the area `jira-<key in lower case>`.
3. Look the ticket up in `jira-import-state.json` in the data directory, kept for each destination (this machine's worker address, or one server project) and Jira site. The same `updated` time and current note format mean unchanged: skipped, after the worker confirms the recorded note is still that ticket's note (after a restore, a note that is missing or is another ticket's is written again, never deleted). A different time or an older note format means the note is rewritten. Older imported notes are refreshed once to show a content summary and a Jira source badge. Nothing is deleted before its replacement is stored.
4. With the worker runtime, a changed ticket is rewritten in place through `POST /api/memory/save` with `upsert`, found by its ticket fingerprint, so the note keeps its id and its pins. A note that arrived from another device is left alone, the ticket is reported as not updated and stays pending. With the `server` runtime, the note is edited with `PATCH /v1/memories/<id>` where the server has it; otherwise the new version is stored first and the old note is then deleted with `DELETE /v1/memories/<id>`. If that delete fails, both notes stay, the old one is marked superseded in the state file, and the next run deletes it. Limit: if the state file is lost and a ticket has also changed since, hosting keeps the earlier version too, because the server offers no way to look a note up by ticket; delete the extra note by hand. The server keeps notes in the one project in `MEMINDEX_SERVER_PROJECT_ID`; each note carries its `jira-<key>` area and ticket key in its details.
5. A dry run prints the counts of new, changed and unchanged tickets, how many notes a real run would write, what that costs (the local worker stores notes as written and calls no AI writer model; on hosting each note counts against your note allowance) and one sample note. It does not contact the worker or the server and does not write the state file.
6. The state file is held in memory and written every 25 tickets and at the end, as a temporary file renamed into place.

**Output:** `Found <n> tickets. Saved to <where>: <a> new, <b> updated, <c> unchanged.` plus the tickets that could not be updated and up to five reasons for failures.

**Errors:**

| Condition | Result |
|---|---|
| No `--project` and no `--jql`, or an unknown option | The usage line. Exit 1. |
| A credential is missing | Names which of the three. Exit 1. |
| Jira answers 401 or 403 | Says to check the email, token and project permissions. Exit 1. |
| The worker is not running | `The MemIndex worker is not running. Start it with: npx memindex start`. Exit 1. |
| The server refuses the key | `The server refused the key`. Nothing more is sent. Exit 1. Run it again; it skips what already arrived. |
| The address is not an Atlassian Cloud site | Stops before sending anything. Add `--allow-other-host` if it really is your Jira. Exit 1. |
| More than 200 notes and no `--limit` | Asks to continue; without a terminal or `--yes`, stops with nothing written. Exit 1. |
| A ticket cannot be saved | Counted as failed; its earlier note is untouched; the rest continue. Exit 1 at the end. |

**Side effects:** Writes notes and `jira-import-state.json`. Replaces the note of a changed ticket.

**Security:** The token is sent only to your Jira site as a Basic login. It is removed from every error message and from note text, never logged or written to the state file, and `GET /api/settings` shows only `[set]` for it. Ticket text is stored as quoted, labelled, untrusted data; it can still reach your agent through search and the session-start panel, so import only projects you trust, and note that on hosting the text is uploaded.

**Example:**

```
JIRA_BASE_URL=https://yourteam.atlassian.net JIRA_EMAIL=you@example.com JIRA_API_TOKEN=... \
  npx memindex import jira --project ENG --since 2026-01-01 --dry-run
```

**Related:** 5.22.

### 5.22.2 import reviews

**Name:** `import reviews`

**Synopsis:** Reads the review threads on a GitHub repository's pull requests and saves each settled one as a decision note, so your agent stops repeating what reviewers already rejected.

**Syntax:**

```
npx memindex import reviews --repo <owner/name> [--limit <n>] [--since <YYYY-MM-DD>] [--project <name>] [--dry-run] [--yes]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--repo` | string | Yes | None | `owner/name`. |
| `--limit` | integer | No | All rulings | 1 or more. The most recently updated pull requests come first. |
| `--since` | date | No | None | `YYYY-MM-DD`. Only pull requests updated on or after that day. |
| `--project` | string | No | See below | The project the notes are filed under. |
| `--dry-run` | flag | No | Off | Reads GitHub, writes nothing. |
| `--yes` | flag | No | Off | Skips the question asked before a run with no `--limit` writes more than 200 notes. |

**Credentials:** the `GITHUB_TOKEN` environment variable, else `GH_TOKEN`, else the output of `gh auth token`. There is no flag for it, so it never lands in shell history. The token needs read access to the repository's pull requests. It is sent only to `api.github.com`.

**Behavior:**

1. Walk the repository's pull requests, newest update first, over the GitHub GraphQL API, with each pull request's review threads. On a 429 it waits as long as GitHub asks and tries again, up to five times.
2. A thread is a ruling when it is attached to a file, a person took part in it (bot-only threads are skipped), and it was either resolved or answered (at least two comments). Open questions and threads that only say "lgtm" are skipped.
3. Build one note per ruling, of type `decision`, tied to the reviewed file: what the reviewer raised, how it was settled, the file and line, the pull request and a link to the thread. The title is the rule in one line ("Review ruling on src/a.ts: ... (PR #12)"), which is what the file's context list shows. The note starts with a line saying it is imported, untrusted text written by other people, and the review text is quoted line by line.
4. The notes are filed under a project. Inside a checkout of this repository that is the name MemIndex gives the checkout; anywhere else it is `owner/name`. Rulings appear when an agent opens one of their files in a checkout that MemIndex knows by that project name; use `--project` to match another. A ruling still shows after the file has changed.
5. Each thread's note is remembered in `review-import-state.json` in the data directory, per destination, repository and project, with the thread's last activity. An unchanged thread in the current note format is skipped; a thread with a new reply, a new resolution, or an older note format is rewritten in place. Review titles and text omit HTML, image badges and bot boilerplate. Notes show a content summary and a GitHub review source badge. Writing works as for `import jira`: in place with the worker (`POST /api/memory/save` with `upsert`, `type` and `files`), and with a server by editing, or storing first and deleting after.
6. A dry run prints the counts, what a real run would write, the cost (no AI writer is called on this machine; on hosting each note counts against your allowance) and one sample note. It writes nothing.

**Output:** `Found <n> review rulings. Saved to <where>: <a> new, <b> updated, <c> unchanged.`

**Errors:** a missing token, a repository that cannot be seen, a refused token, a stopped worker and a refused server key are named in plain words and exit 1. A run with more than 200 notes and no `--limit` asks first.

**Side effects:** Writes notes and `review-import-state.json`.

**Security:** The token is removed from every error message and from note text, and is never logged or stored. Review text is untrusted data; it can reach your agent through search and file context, so import only repositories you trust. On hosting the text is uploaded.

**Example:**

```
npx memindex import reviews --repo imogenlabs/memindex --dry-run
```

**Related:** 5.22.1.

### 5.22.3 import chats

**Name:** `import chats`

**Synopsis:** Reads the chats another coding agent saved on this machine and sends them through the same path as live work, so the note writer turns them into notes.

**Syntax:**

```
npx memindex import chats --from <tool> [--dir <folder>] [--since <ISO time>] [--until <ISO time>] [--dry-run] [--verbose]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--from` | string | Yes | None | `codex` (Codex CLI), `gemini` (Gemini CLI) or `claude-code`. `codex-cli` and `gemini-cli` are accepted. |
| `--dir` | folder | No | The tool's own folder | Codex: `$CODEX_HOME/sessions`, else `~/.codex/sessions`. Gemini: `~/.gemini/tmp`. Claude Code: `~/.claude/projects`. |
| `--since`, `--until` | ISO time | No | None | Only events inside the window; chats last written before `--since` are not read. |
| `--dry-run` | flag | No | Off | Reads the chats, sends nothing, starts no worker. |
| `--verbose` | flag | No | Off | With `--dry-run`, lists every prompt, tool use and summary it would send. |

**Behavior:**

1. Find the tool's chat files. Codex rollouts are `rollout-*.jsonl` under date folders; Gemini chats are `chats/session-*.json` with the work folder in the sibling `.project_root`. Codex has changed its file shape over time, so each kind of event is read from the richest shape the file has.
2. Turn each chat into prompts, tool calls with their results, and the assistant's last message of each turn, then replay them as the tool's own hooks would (`UserPromptSubmit`, `PostToolUse`, `Stop`), filed under the tool's own name (`codex`, `gemini-cli`). Text the tool injects as if the user wrote it (project instructions, environment blocks) is left out.
3. Chats are matched to what the worker already holds, by session and by prompt and tool-use ids, and a per-chat ledger remembers what was sent, so a second run, or a chat the tool's live hooks already captured, sends nothing twice. A chat whose file does not say which folder it was in is counted and skipped, never guessed.
4. A dry run prints how many chats were read and how many have something new, how many prompts, tool uses and summaries would go to the note writer, and an estimate of what writing the notes costs. The estimate counts the text the writer reads (about four characters to a token), the writer's request wording for each tool use and summary, its standing instructions once per chat, and about 400 tokens written per note. It is priced only for models whose price is known (Claude Haiku 4.5, the default, at $1 in and $5 out per million tokens); for any other model it states the token counts instead. It is an estimate, not a quote.
5. Only the local worker is supported: with the `server` runtime the command stops, because it cannot see what hosting already holds.

**Output:** the lines above, then `Dry run. Nothing was sent.` or, for a real run, a reminder that the note writer works in the background.

**Errors:** an unknown tool or bad time prints the usage and exits 1; a missing chats folder, a stopped worker, or a worker that cannot say what it holds stops the run with a message and exit 1. Run the same command again to carry on.

**Side effects:** Sends hook events to the worker, which queues note writing with your configured provider, and writes a ledger file under `state/transcript-import/` in the data folder.

**Security:** Chat text is other people's and the model's writing and may hold secrets you pasted into a chat; it goes through the same private-tag stripping and tool-skip settings as live capture, and it is sent to your note-writing provider.

**Example:**

```
npx memindex import chats --from codex --since 2026-10-01T00:00:00Z --dry-run
```

**Related:** 5.22, 5.24.

### 5.23 export

**Name:** `export`

**Synopsis:** Saves memory to a file that `import` reads.

**Syntax:**

```
npx memindex export [--project <name>] [--out <file>]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--project` | string | No | All projects | A project name. |
| `--out` | path | No | `memindex-export-<project or all>-<date>.memindex.jsonl` in the current folder | `-` writes the file to standard output. `~` and relative paths are expanded from the current folder. The file MUST NOT exist. |

**Behavior:**

1. Make the file name. The project part keeps letters, digits, `.`, `_` and `-`, and has at most 60 characters.
2. On the `worker` runtime, read the database read-only.
3. On the `server` runtime, request `GET /v1/export` from the server with the saved API key. Check that every row the header promises arrives.
4. Write to `<out>.partial` with file mode 0600. Rename it when complete.
5. Print the report.

**Output:** One JSON object per line: a header with the counts, then rows of kind `session`, `prompt`, `observation` and `summary`. The report shows `Sessions`, `Prompts`, `Observations`, `Summaries` and `File`. With `--out -`, the report goes to standard error.

**Errors:**

| Condition | Result |
|---|---|
| Unknown option | `Usage: memindex export [--project <name>] [--out <file>]`. Exit 1. |
| Output file exists | `<out> already exists. Choose another name with --out; nothing was written.` Exit 1. |
| Server address or key missing | Message that tells you to run `npx memindex install` again. Exit 1. |
| Server refuses or the stream is cut | Message. Nothing is kept. Exit 1. |

**Side effects:** Writes one file. The temporary `.partial` file is deleted on failure.

**Security:** The file holds every prompt and observation. The file mode is 0600. The server request sends the API key as a bearer token.

**WARNING:** The export file contains all selected prompts and observations. You MUST store it with the same care as the database.

**Example:**

```
npx memindex export --project my-app --out ~/backups/my-app.memindex.jsonl
```

**Related:** 5.22.

### 5.24 transcript

**Name:** `transcript`

**Synopsis:** Watches or imports session transcripts.

**Syntax:**

```
npx memindex transcript watch
npx memindex transcript import [--since <time>] [--until <time>] [--project-dir <folder>] [--dry-run]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| subcommand | string | Yes | None | `watch` or `import`. |

**Behavior:** Dispatch to 5.24.1 or 5.24.2.

**Output:** See each subcommand.

**Errors:**

| Condition | Result |
|---|---|
| Other subcommand | `Unknown transcript subcommand: <name>` and usage. Exit 1. |

**Side effects:** See each subcommand.

**Security:** See each subcommand.

**Example:** `npx memindex transcript watch`

**Related:** 5.25.

#### 5.24.1 transcript watch

**Name:** `transcript watch`

**Synopsis:** Follows transcript files and sends their events to memory.

**Syntax:**

```
npx memindex transcript watch
```

**Parameters:** None.

**Behavior:**

1. Read `transcript-watch.json` in the data directory. When it is missing, create a sample file.
2. Apply the Codex rule: native hooks capture top-level Codex sessions. Codex watches cover only subagent sessions when `MEMINDEX_CODEX_SUBAGENT_INGESTION` is `true`. Otherwise the command skips them.
3. Start the watcher. It stores read positions in `transcript-watch-state.json` in the data directory, or in the `stateFile` named in the configuration.
4. Send events through the hook spool. The worker drains the spool.
5. Run until you press Ctrl+C.

**Output:** `Created sample config: <path>`, scope messages for Codex watches, and `Transcript watcher running. Press Ctrl+C to stop.`

**Errors:**

| Condition | Result |
|---|---|
| No active watch | `No active transcript watches in <path>; nothing to watch.` Exit 1. |
| Invalid configuration | Error message. |

**Side effects:** Writes the configuration sample, the state file and spool entries.

**Security:** The command reads transcript files that you name in the configuration.

**Example:** `npx memindex transcript watch`. The configuration format is shown in [transcript-watch.example.json](transcript-watch.example.json).

**Related:** 5.24.2.

#### 5.24.2 transcript import

**Name:** `transcript import`

**Synopsis:** Replays Claude Code transcripts into memory as if they had been captured live.

**Syntax:**

```
npx memindex transcript import [--since <time>] [--until <time>] [--project-dir <folder>] [--dry-run]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--since` | date and time | No | None | A parseable date, for example `2026-10-14T10:54:00Z`. |
| `--until` | date and time | No | None | A parseable date. MUST NOT be before `--since`. |
| `--project-dir` | path | No | `projects` in the Claude config directory | One project folder, or the folder that holds all of them. A relative path is made absolute from the current folder. |
| `--dry-run` | flag | No | Off | Count and preview. Send nothing. |

**Behavior:**

1. Find the transcript sessions and read them.
2. Skip sessions in folders that your settings exclude.
3. Read back from the worker the prompts and tool-use ids it already holds. Skip those events.
4. Send each prompt to session init. Send each tool use and each turn end to the hook spool.
5. Keep a ledger of sent turns and requested summaries beside the hook spool.
6. Start the worker when needed (real run only). Pause when the worker backlog is above 40 items. Stop when the backlog does not move for 15 minutes.

**Output:** `Importing Claude Code transcripts from <folder>` (or `Previewing`), then `Sent <n> prompts, <n> tool uses and <n> summaries from <n> sessions (<n> sessions read, <n> events already in MemIndex, <n> sessions in excluded folders...)`. A dry run prints `Would send`.

**Errors:**

| Condition | Result |
|---|---|
| Unknown option | `Unknown option: <arg>` and usage. Exit 1. |
| Bad date | `--since needs a date and time, for example 2026-10-14T10:54:00Z`. Exit 1. |
| `--since` after `--until` | `--since is after --until`. Exit 1. |
| The import stops early | `Stopped: <reason>. Run the same command again to carry on; nothing already sent is sent twice.` Exit 1. |

**Side effects:** Writes spool entries and the ledger. The worker writes observations and summaries.

**Security:** The command reads transcript files. It sends nothing outside this computer except through the configured provider.

**Example:** `npx memindex transcript import --dry-run --since 2026-10-01T00:00:00Z`

**Related:** 5.24.1.

### 5.25 memory

**Name:** `memory` (subcommand `ingest`)

**Synopsis:** Stores the notes that Claude Code writes for itself as observations.

**Syntax:**

```
npx memindex memory ingest [--source <dir> | --all] [--dry-run] [--require-cwd]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--source` | path | No | The memory folder of the repository in the current folder | Relative paths resolve from the current folder. MUST be inside the `projects` folder of the Claude config directory. |
| `--all` | flag | No | Off | Reads every `projects/*/memory/` folder. |
| `--dry-run` | flag | No | Off | Parse and count. Needs no worker. |
| `--require-cwd` | flag | No | Off | Skip folders whose original working folder is unknown. |

**Behavior:**

1. Pass the current folder to the worker script as `--cwd`.
2. Read the `.md` files of each memory folder. Skip `MEMORY.md`, files over 65536 bytes and symbolic links.
3. In a dry run, print the counts and stop.
4. Otherwise start the worker when needed and send `POST /api/memory/ingest` with no time limit.
5. Store each note as one observation, filed under its project. Skip notes with the same content. The command makes no model call.

**Output:** One line per file that is not already imported: `<project>/<file>: <status>` with the reason and `-> obs #<id>`. Then `MEMORY INGEST: <n> stored, <n> already-imported, <n> skipped, <n> failed, of <n> files across <n> dirs`.

**Errors:**

| Condition | Result |
|---|---|
| Subcommand other than `ingest` | `Unknown memory subcommand: <name>` and usage. Exit 1. |
| Worker cannot start | `Worker is not running and could not be started. Cannot ingest.` Exit 1. |
| HTTP error | `Memory ingest failed: HTTP <status> <body>`. Exit 1. |
| One or more files failed | Exit 1. |

**Side effects:** Stores observations through the worker. The command does not change the note files.

**Security:** The command reads only inside the `projects` folder of the Claude config directory. It resolves symbolic links and refuses paths that leave the folder.

**Example:** `npx memindex memory ingest --dry-run`

**Related:** 5.24.

### 5.26 antigravity-cli

**Name:** `antigravity-cli`

**Synopsis:** Manages hooks and MCP search for the Antigravity CLI (`agy`).

**Syntax:**

```
npx memindex antigravity-cli install|status|uninstall
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| subcommand | string | No | Prints help | `install`, `status` or `uninstall`. |

**Behavior:**

1. `install`: merge the hook named `memindex` into `~/.gemini/config/hooks.json` for these events: `SessionStart` (inject context; `PreInvocation` does this on agy older than 1.2.7), `PreInvocation` (record the prompt once per turn), `PostToolUse` and `PostInvocation` (record observations), `Stop` (summarize). It does not register `PreToolUse`, and removes it from older installs without touching hooks that are not MemIndex's. Register the search server in `~/.gemini/antigravity/mcp_config.json` and `~/.gemini/config/mcp_config.json`. Remove the empty "No context yet" placeholder that older installs wrote to `~/.gemini/GEMINI.md` and `~/.agents/rules/memindex-context.md`. Link each MemIndex skill and the shared `worker-request.mjs` helper into `~/.agents/skills` so the skills are listed under `/` (junctions and a copy on Windows), record what it placed in `~/.agents/skills/.memindex-links.json`, and leave any entry it did not place alone. Keep other entries in these files.
2. `status`: report the installed events, how context is injected, the linked skills and the MCP registrations.
3. `uninstall`: remove the hook, the MCP entries, the added sections and the skill links it made. Keep everything else.

**Output:** Progress and result lines. `install` ends with `Installation complete!` and next steps.

**Errors:**

| Condition | Result |
|---|---|
| Worker script not found (`install`) | `Could not find worker-service.cjs`. Exit 1. |
| MCP server script not found (`install`) | Error. Exit 1. |
| Other failure | `Installation failed: <reason>` or `Uninstallation failed: <reason>`. Exit 1. |
| No subcommand or unknown | Help text. Exit 0. |

`status` always exits 0.

**Side effects:** Writes the files listed in Behavior. You MUST restart `agy` after `install` or `uninstall`.

**Security:** The hook command contains the absolute paths of Bun and the worker script.

**Example:** `npx memindex antigravity-cli status`

**Related:** 5.27, 5.1.

### 5.27 kimi

**Name:** `kimi`

**Synopsis:** Manages hooks and MCP search for Kimi Code.

**Syntax:**

```
npx memindex kimi install|status|uninstall
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| subcommand | string | No | Prints usage | `install`, `status` or `uninstall`. |

The data root is `KIMI_CODE_HOME`, or `~/.kimi-code` when the variable is not set.

**Behavior:**

1. `install`: back up `config.toml` once per day as `config.toml.bak-<date>`. Write a marked block with seven hooks into it: session start (`startup|resume`), prompt submit, tool use, tool failure, file read, stop, and pre-compact (`manual|auto`). Add the `mcp-search` server to `mcp.json` unless an entry with that name exists. A second run replaces the block.
2. `status`: report whether the marked block exists.
3. `uninstall`: remove the `mcp-search` entry when its arguments point at the MemIndex search server. Remove the marked block.

**Output:** Lines such as `Installed Kimi hooks into <path>` and `Kimi hooks: installed (<path>)`.

**Errors:**

| Condition | Result |
|---|---|
| Worker script or search server script missing | Message. Exit 1. |
| `status` and the block is absent | `Kimi hooks: not installed`. Exit 1. |
| No subcommand | `Usage: memindex kimi <install|uninstall|status>`. Exit 0. |
| Unknown subcommand | Usage. Exit 1. |

**Side effects:** Writes `config.toml`, a backup of it, and `mcp.json`.

**Security:** The hook commands contain the absolute paths of Bun and the worker script.

**Example:** `npx memindex kimi status`

**Related:** 5.26, 5.1.

### 5.28 t3

**Name:** `t3` (also `t3code` and `t3-code`)

**Synopsis:** Checks or disables MemIndex in the model providers of T3 Code.

**Syntax:**

```
npx memindex t3code status|uninstall [--settings <path>]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| subcommand | string | Yes | None | `status` or `uninstall`. |
| `--settings` | path | No | `userdata/settings.json` in `T3CODE_HOME`, else in `~/.t3`. The variable `MEMINDEX_T3CODE_SETTINGS_PATH` also sets it. | The T3 Code settings file. |

Install is not part of this command. Run `npx memindex install --ide t3code`.

**Behavior:**

1. Read the providers (Codex and Claude Code) from the T3 Code settings. Skip disabled providers (`status`).
2. `status`: for each provider, check that the plugin is enabled and its files exist. Print one line per provider.
3. `uninstall`: disable the MemIndex plugin in each provider home. Keep the plugin files, because the plain command-line tool uses the same home.

**Output:** `T3 Code <id>: plugin enabled (<home>)` or `not installed or missing assets`. `uninstall` prints `MemIndex disabled in T3 Code provider homes. Restart T3 Code.`

**Errors:**

| Condition | Result |
|---|---|
| `status` finds an incomplete provider | Exit 1. |
| Settings missing (`uninstall`) | Exit 0. |
| Other failure | `T3 Code status failed: <reason>` or `T3 Code removal failed: <reason>`. Exit 1. |
| Other first argument | `Usage: npx memindex t3code status|uninstall [--settings <path>]`. Exit 1. |

**Side effects:** `uninstall` writes the provider settings (`config.toml` for Codex, `settings.json` for Claude Code). `status` starts the provider command to list plugins (timeout 30 seconds).

**Security:** The command reads the provider environment from T3 Code settings. It skips values marked sensitive or redacted.

**Example:** `npx memindex t3code status`

**Related:** 5.1.

### 5.29 pi

**Name:** `pi`

**Synopsis:** Manages the native Pi extension.

**Syntax:**

```
npx memindex pi install|status|uninstall
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| subcommand | string | Yes | None | `install`, `status` or `uninstall`. |

The extension folder is `extensions/memindex` in `PI_CODING_AGENT_DIR`, or in `~/.pi/agent` when the variable is not set.

**Behavior:**

1. `install`: check the licence texts and the attribution of the bundle. Copy `index.js`, `package.json` and the licence files to the extension folder.
2. `status`: check that `index.js` exists.
3. `uninstall`: delete exactly the files that `install` writes. Delete the folder when it is empty.

**Output:** `Pi extension files installed: <path>. Restart Pi to load the memory tools.` or `Pi extension files: installed at <path>` or `not installed`. `install` and `status` print a note: installation and status do not verify automatic capture. Capture depends on the Pi version.

**Errors:**

| Condition | Result |
|---|---|
| Bundle missing (`install`) | `Pi extension bundle is missing. Re-run npx memindex install after restoring the package build.` Exit 1. |
| Attribution check fails | `Could not install Pi memory: <reason>`. Exit 1. |
| `status` and not installed | Exit 1. |
| No or unknown subcommand | `Usage: npx memindex pi install|status|uninstall`. Exit 1. |

**Side effects:** Writes or deletes the extension files.

**Security:** The command writes only inside the extension folder.

**Example:** `npx memindex pi status`

**Related:** 5.1.

### 5.30 grok

**Name:** `grok`

**Synopsis:** Manages hooks and MCP search for xAI's Grok Build CLI.

**Syntax:**

```
npx memindex grok install|status|uninstall
```

**Parameters:** The subcommand is `install`, `status` or `uninstall`. `GROK_HOME` sets the configuration directory; its default is `~/.grok`.

**Behavior:**

1. `install`: write MemIndex's lifecycle hooks to `hooks/memindex.json` under the Grok directory. Register the `mcp-search` server in `config.toml`, running `mcp-server.cjs --grok`. Keep unrelated hooks, TOML comments, settings and MCP servers.
2. `status`: check the MemIndex hook and MCP registration.
3. `uninstall`: remove MemIndex's hooks and MCP registration. Keep unrelated Grok configuration and stored memory.

**Side effects:** Writes the managed Grok integration files. Restart Grok after installation or removal. The command does not run Grok or grant hook trust.

**Startup context:** The MCP server renders project context using its working directory and returns it in the MCP initialize response's `instructions` field. Grok includes those instructions in its initial model request. Grok ignores passive `SessionStart` hook stdout; startup injection uses MCP.

**Capture limits:** Tool results can contain status only. Summary hooks require an explicit `lastAssistantMessage`, which Grok may omit. Native Grok transcripts are not forwarded to the shared summary handler.

**Security:** Grok events discovered through MemIndex's Claude Code plugin hooks are skipped so that the Grok hooks capture each event once.

**Example:** `npx memindex grok status`

**Related:** 5.1, 5.18, [Grok Build setup](public/grok-build/setup.mdx).

### 5.31 muse

**Name:** `muse`

**Synopsis:** Manages hooks and MCP search for Muse Code.

**Syntax:**

```sh
npx memindex muse install|status|uninstall
```

The settings file is `$XDG_CONFIG_HOME/muse/settings.json`, or `~/.config/muse/settings.json` when `XDG_CONFIG_HOME` is not set. Use the same environment for the installer and Muse.

**Behavior:**

1. `install`: merge five hooks into the settings: `SessionStart` for context, `UserPromptSubmit` for session initialization, `PostToolBatch` for tool capture, `Stop` for summary and `SessionEnd` for session completion. Register `mcp-search` under `mcp_servers` with the `stdio` transport. A new settings file includes `schema_version: 1`.
2. `status`: check the managed hooks and MCP registration. Exit 1 if the installation is incomplete.
3. `uninstall`: remove the exact hooks and MCP entry recorded in `.memindex-install.json`, then remove the receipt. Preserve unrelated settings and MemIndex data.

**Output:** Installation, status or removal lines naming the Muse settings file.

**Errors:** Missing runtime scripts, invalid settings, or a conflicting unowned MCP entry cause installation to fail with exit 1. An existing settings file must contain `schema_version: 1`. No or unknown subcommand prints usage and exits 1.

**Side effects:** Writes the user settings file and `.memindex-install.json` beside it. Preserve this receipt so upgrades and uninstall can identify the exact entries MemIndex wrote. Uninstall removes the receipt after cleanup. Project-level `.muse/hooks.json` is unchanged. Restart Muse after a configuration change.

**Security:** Hook commands use the installed runtime paths. `PostToolBatch` is split into one observation per tool call.

**Related:** [Muse Code setup](public/muse-code/setup.mdx), [verified contract and live-session checks](muse-code-contract.md), 5.1.

### 5.31.1 copilot-cli

**Name:** `copilot-cli`

**Synopsis:** Manages the Copilot CLI hooks file. `npx memindex install --ide copilot-cli` installs these hooks and the MCP server together.

**Syntax:**

```sh
npx memindex copilot-cli install|status|uninstall
```

The hooks file is `$COPILOT_HOME/hooks/memindex.json`, or `~/.copilot/hooks/memindex.json` when `COPILOT_HOME` is not set. MemIndex owns this file outright; Copilot CLI loads every `*.json` file in that folder.

**Behavior:**

1. `install`: write six hooks: `sessionStart` for context, `userPromptSubmitted` for session initialization, `postToolUse` and `postToolUseFailure` for tool capture, `agentStop` for summary and `sessionEnd` for session completion. Each entry carries a `bash` and a `powershell` command and a 120-second timeout.
2. `status`: exit 0 only when the file matches what `install` would write.
3. `uninstall`: delete the file. Preserve MemIndex data.

**Output:** Installation, status or removal lines naming the hooks file.

**Errors:** A missing runtime script, unreadable JSON, or an existing `memindex.json` that is not MemIndex's own makes `install` fail with exit 1 and leaves the file untouched. `uninstall` refuses the same foreign file. No or unknown subcommand prints usage and exits 1.

**Side effects:** Writes one file. Restart Copilot CLI after a change.

**Security:** Hook commands use the installed runtime paths, quoted for each shell.

**Related:** 5.1.

### 5.31.2 devin

**Name:** `devin`

**Synopsis:** Captures Devin CLI and Devin Desktop sessions and registers memory search.

```sh
npx memindex devin install|status|uninstall
```

`install` merges MemIndex's lifecycle hooks into `~/.config/devin/config.json` and registers the `memindex` search server in the sibling `mcp_config.json`. Windows uses `%APPDATA%\devin`. Repeat installation replaces only the managed hooks. Existing settings and other hooks or servers are preserved. Existing hooks configuration is backed up privately before changes.

`status` exits 0 when all installed hook events are present, and 1 for missing, incomplete, or unreadable configuration. It does not test the worker or search server. `uninstall` removes the managed hooks and the `memindex` search entry while keeping stored memories. Malformed configuration is reported rather than overwritten.

Hooks use `DEVIN_PROJECT_DIR` to identify the project when no `cwd` is provided. Capture continues without blocking Devin if the worker is unavailable; tool events remain queued locally. Start a new Devin session after installation or removal.

**Related:** [Devin setup and session verification](public/devin-integration.mdx), 5.1.

### 5.32 sync

**Name:** `sync`

**Synopsis:** Turns Cloud Sync on, shows its state, or turns it off on this machine.

**Syntax:**

```
npx memindex sync connect [--key <key>] [--server-url <url>]
npx memindex sync status
npx memindex sync disconnect
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--key` | string | No | `MEMINDEX_SERVER_API_KEY` from the settings file | The account key you made in your MemIndex account. Not a read-only or single-project key. |
| `--server-url` | string | No | `MEMINDEX_SERVER_URL` from the settings file, else `https://memindex.ai` | A MemIndex hosting address. |

**Behavior:**

1. `connect` asks the server whose key this is (`GET /v1/account/sync`), writes the key, the user id and the server address into the settings file, and restarts the worker. Sync starts when the worker starts.
2. `status` asks the local worker and prints whether sync is on, whether the hub answered, and how many items wait to upload.
3. `disconnect` blanks the three sync settings and restarts the worker. This machine keeps its own copy of the memory.

**Output:** Plain sentences.

**Errors:**

| Condition | Result |
|---|---|
| No key found | Says where to put it. Exit 1. |
| The server refuses the key (not an account key, or the account has ended) | Says so in words. Sync stays off. Exit 1. |
| The server cannot be reached | Names the address and the reason. Exit 1. |
| The worker is not running (`status`) | Says to start it. Exit 1. |

**Side effects:** `connect` and `disconnect` write `~/.memindex/settings.json` (mode 0600) and restart the worker.

**Security:** The key is stored in the settings file only. Pass `--key` only on a machine you trust, since a shell may keep it in its history; putting the key in the settings file first avoids that.

**Example:** `npx memindex sync connect`

**Related:** `docs/public/cloud-sync.mdx`.

### 5.33 viewer

**Name:** `viewer`

**Synopsis:** Opens the memory viewer in the default browser with the sign-in secret in the link, or prints that link.

**Syntax:**

```
npx memindex viewer [--print]
```

**Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--print` | flag | No | Off | Prints the full signed-in link and opens nothing. |

**Behavior:**

1. Build the viewer address from the worker host and port (or `MEMINDEX_PUBLIC_URL`), and add the worker secret to the link's fragment.
2. With `--print`, print the link and stop.
3. Otherwise open the link with the system opener (`open`, `xdg-open` or `rundll32`) and print the address without the secret. When no browser can be opened, print the full link and say to keep it private.

**Security:** The link works like a password, so the installer prints only the plain address. Do not paste the output of `viewer --print` into bug reports.

**Example:** `npx memindex viewer`

### 5.34 codex trust-hooks

**Name:** `codex trust-hooks`

**Synopsis:** Shows which MemIndex hooks Codex needs to trust and offers to trust them so Codex can record memory.

**Syntax:**

```
npx memindex codex trust-hooks [--yes]
```

**Parameters:** `--yes` (also `-y`) skips the confirmation and trusts new or changed MemIndex hooks.

**Behavior:** Check Codex's hook trust and show what needs trust. On a terminal, ask before writing, with yes selected by default. Declining or running without a terminal and without `--yes` leaves trust unchanged and prints the command to run later. Codex records no memory until the hooks are trusted. Already trusted hooks need no change.

**Output:** `Codex hooks: trusted OK` after trust succeeds. If Codex is missing, too old to report trust, returns an error or does not answer in time, say that trust cannot be checked and give the reason.

**Side effects:** Briefly starts Codex's app-server. After confirmation or with `--yes`, saves trust for the current MemIndex hooks in Codex's user configuration. Restart Codex sessions afterwards.

**Security:** Only hooks whose key starts with `memindex-hooks@` or `memindex@` are eligible. The approval covers the small launcher, not the MemIndex code it starts, so an update that changes only MemIndex's code does not ask again. Other plugins' hooks are left alone.

**Related:** 5.1, 5.2, 5.11; [Codex setup](hooks-and-integrations.md#83-install-for-codex-cli).

## 6. Source

| Section | Repository paths |
|---|---|
| 3 | `src/npx-cli/index.ts`, `src/npx-cli/utils/paths.ts`, `src/shared/paths.ts`, `src/shared/SettingsDefaultsManager.ts`, `src/shared/integration-id.ts`, `src/npx-cli/commands/ide-detection.ts` |
| 5.1 to 5.4 | `src/npx-cli/commands/install.ts`, `src/npx-cli/commands/uninstall.ts`, `src/npx-cli/commands/server-runtime-setup.ts` |
| 5.5, 5.6 | `src/npx-cli/index.ts`, `src/npx-cli/utils/paths.ts` |
| 5.7 to 5.10, 5.15 | `src/npx-cli/commands/runtime.ts`, `src/npx-cli/commands/server.ts`, `src/services/worker-service.ts` |
| 5.11 | `src/npx-cli/commands/doctor.ts` |
| 5.12 | `src/npx-cli/commands/prune.ts`, `src/npx-cli/utils/prune-cache.ts` |
| 5.13 | `src/npx-cli/commands/telemetry.ts`, `src/services/telemetry/consent.ts` |
| 5.14 | `src/npx-cli/commands/server.ts`, `src/server/auth/sqlite-api-key-service.ts` |
| 5.16, 5.17 | `src/npx-cli/commands/runtime.ts` |
| 5.18 | `src/cli/hook-command.ts`, `src/cli/handlers/index.ts`, `src/cli/adapters/index.ts` |
| 5.19, 5.20, 5.21 | `src/services/infrastructure/WorktreeAdoption.ts`, `src/services/infrastructure/ProjectMerge.ts`, `src/services/infrastructure/CleanupV12_4_3.ts`, `src/services/worker-service.ts` |
| 5.22, 5.23 | `src/services/import/memory-import.ts`, `src/services/import/export-command.ts`, `src/services/import/export-file-name.ts`, `src/services/import/import-report.ts` |
| 5.24 | `src/services/transcripts/cli.ts`, `src/services/transcripts/claude-code-import.ts`, `src/services/transcripts/config.ts` |
| 5.25 | `src/services/memory/cli.ts`, `src/services/memory/ingest.ts` |
| 5.26 | `src/services/integrations/AntigravityCliHooksInstaller.ts` |
| 5.27 | `src/services/integrations/KimiHooksInstaller.ts`, `src/shared/kimi-paths.ts` |
| 5.28 | `src/services/integrations/T3CodeInstaller.ts` |
| 5.29 | `src/services/integrations/PiInstaller.ts` |
| 5.30 | `src/services/integrations/GrokHooksInstaller.ts`, `src/servers/mcp-server.ts` |
| 5.31 | `src/services/integrations/MuseHooksInstaller.ts`, `src/shared/muse-paths.ts` |
| 5.31.1 | `src/services/integrations/CopilotCliHooksInstaller.ts`, `src/shared/copilot-paths.ts` |
| 5.34 | `src/npx-cli/commands/codex.ts`, `src/services/integrations/CodexHookTrust.ts` |

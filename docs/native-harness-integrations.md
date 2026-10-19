# Native harness integrations

Memory provider selection and account sign-in follow the existing installer flow.

## Codex subagents

Fresh Codex subagents receive the project's memory timeline at startup. Codex sends
`SubagentStart` for these threads, so MemIndex uses that event and the same context
renderer as the root session, including worker and server runtime settings.

Forked subagents already inherit their parent's conversation. MemIndex skips the
extra timeline only when the rollout's first `session_meta` record has a nonempty
`forked_from_id`. Parent attribution alone does not imply inherited history. Missing,
unreadable or malformed metadata falls back to injecting memory. Metadata reads are
capped at 1 MiB; an oversized record also takes that fallback. An empty context does
not create an extra message, and worker-outage notices still reach the user.

After updating, review and trust changed hooks when interactive Codex prompts you,
then restart sessions opened before trusting them. `codex exec` cannot prompt for
hook trust. The installer does not update already-running sessions.

## Claude Code

The plugin saves the current assistant turn before both manual and automatic compaction. It waits up to 90 seconds for that capture to be handed off and its summary stored, or deliberately skipped. If the turn was already captured at Stop, compaction waits for that summary or reuses its completion rather than requesting another one. This reuse lasts through worker restarts for seven days. Turns without a readable transcript identity are captured separately.

Captures blocked by a temporary processing failure retry during the wait. A worker outage or deadline lets compaction continue, with queued capture left for normal processing. A handoff lost before storage never reports success; transcript replay remains the recovery path for a lost in-memory batch. Server runtime uses its existing end-of-turn pipeline.

On the next SessionStart, Endless Mode points Claude at the session record. It renders the transcript and existing memory without generating another summary. If the transcript is unavailable, the reconstructed record includes stored summaries. With Endless Mode off or unable to render, compact SessionStart reads fresh context, using cached context only if the worker cannot answer. The installer verifies the copied plugin includes the compaction hook; `npx memindex repair` replaces an incomplete installation.

## Pi

```sh
npx memindex install --ide pi
```

Restart Pi. The installer places a self-contained extension at `~/.pi/agent/extensions/memindex/index.js`, with an ESM manifest and readable license notices. `PI_CODING_AGENT_DIR` overrides the agent directory. Installation and `pi status` confirm extension-file presence; they do not check the Pi version or verify automatic memory capture.

Pi 0.79.6 provides manual recall only. Automatic capture compatibility is source-reviewed for Pi 1.0.2 and 1.0.4; other or unknown versions need a compatibility check. Check your Pi version and update Pi yourself if needed using the [Pi capture compatibility and update guidance](./pi-native-capture.md#install-and-check-capture-compatibility). A compatible Pi host and MemIndex worker use Pi's genuine session ID, capture the prompt before tool results, and summarize once per turn. Worker failures leave Pi usable; excluded projects remain excluded.

Pi provides `mem_search`, `mem_timeline`, and `mem_get_observations`. Search for IDs, inspect a timeline, and fetch only the useful records. Context injection uses the worker's checkout resolver. Observations are labeled `pi`.

```sh
npx memindex pi status
npx memindex pi uninstall
```

The installed extension keeps the contributor's MIT text in `LICENSE.txt`, the complete project Apache license and notice in `CLAUDE-MEM-LICENSE.txt` and `CLAUDE-MEM-NOTICE.txt`, and TypeBox's MIT license and version provenance in `TYPEBOX-LICENSE.txt` and `TYPEBOX-PROVENANCE.json`. Install preflights these package inputs, replaces only its seven owned files, and restores the previous files if replacement fails. Uninstall preserves unrelated files.

The recall design and text extraction build on [husniadil/pi-mem](https://github.com/husniadil/pi-mem), by Husni Adil Makmur, under MIT. An earlier Pi adapter pull request, opened upstream before the fork, was closed by its author because native Pi uses HTTP. This integration follows that HTTP design.

## DeepSeek Harness

Install DSH and its package manager (`pnpm`) first, then:

```sh
npx memindex install --ide dsh --dsh-profile web
```

`web` is the default profile for DSH 0.2; start it with `dsh web`. Choose another profile with `--dsh-profile`, including an existing `tui` profile on an older host. The installer uses DSH's own `plugin --profile <name> add --workspace-root` command to install the bundled `@memindex/dsh` package in that profile's pnpm workspace. Restart DSH and start or restart the MemIndex worker. The plugin awaits DSH's `agent/created` event to inject checkout context before the first turn. It offers `mem_search`, `mem_timeline`, `mem_get_observations`, `mem_save`, and `mem_context`.

Automatic capture belongs to the worker's existing DSH transcript watcher. The installer adds one managed watch under `~/.dsh/sessions` (`DSH_HOME` overrides the directory), using the configured `MEMINDEX_TRANSCRIPTS_CONFIG_PATH`. New installations start at the end of existing transcripts, avoiding an unexpected historical import. Current and legacy tool results use the real session-header ID, which survives a watcher restart, and `turn/end` summarizes once per turn. Existing user-managed DSH watches remain authoritative and are preserved during uninstall. Plugin ingestion and plugin summarization are off, so live capture has one writer.

The plugin uses the worker's configured address and timeout. `DSH_MEM_BASE_URL` or the plugin's `baseUrl` configuration can point recall at another worker; a remote address does not auto-start a local worker. Remote recall does not change the local transcript watch.

The add-on is independently written against [DeepSeek’s plugin contract](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/index.md), [tool authoring guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/tool.md) and MemIndex’s worker routes. The plugin entry, tools, lifecycle handlers, HTTP client and transcript mapping have been rewritten. The pinned DeepSeek SDK helpers remain bundled with their dependency licenses. Historical add-on notices in `integrations/dsh/LICENSE` and `integrations/dsh/NOTICE` remain until the old material is parked in the private archive; this change does not remove them.

## Diagnostics and limits

Use `npx memindex doctor` if the worker is unavailable. Pi and DSH honor persisted worker settings and environment overrides. A missing native bundle or failed DSH package-manager command is reported as an install failure. If the plugin installs but transcript setup is incomplete, the installer reports a warning with a retry command. Explicitly disabled transcript capture is preserved and reported.

Pi and DSH currently require `--runtime worker`; the installer rejects their combination with server runtime before copying files. Full `npx memindex uninstall` removes the managed extension, DSH plugin from recorded profiles, and managed watch while retaining unrelated host settings.

Source changes require `npm run build` before packing or installing from a checkout. Native bundles are produced by the release build and included in the npm package. The build preflights attribution before output writes, checks the exact supported TypeBox 1.1.24 package and full license, and bundles that same resolved entry. Update the dependency pin and full notice together for a later TypeBox version. Marketplace copies include the current root `LICENSE` and `NOTICE` pair.

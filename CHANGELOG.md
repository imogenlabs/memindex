# Changelog

## [Unreleased]

## [1.8.23] — Upstream fixes and improvements

### Fixed

- Muse Code on Windows now records memory. MemIndex wrote its commands in a form Muse could not run there. `npx memindex@latest update` repairs an existing setup.

- Antigravity and Grok Build chats in T3 Code now save the message you typed. T3 Code puts its own long instructions in front of it, and MemIndex used to store those instead.

- T3 Code chats started without a project now share one project, `t3-code-chats`, instead of adding a new project to your list for every chat.

- T3 Code's background guess of your next message is no longer saved as something you typed in Codex.

## [1.8.22] — Upstream fixes and improvements

### Fixed

- Hermes provider now resets prompt occurrence counts across in-place compaction so session-end summaries use the current turn's reply instead of an earlier synced reply.

- Auto-redaction now redacts long-term and short-term Amazon Bedrock API keys.

- Auto-redaction now redacts Microsoft Entra ID (Azure AD) client secrets.

- Auto-redaction now redacts base64-encoded PEM private keys such as kubeconfig `client-key-data` and Kubernetes TLS secret keys.

- Auto-redaction now redacts Bitbucket access tokens and app passwords.

- Auto-redaction now redacts secret tokens in Zapier, Feishu/Lark, Google Chat, DingTalk, and WeCom webhook URLs.

- Auto-redaction now redacts encrypted Sigstore and cosign PEM private keys.

- Auto-redaction now redacts crates.io API tokens and NuGet API keys.

- Auto-redaction now redacts base64 `"auth"` registry logins in Docker config and Kubernetes pull secret JSON.

- Auto-redaction now redacts unpadded base64url signatures in Teams workflow, Power Automate, and Logic Apps trigger URLs.

- Auto-redaction now redacts Together AI, Jina AI, Cursor, Voyage AI, and Weights & Biases API keys.

- Auto-redaction now hides tool responses for additional credential-reading CLI commands (infisical, railway, netlify, firebase, chamber, dotenvx, pulumi --show-secrets, keyring, and rbw).

- Auto-redaction now redacts Dynatrace, Harness, EasyPost, and Flutterwave secret keys.

- Auto-redaction now redacts base64 `_password=` and `_auth=` registry credentials in `.npmrc` files.

- Auto-redaction now redacts OpenShift OAuth access tokens (`sha256~…`).

- Prompts containing only system reminders or injected memory context (such as image-only turns) are no longer treated as private turns.

## [1.8.21] — Upstream fixes and improvements

### Changed

- Approve MemIndex in Codex once, not after every update. Newer Codex versions dropped the approval whenever any MemIndex file changed, and recorded nothing until you approved again. MemIndex's Codex hooks are now a small plugin that stays the same between releases. Codex asks one more time after this update. After that it asks only if that small plugin changes, so it no longer asks when an update changes MemIndex's own code.

### Fixed

- Hermes provider now tracks prompt occurrence counts so session-end summaries do not select an earlier turn's reply when a prompt is repeated and an older transcript is passed.

- Hermes provider now tracks the fallback prompt recorded by `sync_turn` so session-end summaries use the transcript's latest reply.

- Avoid quadratic regex backtracking in generic token redaction on long values with a missing closing quote.

## [1.8.20] — Upstream fixes and improvements

### Fixed

- Keep Hermes turn privacy state on the client across mid-turn compaction so tool output from a wholly `<private>` turn is not recorded after compaction.

- Stop OpenClaw `after_compaction` from posting a synthetic session-init prompt so wholly `<private>` turns stay private after mid-turn compaction.

- Skip replies to wholly `<private>` prompts when reading the previous session's last assistant message for next-session context.

- Never send the reply to a wholly `<private>` prompt as the closing session reply in Hermes or OMP when a session closes, switches, or compacts before the next public prompt gets a reply.

- Redact API keys and tokens from ElevenLabs, Fireworks AI, Tavily, Firecrawl, HubSpot, Vercel Blob, Dropbox, Typeform, JFrog Artifactory, and Mailchimp across the worker, Cowork hook, and Eve provider.

- Redact `sig=` signatures in Azure shared access signature (SAS) URLs while keeping the rest of the URL readable.

- Cover camelCase credential keys (`apiKey`, `accessToken`, `clientSecret`), `*_APIKEY` env vars, and `X-Api-Key` headers in generic redaction patterns and structured JSON redaction.

- Redact GitHub App refresh tokens (`ghr_...`) at their real 76-character length instead of matching only 36 characters.

- Redact `.npmrc` `:_authToken=` registry tokens that do not have an `npm_` prefix while keeping `${NPM_TOKEN}` references readable.

- Keep tool output and replies from wholly `<private>` turns off the server in server runtime.

- Apply `MEMINDEX_SKIP_BASH_PATTERNS` and credential-reader output redaction to OpenClaw `exec` and Qwen Code `run_shell_command` shell tools.

- Use `calculateObservationTokens` in timeline output so token estimates match search and include title, subtitle, narrative, and facts.

- Strip `<private>` blocks from watched memory notes and skip notes that contain nothing else.

## [1.8.19] — Upstream fixes and improvements

### Fixed

- The Cowork hook now reads hosted pairing credentials (`MEMINDEX_API_KEY`, `MEMINDEX_PROJECT_ID`, `MEMINDEX_API_BASE`) when stored inside the `env` block of `~/.memindex/settings.json`.

- The Cowork hook now strips nested `<private>` (and HTML-escaped `&lt;private&gt;`) regions whole and ignores malformed closing tags with attributes.

- File-context hooks now render dedicated icons for `security_alert`, `security_note`, and `sensitive` observation types.

- A MemIndex hook can no longer start endless copies of itself on a computer where the agent is not allowed to read the hook file, for example inside a sandbox.

- The runtime installer now falls back to Bun's SHA-512-verified npm package when GitHub is unreachable or stalls, and writes verified bytes directly on Windows when a security program locks the staged executable against rename.

- Endpoint URL classification now restricts private IPv4 checks (`127.`, `10.`, `192.168.`, `172.16–31.`) to actual IPv4 literals so public DNS names starting with private address prefixes (such as `10.example.com`) are treated as remote and require an API key.

- Memory ingest now strips `<private>` blocks and redacts configured secrets from imported note frontmatter and body before storing observations.

- Muse agent chats stay in the right session when MemIndex restarts while a note is still being saved, and `npx memindex install --ide muse-agent --no-auto-start` no longer starts the worker service.

- Strip private blocks and secrets from persisted Claude Code Bash outputs before cutting head and tail so private text or key bodies cannot survive a cut.

- Keep replies to wholly private prompts out of summaries in the transcript watcher, OpenCode, OpenClaw, and OMP integrations.

- Auto-redaction now redacts API keys and tokens from 16 additional providers: PostHog, Resend, LangSmith, Pinecone, Contentful, Buildkite, CircleCI, HCP Terraform, SonarQube/SonarCloud, Infisical, Prefect, Frame.io, Sourcegraph, Infracost, Scalingo, and Clojars.

- Auto-redaction now redacts age encryption secret keys (`AGE-SECRET-KEY-1...`).

- Auto-redaction now redacts Airtable personal access tokens (`pat<14 chars>.<64 hex>`).

- Auto-redaction now redacts Apify API tokens (`apify_api_...`).

- Secret redaction now redacts AWS secret access keys and session tokens passed as command-line or function arguments (such as `aws configure set aws_secret_access_key …`, `setx`, or `SetEnvironmentVariable`) without matching file paths typed after the key name.

- Credential-reader output redaction now also covers Azure CLI commands that print access keys (`az ... keys list`, `az ... list-keys`, `az ... show-connection-string`, and `az acr credential show`).

- Auto-redaction now redacts `AccountKey=` and `SharedAccessKey=` keys in Azure connection strings.

- Auto-redaction now redacts Brevo API and SMTP keys (`xkeysib-...` and `xsmtpsib-...`).

- Secret redaction now redacts Cloudflare global API keys (`cfk_`), user API tokens (`cfut_`), and account API tokens (`cfat_`).

- Auto-redaction now redacts secrets in colored terminal output (ANSI color/erase codes before or inside a secret, both raw and JSON-escaped).

- Auto-redaction now leaves source code, package versions, and prose after `cookie:` or `cookie =` alone while continuing to redact cookie headers and `.env` cookie assignments.

- Credential-reader detection now only matches commands in executable positions (including subshells, command substitutions, and `sh -c`) instead of ordinary arguments like `rg "gh auth token"` or `echo gh auth token`.

- Credential-reader output redaction now matches Windows `.exe` command names (such as `gh.exe auth token`) and only matches the Kubernetes `secret`/`secrets` resource rather than namespaces containing `secret`.

- Observation hooks now apply command-aware credential-reader redaction before writing events to the hook spool on disk.

- Redaction now replaces the entire tool response of shell commands that print bare credentials (such as `gh auth token`, `security find-generic-password -w`, `op read`, `vault read`, `aws secretsmanager get-secret-value`, `aws ssm get-parameter --with-decryption`, `kubectl get secret`, and `pass show`) with `<redacted type='credential_reader_output'/>`.

- Credential-reader detection now treats quoted option values containing spaces or separators (such as `op --account "My Team; EU" read`) as a single value while still matching quoted subshells like `sh -c "gh auth token"`.

- Server event ingestion now applies command-aware credential-reader redaction before storing shell tool responses in Postgres.

- `Shell` and `bash` tool names are now recognized by shell-command extraction so credential-reader redaction and `MEMINDEX_SKIP_BASH_PATTERNS` apply to Muse and OMP captures.

- Credential-reader detection now handles quoted program paths, case-insensitive command names, continued lines, options before subcommands (such as `op --account work read`), and Kiro's `execute_pwsh` shell tool.

- `curl` cookie redaction now also handles quoted paths to `curl`, line continuations before the cookie value, and unquoted cookie lists separated from following commands.

- Auto-redaction now redacts cookies passed to `curl` via `-b` or `--cookie`.

- Secret redaction now redacts Docker Hub organization access tokens (`dckr_oat_…`) in addition to personal access tokens (`dckr_pat_…`).

- Secret redaction now covers all documented Doppler token types (`dp.pt.`, `dp.ct.`, `dp.sa.`, `dp.said.`, `dp.scim.`, `dp.audit.`, and `dp.st.` with optional config names).

- Auto-redaction now redacts Duffel API tokens (`duffel_test_...` and `duffel_live_...`).

- Auto-redaction now redacts Figma personal access tokens (`figd_...`).

- Auto-redaction now redacts Fly.io personal and macaroon tokens (`fo1_...`, `fm1a_...`, `fm1r_...`, `fm2_...`).

- Auto-redaction now redacts Google AI Studio Gemini auth keys (`AQ.Ab...`).

- Auto-redaction now redacts GitHub App installation tokens in their new JWT form (`ghs_<appId>_<jwt>`).

- Secret redaction now covers all documented GitLab token prefixes (including `glrtr-`, `gljsrt-`, `glwt-`, `glffct-`, `glhcat-`, and routable dot-separated token segments).

- Cowork hook and Eve provider redaction now also redact Google OAuth client secrets (`GOCSPX-...`).

- `kubectl get` and `oc get` credential-reader matching now checks only the requested resource argument instead of matching namespace, label, or object names containing `secret`.

- Auto-redaction now redacts Mailgun private API keys (`key-...`).

- Auto-redaction now redacts Mapbox secret (`sk.eyJ...`) and temporary (`tk.eyJ...`) access tokens wherever they appear. Public `pk.` tokens stay readable unless they follow a name such as `access_token=`.

- Credential-reader output redaction now also covers `aws ecr get-login-password`, `aws codeartifact get-authorization-token`, `lpass show`, `git credential fill`, git credential helpers, and `heroku config`.

- Credential-reader output redaction now also covers `aws configure get` for secret keys/session tokens, `gcloud secrets versions access`, `az keyvault secret show`, `bw get`, `doppler secrets get`/`download --no-file`, `secret-tool lookup`, `oc get secret`, and `gopass show`.

- Credential-reader output redaction now also covers `op item get --reveal`, `kubectl config view --raw`, `sops decrypt` / `sops -d`, and `ansible-vault view`.

- Auto-redaction now redacts Neon API keys (`napi_...`).

- Auto-redaction now redacts Netlify personal access, CLI, and OAuth tokens (`nfp_...`, `nfc_...`, `nfo_...`).

- Auto-redaction now redacts New Relic user API keys (`NRAK-...`).

- Auto-redaction now redacts 1Password service account tokens (`ops_eyJ...`) and account Secret Keys (`A3-...`).

- Secret redaction now redacts PlanetScale service tokens (`pscale_tkn_`), OAuth tokens (`pscale_oauth_`), and database passwords (`pscale_pw_`), including when passed directly after `mysql -p`.

- Auto-redaction now redacts ReadMe API keys (`rdme_...`).

- Auto-redaction now redacts Replicate API tokens (`r8_...`).

- Auto-redaction now redacts RubyGems API keys (`rubygems_<48 hex>`).

- Auto-redaction now redacts Shippo API tokens (`shippo_live_...` and `shippo_test_...`).

- Auto-redaction now redacts Slack browser session tokens (`xoxc-...`) and cookies (`xoxd-...`).

- Auto-redaction now redacts Square access tokens (`EAAA...`, `sq0atp-...`) and application secrets (`sq0csp-...`, `sq0csb-...`).

- Secret redaction now redacts Supabase project secret keys (`sb_secret_…`) while leaving public `sb_publishable_…` keys intact.

- Auto-redaction now redacts Tailscale keys (`tskey-<type>-<id>-<secret>`).

- Secret redaction now redacts Telegram bot tokens both standalone and inside `api.telegram.org/bot<token>/…` URLs.

- Truncated PEM private keys now also redact a final 16-to-59-character base64 line when additional output follows it.

- A private key that was cut off before its last line (for example in `head` output) is now removed before anything is saved, including when another key follows it.

- URL password redaction now redacts the entire password when it contains unescaped `@` characters (including leading `@` or repeated `@@`) without consuming `@` characters after the host.

- Auto-redaction now redacts Vercel personal access, integration, app, and AI Gateway tokens (`vcp_...`, `vci_...`, `vca_...`, `vcr_...`, `vck_...`).

- Harden redaction and Cowork settings resolution from PR #891 review: preserve top-level Cowork pairing fields alongside nested `env` keys, parse serialized or truncated shell `tool_input` in Postgres agent-events ingestion, handle backslash escapes in `curl` cookies, recognize `--request-timeout` and multi-resource `kubectl get` secrets, bound `$(...)` parsing to linear time, and improve shell command-position detection across wrappers, control structures, comments, heredocs, and Windows launchers.

- `ServerClient.addObservation` and `POST /v1/memories` now strip `<private>` tags and redact secrets from content and metadata, rejecting private-only content before HTTP or database writes.

- `MEMINDEX_CLAUDE_CONFIG_DIR` and `MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR` are now file/environment-only settings and can no longer be overwritten via `POST /api/settings`.

- The daily memory backup no longer fails, and waits a full day for its next try, when another process is opening or closing the memory database at that moment.

- CloudSync hub status probes now return their result directly instead of mutating shared fields, preventing concurrent or reentrant probes from clobbering auth-pause state or mutating state after stop.

- `npx memindex update` now repairs more agent tool setups. It handles settings files that contain comments or trailing commas, keeps your own settings and comments as they are, and refreshes a plugin copy that is missing files. When a repair fails, the summary says why instead of listing the tool as repaired, and it names any hook file it could not read or change. Running `npx memindex t3code uninstall` a second time now says there is nothing left to remove.

- Clarify the Claude provider dropdown labels in the viewer settings so they describe the configured Claude auth method in both AI Provider and Quota Fallback.

- `npx memindex sync status` no longer ends with a crash message and a failure code on Windows.

- Work-state writes now redact configured secrets from fields before storing or returning to-do list entries.

### Security

- On a team server, `MEMINDEX_RATE_LIMIT_PER_MIN` now also limits the viewer's data requests. Before, it covered only the `/v1` API and the session routes.

## [1.8.18] — Upstream fixes and improvements

### Fixed

- Write the credential `.env` file atomically with owner-only `0o600` permissions instead of truncating in place and chmodding afterwards.

- Preserve token-like text (such as `| ~25 |` or `| - |`) inside folder timeline titles when formatting `CLAUDE.md` files.

- Reject observations and summaries whose exported parent session was rejected for a different local session across both worker and multi-request CLI imports, while still restoring children when the local session is the same one.

- Redact secrets from tool input before writing entries to `observer-audit.log`.

- Redact secrets in the observer reply preview before truncating and writing it to worker logs.

- Include supplementary Hiragana and Katakana script blocks in unsegmented-script search detection and run splitting.

- Unify API-key scope admission across SQLite and Postgres server runtimes and deny non-wildcard keys when a route declares an empty required-scopes list.

- Sign server `better-auth` sessions with a resolved persistent secret from `BETTER_AUTH_SECRET` / `AUTH_SECRET` (minimum 32 characters) or an owner-only per-install secret file instead of the default fallback.

- Derive the `GET /api/settings` secret mask from credential-shaped file-only settings alongside explicit credential keys so newly added secret settings are masked automatically.

- Resolve missing-leaf paths through their deepest existing ancestor and follow dangling symlinks before checking workspace containment in smart file reads.

- Compute historical telemetry backfill read tokens from the live observation content fields (`title`, `subtitle`, `narrative`, `facts`) with `calculateObservationTokens` instead of the unused `text` column.

- Confirm authoritative hosted publication lag from coherent projection cursors in sync presentation without requiring a local device download timestamp.

## [1.8.17] — Upstream fixes and improvements

### Fixed

- The installer now opens with a plain MemIndex welcome. The animated picture it used to play carried the name of the project MemIndex started from. The agent list no longer shows the word "undefined" next to Windsurf.

- Setup that fails, is cancelled or is interrupted partway no longer leaves MemIndex stopped. If setup had stopped it, setup now starts it again and says so. With `--no-auto-start` it stays stopped, as asked.

## [1.8.16] — Upstream fixes and improvements

### Fixed

- Setup and `npx memindex doctor` now tell the truth about a Grok Bot whose chats MemIndex cannot read. Some Grok Bots keep their chats in a private database and write no transcript files. On those, setup used to create empty transcript folders and a watch that saw nothing, so it looked set up while recording nothing. Now it creates no folders and no watch, removes the watch an earlier version left, says in plain words that chats on this Grok Bot cannot be recorded on this machine, and prints the instruction to give the bot: search memory before work and call the `save_memory` tool when it finishes. Doctor shows the same note, and no longer reports a missing AI sign-in as an error on a computer where Grok Bot is the only tool. Grok Bots that write transcript files work as before.

- Setup and `npx memindex status` now say so when chats are being recorded but no notes can be written from them, for example because no AI provider is signed in on that computer, and how to fix it. Before, both looked fine and only `npx memindex doctor` showed the problem.

- Antigravity chats in T3 Code are now recorded. T3 Code runs Antigravity from a settings folder of its own that MemIndex did not set up, so those chats were missing from your memory. Run `npx memindex@latest install --ide t3code` once, then restart T3 Code. Setup also no longer reports a failure when T3 Code lists Claude Code or Codex and you do not have it installed.

## [1.8.15] — Upstream fixes and improvements

### Fixed

- Antigravity: every MemIndex hook now stays inside one short time limit while the memory worker is starting. The combined start hook used by older Antigravity versions could take twice as long, and the session-start save check and outage reporting could run past the limit.

- Turning on Cloud Sync with a large memory, or restarting while notes are still being indexed, no longer makes MemIndex look dead. Health checks and saves keep answering while the search index catches up, indexing itself is faster, and the log gets one line a minute instead of several for every waiting note.

- Setting up Muse agent recording on a Linux machine with no systemd user session no longer leaves a worker that never comes back after the machine is rebuilt. Setup now adds a start script, a shell startup block and, where available, a cron `@reboot` entry, and says plainly which of them will restart the worker and when. If nothing on the machine can restart it, setup now fails with a clear warning instead of reporting success.

## [1.8.14] — Upstream fixes and improvements

### Changed

- Codex now shows a short memory list when a session starts: the project, the eight newest notes one per line, and how many more there are. It used to print about 70 lines, including instructions meant for the model and a private viewer link. Codex still gets the full memory behind the scenes.

## [1.8.13] — Upstream fixes and improvements

### Fixed

- Antigravity no longer piles up memory hooks while MemIndex is starting. Each hook now gives up after about a second if MemIndex is not ready, so your Mac is not flooded with waiting processes, and MemIndex tells you when it cannot be reached instead of failing quietly.

## [1.8.12] — Upstream fixes and improvements

### Added

- Codex now shows your recent memories on screen when a session starts, as Claude Code does. To turn it off, set `MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT` to `false`. Subagents and the memories sent again after compaction stay off screen.

### Fixed

- Observation deduplication now orders historical seconds-epoch rows by their true timestamp rather than raw numeric value, keeping the oldest canonical row in Tier-0 merges and including recent legacy rows in Tier-1 candidate scans.

- Harness capture POST requests (shared harness client, OMP, OpenCode, and DSH) now set `keepalive: false` so Bun does not transparently replay live handoffs when a reused socket closes before the worker replies.

- Shared the live paid-send budget across Claude SDK exits, retries, and provider fallback so a batch whose two sends are spent is parked and reported instead of resent, while keeping pre-inference 429 and context-overflow refusals free.

- Pi memory tools (`mem_search`, `mem_timeline`, `mem_get_observations`) now wait up to the worker search fallback budget instead of timing out at 5 seconds on large Chroma stores.

- Keyword search now includes decomposed/extended Hangul jamo and Myanmar extension script blocks in unsegmented-script substring matching.

- Bounded MemIndex hosting sync hub responses to 32 MiB (and error bodies to 64 KiB) and automatically halved pull page size when a valid page exceeds the byte cap.

- Capped Zstandard transcript frame decompression to 64 MiB (checking both declared header content size and decoder output length) and skipped oversized frames instead of stalling the transcript watcher.

- MemIndex keeps working in your other agent tools after an update. Before, `npx memindex update` refreshed only Claude Code. Codex, Antigravity, Cursor, Goose and the rest kept pointing at a folder the update had removed, so memory stopped working there. Now update repairs each of those tools and changes only the broken path. Your own settings stay. The closing box names the tools it repaired, and anything only you can fix is listed below it. `npx memindex doctor` lists any tool still set up for an older copy. `npx memindex status` says when a newer release is out.

- Viewer GitHub star counts between 999,950 and 999,999 now render as `1.0M` instead of `1000.0k`.

## [1.8.11] — Upstream fixes and improvements

### Fixed

- Schedule Chroma backfill projects by remaining backlog in a sliding concurrency window so small projects are not starved behind large backlogs.

- Skip restarting `chroma-mcp` on a read timeout when another call answered on the same transport after the read was sent, and make the Chroma search budget configurable via `MEMINDEX_CHROMA_SEARCH_BUDGET_MS` (5000–25000 ms, default 20000 ms).

- Select the newest observations and summaries accurately across mixed historical seconds and milliseconds timestamps while keeping indexed seeks.

- Format memory ingest dry-run prose sizes using B, KiB, MiB, and GiB, stepping up when rounding reaches 1024.

- Give OpenCode native memory search enough timeout budget to wait for the worker's Chroma search budget plus keyword fallback, and report incomplete searches accurately instead of claiming the worker is not running.

- Deduplicate each `projectReadKeys` UNION arm with `SELECT DISTINCT` before sorting to avoid large SQLite temp-file spills on big projects.

- Preserve plain-string stored facts and file paths in `parseJsonArray` and folder `CLAUDE.md` headings instead of dropping them or falling back to `General`.

- Unwrap echoed field labels (such as `**title**: ...` and `[**field**: ...]`) across XML parsing, semantic recall context, and viewer observation cards.

- Refuse foreign browser reads on `GET /api/logs` and `GET /api/chroma/status` with 403 while keeping viewer, CLI, hook, and MCP callers working.

- Always close the stdio transport in a `finally` block during the worker's MCP loopback self-check so a connect timeout or error does not leave an orphaned MCP child process running.

## [1.8.10] — Upstream fixes and improvements

### Added

- MemIndex now remembers what your Muse agent does. Run `npx memindex install --ide muse-agent` on Muse's machine: MemIndex reads its conversation log, starts a new session after 30 quiet minutes, and keeps running in the background.

## [1.8.9] — Upstream fixes and improvements

### Changed

- Skip non-matching secret redaction regexes with fast per-pattern prefilters and avoid per-call allocations when no patterns are disabled or customized.

### Fixed

- Check both observations and session summaries (including merged projects) when deciding whether to show the SessionStart welcome hint so projects with only saved summaries still receive context injection.

- Keep MemIndex's own Cursor MCP recall tool calls (`search`, `timeline`, `get_observations`, `get_tool_uses`) out of observation capture by qualifying them with their MCP server key.

- Honor standalone `type:<id>` selectors in `scripts/export-memories.ts` by filtering observation exports with `type=observations` and `obs_type=<id>`.

- Split large `/api/sdk-sessions/batch` lookups in `scripts/export-memories.ts` at the worker JSON body size limit and merge deduplicated sessions newest-first.

- Skip file-context timeline lookups for Claude Code Code Mode REPL inner tool calls (`repl_` tool_use IDs) whose read results are consumed by the script rather than the model.

- Truncate stored tool error text on UTF-16 code point boundaries across Pi and DSH integrations so surrogate pairs are not split into U+FFFD replacement characters.

- Refuse MCP file tool requests when the server workspace is the filesystem root, with an error message explaining how to point the client at a project directory.

- Continue polling Markdown memory folders beyond the first 500 files across subsequent polls instead of stopping permanently after the first 500 entries.

- Send observer instructions in the Claude SDK system prompt and wrap observed assistant messages as untrusted data in progress-summary prompts so summary requests are not mistaken for injected instructions.

- Truncate OpenCode tool-call schema descriptions, examples, and error enrichment notes on UTF-16 code point boundaries so surrogate pairs are not split.

- Persist an explicit `MEMINDEX_WORKER_PORT` on fresh installs and bound Codex plugin-list install verification with a 10-second timeout and scoped JSON query.

- Apply project exclusion patterns to folders reached through symlinks or Windows junctions (such as macOS `/tmp` -> `/private/tmp`) while keeping wildcard characters in symlink target names literal.

- Index newly saved Cursor user prompts in Chroma during `/api/sessions/init` even when observer startup is deferred, without waiting for a later backfill.

- Format legacy second-precision timestamps through `epochMs()` in search index, timeline, and timeline anchor output so older rows display at their real date and time instead of January 1970.

- Preserve semantic search rows beyond the first 100 per category when `limit` is omitted in relevance-ordered searches.

- Pass batch source file paths to `tree-sitter query` via `--paths` instead of command-line arguments so large batches of small files do not hit OS argv limits.

- Refuse tree-sitter asset downloads larger than 64 MiB while streaming instead of buffering unbounded response bodies into memory before digest verification.

- Agents now hear at startup, not only in the search tool, that MemIndex records their sessions, so none of them treats its memory as read-only.

- Clear the previous project's prompts before paint when switching projects in the viewer so stale prompts do not flash for one frame.

- Apply the 10-second legacy user-prompt retry deduplication window consistently across both second-precision and millisecond-precision timestamps in the viewer feed.

- Include sessions from whole-project merges in the viewer Sessions filter while preserving their original project names.

- Cap non-streamed LLM chat-completion success responses at 32 MiB and reject oversized replies as output failures instead of buffering unbounded response bodies.

- Reject cross-origin and foreign-page browser requests to `GET /api/settings` and `GET /stream` with HTTP 403 while continuing to allow same-origin viewer, CLI, hook, and MCP callers.

- Log a warning every minute with the current boot phase and elapsed time while worker background initialization is still running, and clear the watchdog once initialization settles.

- Persist stuck-port outage diagnoses across hook processes so later hooks surface port remediation instead of generic worker restart instructions.

## [1.8.8] — Upstream fixes and improvements

### Fixed

- Treat `session-memory` as a directory segment when skipping SDK metadata in observation capture, so source files such as `session-memory.ts` or `session-memory-tests/index.ts` are still captured.

- Keep a running ChromaSync writer on its resolved default fact mode until a rebuild transition commits, and drain in-flight live observation writes before deleting the collection during a fact-mode transition.

- Mark projects for Chroma rebuild when changing the observation fact mode even if the collection was already deleted while saved indexing watermarks remain.

- Preserve already-retrieved semantic matches when a subsequent Chroma candidate-expansion query fails or hits the search deadline.

- Read UTF-8 BOM-prefixed Claude `settings.json` files when checking legacy auto-memory ownership.

- Recognize legacy `MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED` ownership records for non-default `CLAUDE_CONFIG_DIR` profiles when the default Claude profile does not hold the override, so uninstall cleanly restores auto-memory on custom profiles.

- Match `resolveClaudeCredentialIdentity` to the effective OAuth login source so changing an unused `CLAUDE_CODE_OAUTH_TOKEN` in `.env` while a valid stored Claude login is active does not drop an active quota cooldown.

- Compare `NODE_EXTRA_CA_CERTS` and other non-proxy Claude settings env keys case-sensitively on POSIX platforms.

- Forward `NODE_EXTRA_CA_CERTS` from Claude's `settings.json` `env` block to the observer process when not already exported in the environment.

- Preserve trailing comments, spacing, and CRLF line endings when rewriting boolean flags in Codex `config.toml`.

- Refuse duplicate corpus creation with HTTP 409 (`CORPUS_ALREADY_EXISTS`) instead of overwriting an already saved corpus and its filter.

- Preserve DSH tool failure status when a retained transcript schema predates the `isError` field mapping, so failed writes do not record modified-file evidence after tool-name canonicalization.

- Validate structured export responses for full-history exports as well as keyword exports so an older worker's text fallback cannot overwrite an existing archive.

- Drop stale `session_end` hook-spool entries for sessions that never started quietly instead of moving them to `expired/` with an error log.

- Instruct agents to run `npx memindex restart` and `npx memindex status` when a MemIndex outage notice asks for a restart, while guarding against repeated restarts within the same outage streak.

- Keep expanded file contents out of saved OpenCode v1 prompts and per-prompt semantic recall while preserving user-authored line comments.

- Release a Pi tool-call deduplication claim when posting an observation to the worker fails, allowing a subsequent matching callback to retry.

- Preserve captured Pi tool arguments when retrying a failed tool-result send from `message_end`.

- Order shallow progressive-search timelines across mixed legacy epoch-second and current epoch-millisecond rows without full-table scans.

- Preserve the exact anchor timestamp in its own epoch-unit partition during progressive timeline queries so fractional legacy-second anchors do not match themselves.

- Use the current rate-limit event's extra-usage activity flag when evaluating the paid-usage reserve threshold, so a stale inactive cached flag does not bypass the reserve once paid usage becomes active.

- Skip synchronous full-table `LIKE` substring fallback scans on the FTS5 keyword leg during hybrid relevance fusion so zero-match natural-language queries do not stall the worker event loop.

- Use a page-independent candidate floor for relevance fusion in Chroma search so paginating filtered relevance results no longer repeats or skips promoted matches across page boundaries.

- Bound the merged-index pagination window (`offset + limit <= 1000`) in `SearchManager` before loading full category rows.

- Delegate hybrid relevance fusion and empty-category keyword reads in `SQLiteSearchStrategy` to the context read worker so `/health` stays responsive during SQLite scans.

- Page filter-only and Chroma-off mixed-kind text search results as a single merged list when `offset > 0`, using the displayed slice for counts and telemetry.

- Pass validated `limit` and `offset` search pagination parameters as numbers so prompt relevance pagination returns one page instead of concatenating string offsets.

- Keep relevance search pages stable across candidate windows by voting over a fixed 100-rank semantic prefix and appending deeper semantic continuation candidates after keyword matches.

- Keep hybrid relevance pagination stable beyond 100 rows by voting RRF over a fixed 100-row prefix and appending deeper candidates without re-ranking earlier pages.

- Migrate saved retired shipped Sonnet pins (`claude-sonnet-4-5` and `claude-sonnet-4-6`) to the `sonnet` alias on non-gateway installs.

- Preserve declaration-order precedence for bare symbol lookups in `smart_unfold` so qualified aliases are checked before unqualified fallback and earlier overloaded or property aliases are not shadowed by later nested symbols.

- Allow MemIndex hosting sync to upload observations with legacy non-array `facts` and `concepts` values using the same fallback decoding as local indexing.

- Rename the internal protocol payload cap constant to `MAX_PROTOCOL_PAYLOAD_CODE_UNITS` to match its UTF-16 code-unit check and add regression coverage for large CJK frames.

- Include prompts from merged projects in the viewer prompt feed by resolving project read keys in `PaginationHelper.getPrompts` and keeping scoped prompt pages in the viewer.

## [1.8.7] — Upstream fixes and improvements

### Added

- Chroma: added `MEMINDEX_CHROMA_FACT_MODE` (`separate`, `joined`, or `off`) to tune observation-fact indexing granularity and automatically rebuild the collection once when the mode changes.

### Fixed

- CLI: Claude auto-memory override ownership is now tracked per Claude settings file so uninstalling one profile cannot remove another profile's setting.

- Rank file-search matches across pages with Chroma before applying metadata pagination so older semantically relevant observations are not excluded from page 1.

- MCP: `get_observations` now declares its `project`, `orderBy`, and `limit` worker filters in its schema, and local `search`, `timeline`, and `get_observations` reject `projectId`-only calls instead of querying across all projects.

- Include `NODE_EXTRA_CA_CERTS` in the observer proxy environment allowlist so observers behind TLS-intercepting proxies trust the configured CA bundle.

- OpenClaw: observation notifications now escape Markdown syntax per channel (Telegram and Discord) without adding stray backslashes on plain-text channels.

- Name arguments that OpenCode's host input repair silently drops from MemIndex tool calls so the model sees which keys were ignored.

- Qualify failed tool calls across Pi and DeepSeek Harness (DSH) with structured validation issues, private-tag and argument stripping, canonicalized built-in tool names, and opt-in Pi validation hints.

- Search: multi-term prompt search now matches prompts containing every query term in any order, matching observation and summary search.

- Search: prompt search in relevance order now ranks matching prompts by BM25 instead of returning newest-first.

- Add opt-in `MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE` so Claude subscription observers can continue on paid extra usage when Claude's current rate-limit event confirms extra usage is available.

- Disambiguate overloaded C++ function and method definition bodies in smart_outline, smart_unfold, and smart_search.

- Distinguish Python `@property`, `.getter`, `.setter`, and `.deleter` accessor bodies in smart_outline, smart_unfold, and smart_search.

- Report workspace-relative file paths from `smart_search` when narrowed by `path` so `smart_outline` and `smart_unfold` can open them directly.

- Prevent skipped transcript records (missing, null, or unknown content) in the newest tail-read chunk from latching a blank fallback over an older tool-only synthesis.

- Recovering from a worker that was stopped without cleanup no longer treats unrelated Windows system processes as that worker's leftovers.

## [1.8.6] — Upstream fixes and improvements

### Fixed

- Agents connected to MemIndex no longer say memory is read-only: the search and save-note tools now say the session is recorded automatically.

## [1.8.5] — Upstream fixes and improvements

### Changed

- Code outlines use the newer tree-sitter command-line tool, checked against the official release before it runs.

### Fixed

- Chroma MCP now freezes its uvx dependency resolution with `--exclude-newer` (`MEMINDEX_CHROMA_EXCLUDE_NEWER`, defaulting to the release cutoff) so uvx reuses a single cached environment instead of rebuilding a new one on every transitive release.

- Added optional `MEMINDEX_FIELD_CONDENSE_MAX_THINKING_TOKENS` and `MEMINDEX_FIELD_CONDENSE_MAX_REPLY_CHARS` streaming caps for Claude oversized-field condense calls so runaway thinking or reply streams stop the child immediately and fall back to head/tail truncation.

- Keep copy-mode scoped Codex `auth.json` in sync with the user's real login around every turn (newer wins, atomic publish-back).

- Publish copy-mode scoped Codex `auth.json` refreshes back to the user's login before removing the private home during app-server teardown.

- Date bound parsing now rejects numeric epoch values outside the valid JavaScript Date range with 400 INVALID_DATE instead of passing an invalid Date to database queries.

- Docker: `docker/memindex/run.sh` now defaults `MEMINDEX_CONTAINER_MODE` to `shell` so the quickstart opens an interactive shell and forwards passed commands instead of starting server mode.

- Preserve existing export archives when keyword search fails by using a strict `export` search format that propagates FTS5 read errors instead of returning empty results.

- `npx memindex` runs again: version 1.8.4 stopped at start on update and install with a "Dynamic require" error.

- OpenClaw shell installer now captures the previous memory slot owner before running OpenClaw plugin install/enable commands so uninstall can restore it.

- Trace missing required keys on MemIndex tool calls in OpenCode V2 `execute.before`, enrich failed validation errors with schema-derived guidance after capture, and clarify `work_state_write`'s single-entry description.

- Scope Claude quota cooldown holds by the active `.env` credential identity so switching or rotating keys drops the previous credential's hold immediately.

- Redact manually saved memories (`save_memory`) — text, title, and metadata — before storing in SQLite or syncing to MemIndex hosting and Chroma.

- Worker relevance search now fuses Chroma semantic ranks and SQLite FTS5 keyword ranks using reciprocal rank fusion (k=60), so exact identifier and older keyword matches are no longer crowded out by Chroma's top page while per-prompt injection retains the recency window.

- Rejected unknown `status` and `source_type` filters on `/v1/jobs` listing endpoints with HTTP 400 `INVALID_FILTER` instead of silently dropping the filter.

- `POST /v1/jobs/:id/retry` no longer answers as queued while a worker still holds the BullMQ job from a prior run; it moves the row back to `failed` with `retry_republish_failed` and returns HTTP 409 so the caller can retry once the run finishes.

- Smart file unfold now skips JavaScript and TypeScript regular expression literals when scanning for block comment openers so backticks inside regexes do not hide later doc comments.

- SQLite JSON deserialization warnings no longer log raw column values or parse error messages that could leak stored tool input or memory text.

- Strip `<private>` and other memory tags from worker request tool-input log summaries after redaction.

- Installer & uninstaller: `npx memindex install` now records when it writes `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` into Claude Code settings, and `npx memindex uninstall` only removes that key when MemIndex owns it (notifying the user if an unowned value is left in place).

- Stopping a process on Windows no longer counts an unrelated, long-running process as part of the tree when Windows has reused its parent's process number.

- Stopped writing the unused `CAPTURE_BROKEN` marker file from the worker spawner and `bun-runner.js`, relying on `logs/runner-errors.log` instead.

- Make `MEMINDEX_WORKER_PORT` a file/environment-only setting (read-only in the viewer and ignored by `POST /api/settings`) so live saves cannot spawn a second worker on the same data directory.

## [1.8.4] — Upstream fixes and improvements

### Added

- Devin CLI and Devin Desktop can now keep prompts and tool activity in MemIndex, bring project history into new sessions, and search earlier work. Install with `npx memindex install --ide devin`.

- eve agents can recall and record memory through MemIndex hosting, with separate memory for each caller and no automatic retry of failed recording requests.

- MemIndex can now remember your Gemini CLI prompts and tool calls, summarize sessions, and bring saved project context into new sessions. Use `npx memindex gemini install` to connect it, with status and uninstall commands that preserve your other Gemini settings.

- Added `npx memindex projects move --plan <plan.json> [--apply]` to preview or apply a session move plan, updating local memory, cloud sync, and search metadata while saving a reversible receipt.

### Changed

- Hook stdin readers now skip intermediate JSON parse attempts on chunks that cannot finish a JSON object or array, avoiding quadratic overhead on large tool results.

- Memory snapshots now keep three copies by default, compress older copies, and keep the newest ready for fast restore. Your chosen keep count stays the same. When there is too little free disk space, snapshots are skipped and doctor explains why.

- Memory tag stripping now scans closing delimiters lazily instead of allocating a per-character lookup table.

### Fixed

- Adopting worktrees now opens the selected search backend first, avoiding unnecessary Python startup when using built-in search.

- Worker startup avoids repeatedly checking memories whose project adoption is already verified.

- Avoid repeating memory verification after search first connects during worktree adoption.

- `AGENTS.md` context updates now use the shared atomic writer with exclusive random temp files instead of a predictable `.tmp` sibling path.

- `AGENTS.md` context updates now sanitize astral emoji code points with `toBmpSafe`, matching every other context-file writer.

- Upgrading the Antigravity CLI integration now removes the old empty memory placeholder from `~/.agents/rules/memindex-context.md`, stops with an error instead of waiting forever if a stale skill-link lock cannot be cleared, and restores any MemIndex skill link that went missing during an interrupted update.

  Antigravity CLI status now reports skills it cannot verify and continues showing the remaining skills and MCP registrations.

- Antigravity CLI hook installation on Windows now resolves 8.3 short paths through PowerShell and an environment variable instead of `cmd.exe`, so paths containing `%VAR%` sequences are not expanded.

- The Windows hook runner now caches the resolved Bun path under `~/.memindex/run/bun-path` so subsequent hooks avoid running `where.exe` on every invocation.

- The hook runner now strips a leading UTF-8 BOM when reading Claude Code's `settings.json`, matching the worker's plugin-disabled check on Windows.

- File-based search lookups now honor `isFolder=false` passed as a query string instead of treating the non-empty string as truthy.

- Oversized observation field condensation on the Claude observer now respects the configured observer output-token cap.

- Standalone Claude observer prompts now ignore synthetic CLI error notices so they are not treated as model output.

- The Cowork hook now strips a leading UTF-8 BOM before parsing `config.json` so Windows-edited configuration files load normally.

- The Cowork hook now strips a leading UTF-8 BOM before parsing `~/.memindex/settings.json` so Windows-edited settings files still load pairing credentials.

- The Cowork hook now resolves `~/.memindex/settings.json` using the same home-directory fallback as the spool instead of reading a relative `.memindex/settings.json` when `HOME` is unset.

- Code search and reading retain the full names of C++ conversion operators.

- C++ code search recognizes names qualified with namespaces and classes.

- Exact-title deduplication now distinguishes comparison operators (`<`, `>`, `==`, `!=`, `!==`) so opposite conditions are not merged.

- Devin installation, updates, status and removal now accept commented configuration files and preserve comments on your other settings.

- The Devin session check now uses the supported search tools for local and hosted memory.

- Devin now respects tool exclusions written with Devin’s native tool names.

- Devin capture and worker startup keep working after updates replace an older cached installation.

- Devin recognizes Bun on Windows regardless of executable-name capitalization, preventing duplicate hooks and allowing clean removal.

- Credential `.env` serialization now chooses a quote style not contained in the value so secrets containing double quotes round-trip cleanly.

- Importing `memindex/eve` works without installing its optional peers. Creating a provider loads them and explains which package to install if one is missing.

- The memory feed shows project-relative file paths on Windows.

- Folder context refreshes now request explicit chronological order (`orderBy=date_desc`) so they stay on SQLite without hitting Chroma.

- Folder exclusion and skeleton denylist settings now work when saved as JSON arrays in `settings.json` as well as JSON-encoded strings.

- Gemini CLI hook setup, status and removal now accept commented settings and preserve comments on your other settings.

- Gemini hooks now share a request deadline below the host timeout, leaving time to save hosted captures for retry when a server is slow.

- Gemini install and uninstall help now show usage without changing your settings.

- The Gemini verification guide now shows how to use one test memory folder and worker port for the worker, Gemini and verification commands.

- Gemini CLI now respects tool exclusions written with Gemini’s native tool names.

- The Gemini setup guide now explains when prompts need the local worker and how hosted capture retries during outages.

- Gemini CLI capture keeps working after updates replace an older cached installation.

- Haiku memory processing honors disabled thinking without changing gateway settings.

- Removing or replacing MemIndex hooks now preserves comments on neighboring user hooks and settings, including when a managed entry appears first.

- Compatibility retries against older hosting servers now share the original request timeout, leaving hooks time to save captures for retry.

- Long-running memory workers release idle transcript state while retaining unfinished tool calls.

- Imported memories remain eligible for search indexing when an initial write fails.

- The installer now writes the trimmed marketplace manifest and `package.json` atomically so an interrupted install never leaves half-written JSON files behind.

- The installer now recognizes `${HOME}/.local/bin`, `~/.local/bin`, and trailing-slash `PATH` entries so it does not append duplicate `PATH` exports to shell rc files.

- The installer now waits for the worker's full shutdown window (25.5 seconds on macOS/Linux, 35.5 seconds on Windows) instead of aborting after 10 seconds during an update.

- Hook installers on macOS and Linux now resolve the real Bun runtime behind a PATH-only version-manager shim (such as mise, asdf, or proto) instead of falling back to a bare `bun` command.

- Invalid worker ports now produce a clear setup error instead of silently disabling memory capture or connecting to a different port.

- Older memories retain their correct dates in context, prompts, and knowledge collections.

- Keep using valid Linux logins until they expire when the observer cannot refresh them itself.

- The Linux memory worker can outlive the terminal session that started it.

- Find Claude logins across macOS Keychain accounts, retry missing items in the login keychain, and keep expired-login warnings when no usable login is found.

- Maintenance commands stop on mistyped options before changing memory.

- Saving a note with a checkout path now uses its project name and honors project exclusions.

- Importing memory from a project subfolder or linked checkout finds the main project’s notes.

- Mode prompt templates no longer put bold field labels inside title, subtitle, and narrative placeholders so observers stop echoing `**title**:` into stored observations.

- Reading a code symbol preserves its declaration and stops before neighboring code.

- Let Claude Code refresh a login that is about to expire when the note writer uses the same login profile. Keep passing the current login when notes use a separate profile, so saving notes continues until it expires.

- Observer audit logs now truncate tool inputs by UTF-8 byte budget on a whole code-point boundary instead of UTF-16 code units.

- Memory processing reports cached input tokens separately from new input.

- Remembered any displaced OpenClaw `plugins.slots.memory` owner during installation and restored it on uninstall instead of leaving the memory slot empty.

- The OpenClaw installer now leaves an existing destination folder untouched if it cannot read that folder's contents.

- Classify OpenRouter HTTP 200 error envelopes using their numeric `error.code` (such as 429 or 5xx) while keeping billed output-parse failures non-retryable.

- The Pi extension no longer replays a failed turn summary when later lifecycle events fire.

- Honor project exclusions when checkout paths end with a trailing slash.

- Project exclusion patterns ending in a trailing slash now match the corresponding project directory.

- Single-character `?` project exclusion globs now match full Unicode code points (including astral emoji) instead of single UTF-16 code units.

- The safety copy made before project remapping includes all committed memories.

- Prompt recall leaves time for recent project-scoped keyword results when semantic search is slow.

- Memory processing retries compatible model endpoints that refuse a custom temperature.

- Handle unsupported temperature errors in quoted provider responses without disabling valid temperatures after a range error or stalling on large error messages.

- Normal observer replies mentioning a session limit or credits in prose no longer trigger a false quota cooldown.

- Memory recall shows when each note was originally created, including older records.

- Compile custom redaction patterns once and warn only once per invalid or unnamed pattern instead of repeating warnings on every captured field.

- Keep private turns out of memory when restored public prompts share the same turn number.

- Internal Observer and KnowledgeAgent Claude sessions now set a fixed title so the CLI skips an extra title-generation request per session.

- `/api/search/by-file` now honors `orderBy=date_asc` when sorting results and grouping day headings.

- Date-ordered search results now only group adjacent rows under the same file heading so revisited files stay in chronological order.

- Rebuilding search skips duplicate insert attempts and avoids reprocessing unchanged memory text.

- Filtering searches by `obs_type` now scopes results to observations instead of also returning unrelated session summaries and prompts.

- `/api/search/observations` now resolves merged project read keys on the SQLite fallback path so observations from merged source projects are included.

- Search results stay newest first when keyword matches fill a partial page.

- Session summary search now strips the observation-only `concepts` filter instead of failing with a SQL column error.

- Selected memories sort by their actual creation dates, including older records.

- Allow memory recall requests that supply their query in the URL without a request body.

- `ServerJobQueue.remove()` now reports whether BullMQ actually removed the job or kept it locked by an active worker.

- Rejected invalid `since` dates on `/v1/jobs` with a `400 INVALID_DATE` error instead of silently dropping the filter.

- Enforced `MEMINDEX_MONTHLY_REQUEST_CAP` even when `MEMINDEX_USAGE_METERING=1` is not separately enabled, by recording request usage rows whenever a monthly request cap is active.

- Strip NUL bytes from agent event payloads and metadata before tag stripping and Postgres `jsonb` storage, reject colliding keys and out-of-range epochs, and return HTTP 400 `InvalidData` for Postgres class-22 data exceptions instead of 500.

- Delay rate-limited server observation generation jobs by the provider's `Retry-After` wait (capped at 60 seconds) before redelivery instead of burning attempts inside the rate-limit window.

- Rate-limited observation generation jobs now persist their capped provider retry deadline in Postgres `next_attempt_at`, and HTTP 400 responses for SQLSTATE class-22 data exceptions no longer return raw exception text.

- Shell command exclusions also apply when memory is captured directly by the server.

- SessionStart timelines now list observations from the same turn oldest first instead of newest first.

- Session summaries appear oldest first when they share a timeline time.

- Attribute a turn's discovery tokens to its first stored observation and zero to subsequent observations in the same turn so token totals are not multiplied across rows.

- Memory reporting and sync skills now find the configured worker on Windows and in custom data directories.

- Smart file unfold now locates the actual opening `/*` of preceding block comments so bare globs like `src/*.c` stay inside the comment and code-bearing openers starting with `*` stay out.

- Keep C/C++ preprocessor directives, shebangs, and JavaScript private fields out of `smart_unfold` output while still unfolding real `#` comments and block comments.

- Fixed smart unfold block-comment scanning to track nested `/* ... */` delimiters in languages that support nested block comments (Rust, Swift, Kotlin, Scala).

- Fixed smart unfold block-comment scanning so `/*` inside an earlier string literal cannot overwrite the actual comment opener and pull unrelated code into the unfolded symbol.

- Snapshots now reserve space for temporary compression files before starting, so rotating older copies cannot consume the remaining free disk space.

- Hand-edited backup settings cannot trigger full memory copies more than once an hour.

- Code reading retains operator and special method names in Ruby, Swift, and Scala.

- Reading previously stored SQLite agent events no longer fails when a legacy row has an `occurred_at_epoch` above the JavaScript Date ceiling, while new writes still reject out-of-range timestamps.

- Restarting the worker preserves accepted summaries from imported chats with repeated prompt numbers, using the same privacy boundary as the original capture.

- Memories stay queued if cloud history changes while an upload is in flight.

- Telemetry opt-out changes now take effect immediately on the next check instead of waiting for a 30-second cache to expire.

- The timeline-report skill now resolves the active MemIndex database from `MEMINDEX_DATA_DIR` or `~/.memindex/settings.json` and opens it with `sqlite3 -readonly` instead of hardcoding `~/.memindex/memindex.db`.

- Backward JSONL transcript parsing now skips non-object JSON lines (`null`, primitives, and arrays) instead of crashing callers expecting an object entry.

- Release old transcript replies from memory when their files retire, and bound replies retained for later summaries.

- Retiring many transcript files no longer repeatedly scans every other file, keeping memory capture responsive during cleanup.

- Transcript summaries retain the final reply when one file retires while another file begins processing the same session.

- Bounded transcript tail reads now complete across short reads and avoid trailing null bytes if the file shrinks.

- Transcript resumption and start-time detection now strip a leading UTF-8 BOM before parsing the first JSONL record.

- Transcript directory watches now match Windows path separators and inspect changed paths directly instead of rescanning every session directory on each write.

- Smart file read now checks whether the tree-sitter binary actually exists on Windows instead of assuming any path is executable.

- Validate worker ports before stopping a working installation. Refresh existing OpenCode plugins without changing tool registration during legacy updates, and match complete shell PATH entries.

- Running `npx memindex update` on an install without saved IDE selections now also refreshes an already-installed OpenCode plugin copy.

- Download runtime checksums and archives from one release, preserve proxy settings, keep failed upgrades from replacing existing binaries, and restore shell access to installed runtimes. Keep Chroma discovery overrides separate from uv installation destinations.

- The memory viewer shows the correct dates for older records.

- The weekly-digests skill now stages fetched timelines to a temporary file so a failed or empty fetch does not overwrite a previously saved timeline.

- Windsurf context files now convert non-BMP characters safely and truncate on whole code point boundaries so emoji are never split into replacement characters.

- Windsurf hook installation now refuses malformed `hooks.json` files instead of silently dropping registered hooks.

- Uninstalling Windsurf hooks now preserves other top-level settings in `hooks.json` and leaves unreadable files untouched.

- Keep local hook events queued when the worker port is invalid, allow offline snapshot access, use the active data directory for skill authentication, and apply exclusions to normalized project paths. Refresh cached Bun discovery when its environment changes.

- Memories from merged worktrees stay searchable when switching data folders or search databases.

- Code search retains function names through parentheses and TypeScript expression wrappers.

### Security

- Memory sync refuses insecure remote addresses and redirects while keeping unsent memories queued locally.

- cross-spawn is updated to 7.1.2, closing three Windows advisories: two command-injection issues and one argument-injection issue.

- Record token usage for the hosted server's monthly token cap even when general usage metering is turned off.

- Keep private prompts and their replies out of saved tool activity and summaries, including when prompt delivery is retried.

- Live memory sync requires an encrypted connection to remote servers.

- Accept custom redaction patterns saved directly as a JSON array in settings.json in addition to a JSON string.

- The browser opener now accepts only valid web links.

- Bound SQLite API-key prefix lookups to at most 8 candidates per request, matching Postgres to limit per-request password hashing work.

- Automatic Bun and uv setup now verifies downloaded files against vendor checksums before opening or installing them.

## [1.8.2] — Antigravity commands and safer installs

### Added

- Preview which sessions belong in another project with `memindex projects plan-move`. The report shows evidence and note counts for sessions to move, keep, or review, using your own rules. It opens the local database read-only and moves nothing.

### Fixed

- Advisor history stops paging cleanly at its limit, and oversized page requests no longer slow down other memory reads.

- Keep recent memory from all your projects available when the local worker cannot return its project list.

- Antigravity no longer reads a stale "No context yet" note beside your memory, lists the MemIndex commands (such as /mem-search) under /, and keeps its memory hooks working after MemIndex updates.

- Creating or updating a server API key now rejects options without values instead of saving an unusable key or changing its access unexpectedly.

- Search by meaning now handles bracketed IPv6 addresses in proxy bypass settings, preventing indexing failures while the embedding model downloads.

- Switching to Codex and saving a memory clears an outdated notice that capture is paused for Claude's allowance.

- The container image now uses Debian trixie so current code parser binaries can install and run.

- Older notes with topics stored as plain text now appear in session context when those topics match your context settings.

- Duplicate-review listings now explain when a requested page size is invalid instead of returning an internal error.

- Memory generation jobs that fail permanently stay marked as failed instead of later appearing completed.

- The installer now selects Grok Bot only when its agent data is present, rather than selecting it for everyone who has Cursor installed.

- Successful Codex installation now keeps the hook trust instructions visible, so you can enable memory recording before starting work.

- The installer's "Worker ready" line now shows the address you configured, matching the viewer link printed below it, instead of always saying localhost.

- Knowledge requests now time out when an answer stalls, including during sign-in setup or a session retry. A timed-out corpus stays protected until pending work finishes, so a late write cannot undo a rebuild or deletion.

- OMP now honors your server connection settings when saving and retrieving memory, including project exclusions, skipped tools, and private text.

- The OpenClaw installer leaves unrelated folders and source checkouts untouched when its configured installation path points at them.

- Regenerated project context now lists the newest days first, matching the order of recent activity.

- New sessions and saved notes in linked Git worktrees use the repository's project, including worktrees kept outside the main checkout. Earlier worktree notes remain readable.

- Memory compression processes are now tracked and stopped during shutdown, without blocking other memory capture.

- Sessions started in a system temporary root or a folder directly inside it now save notes under "unknown-project" unless a project name, configured environment, Git repository or MemIndex marker identifies the project. Deeper folders keep their usual names. Read scope is unchanged.

- Tool-use listings now reject invalid or repeated dates instead of silently showing records from every date, and accept ISO dates alongside timestamps.

- Oversized or damaged records in plain `.jsonl` transcripts no longer grow memory without a limit. They are skipped with a warning so later records can still be saved. Compressed `.jsonl.zstd` transcripts are not covered yet.

### Security

- Installation and restart now check the bundled file-parsing tool's digest before using it. The search server's availability check does not yet verify it.

## [1.8.1] — Windows keeps saving memory when its port is reserved, and installs use the tested dependencies

### Fixed

- Plugin runtime dependencies now use the versions shipped with the release during installs, updates and repairs. If those dependencies cannot be installed, setup explains what failed and stops instead of reporting success.

- On Windows, MemIndex now finds and remembers another available port when Windows reserves its usual one, so memory keeps saving after a restart. Ports you set yourself are kept, and a session-start notice explains when a port problem prevents memory from saving.

## [1.8.0] — Snapshot and queue recovery, private text kept out of manual notes, and Codex as a backup note writer

### Added

- Use your existing Codex ChatGPT sign-in as the quota fallback while your main note writer is on hold. Select Codex in settings and check its readiness with doctor.

### Fixed

- Start server and worker processes with automatic package installation disabled so missing native dependencies fail promptly instead of loading incompatible replacements.

- Cache cleanup keeps versions used by any live recorded session, even when process start timestamps disagree. Removal logs, installation output and prune previews now identify why each version was removed and which expired session records were considered.

- Chroma verifies collection removal after an uncertain deletion response before rebuilding, avoiding repeated destructive deletes and preserving bounded recovery retries.

- Chroma recovers after a timed-out read without interrupting a write that is still committing, and cancels waiting calls during shutdown.

- Apply the search deadline while initializing Chroma collections so cold or reconnecting searches can reach the keyword fallback on time.

- Explain when the memory observer cannot read your Claude Code sign-in, name the credential store it checked, and offer setup-token guidance for a different signed-in profile.

- Knowledge questions find Chinese and Japanese terms within unspaced observations, including kana vowel marks and supplementary Han characters, while preferring exact words.

- Knowledge questions select relevant observations using Unicode words, preserving vowel marks and matching equivalent spellings without changing the saved notes.

- Distill preserves symbolic links such as `AGENTS.md` pointing to `CLAUDE.md`, updates their targets inside the repository, and tells you which target changed. It checks instruction and skill destinations before writing and refuses links outside the repository or broken links without changing any files.

- Use word search while the embedding model is still loading so memory searches do not wait indefinitely.

- Stop embedding work between reads and retries when the server shuts down, without writing a partial batch.

- Link an event to its session when a repeated delivery supplies a previously missing session, while preserving the first established link.

- Stop polling generation status when the waiting HTTP client disconnects, while keeping its captured events and queued work.

- Keep the configured note writer model when a gateway is set through the process environment.

- Discard late note-generation replies and failures after another attempt takes over the job, so a stalled worker cannot overwrite its replacement.

- Count usage once for each completed note generation, including session summaries, without charging redeliveries again.

- Keep generated notes linked to the correct session when a repeated event delivery supplies a previously missing session.

- Count note generation tokens when a compatible provider reports input and output usage without a combined total.

- Installation and runtime checks now give a local model observer the same one-second response window, so a slow valid observer is detected consistently.

- Installation and updates remove old shell aliases that shadow the launcher; doctor identifies aliases that need attention, and worker status warns when it runs from another installation. Multiline shell definitions are left intact for manual removal.

- Summaries requested by legacy clients now include the session's final answer, including sessions with no earlier tool calls. Repeated requests reuse the captured answer and summary job, and private text stays excluded.

- Plugin installations include the packages needed by local sign-in routes, and those routes prepare missing authentication tables before first use. Concurrent first requests share initialization, and a failed attempt can be retried without losing existing users.

- Windows process cleanup recognizes already-exited processes across display languages and still reports processes that remain alive.

- Keep manually saved memories in their supplied platform when no session is linked. Platform filtering now treats them consistently in keyword search, search by meaning, branch counts, and viewer feeds.

- Marketplace installs no longer risk receiving stale code when a documentation update lands during a build.

- Preserve native event receipt identifiers and metadata when validating captured events, so replays return the original event instead of creating duplicates.

- Repeated note-writing turns reuse SQLite statements, reducing native memory growth in long sessions.

- Show the worker's rendered results in OpenClaw search, recent context, and timeline commands.

- OpenCode refreshes session memory when you change whether it includes memories from other agents.

- Serialize operator retries and cancellations with generation so simultaneous requests cannot replay completed work or cancel a job that already finished.

- Pending vector cleanup now survives restarts for every project name.

- Discard broken Postgres connections after a failed rollback while preserving the original write error.

- Keyword search on hosted PostgreSQL now finds Chinese, Japanese, Korean and other unsegmented-script terms inside stored text, while preserving project and team access scopes.

- Deleting a project's memory also removes notes committed by generation that was already in progress.

- Keep server health checks responsive during Redis outages and share outstanding queue reads across repeated checks.

- Server events accepted during a queue outage now recover automatically when the queue returns. Retrying a queued job also restores its missing message, so accepted events no longer stay waiting indefinitely after a failed publish.

- Queued memories recover in bounded batches across server instances, keeping database connections available while the queue responds and ensuring later missing messages are reached.

- Retry note writing without the reasoning setting when a gateway says the field cannot be represented.

- Worker startup now resolves relative `MEMINDEX_WORKER_SCRIPT_PATH` overrides before launching the detached worker from another directory.

- Label token and dollar savings as estimates and explain the assumption that reading each note replaces repeating its recorded work. Clarify that the report does not measure reuse, avoided work or net spending reductions.

- Keep Claude note generation compatible with models that reject temperature settings, disable thinking by default, and give enabled thinking its own token allowance.

- Apply context mode type and concept filters before selecting or limiting server memories, including search by meaning. Empty filters exclude observations while preserving the requested session summaries.

- Preserve each memory's originating session platform through server search and context responses, so prior replies are selected from the correct agent.

- Keep Unicode characters intact when shortening generation evidence and server error details.

- Retry an empty answer cut off by reasoning once with reasoning disabled, retaining the tokens and cost reported for both requests.

- Keep reasoning corrections within the note generation job's paid request allowance.

- Finish closing server resources when any shutdown phase fails, while preserving the original error.

- Memories captured without a session retain their agent's platform in the server viewer, its filters and the project picker.

- Manual memories without a session keep their selected platform in the server viewer and its project picker. A linked session's platform remains authoritative.

- The server viewer now lists projects correctly when an agent's platform name matches a built-in object property.

- The server's memory viewer now loads its observations, summaries, sessions and processing status using the same team and project permissions as memory search. Shared server logs remain unavailable to customer keys.

- The server viewer displays recovered summary text when a generated summary has no structured fields, instead of showing an empty card.

- Retain strings, arrays, numbers, and other supported event payloads when generating session summaries.

- Preserve generation progress when session creation is repeated without an explicit generation state.

- Accepted session summaries now survive a worker restart without being stored twice. Interrupted paid requests are preserved for review instead of being sent again automatically.

  Summaries saved for recovery now remove private-tag text and recognized secrets before they reach disk, using your configured secret-redaction settings. Recovery files and their folder have owner-only permissions.

- Apply privacy filtering once at each capture, transport and server write boundary, and preserve existing redacted text when editing other memory fields.

- Release a provider quota cooldown when a recovery probe returns a valid skipped summary, including before the memory session is known.

- Restoring a snapshot now recovers notes uploaded afterward, including those from the same device, before accepting new notes. Cloud sync keeps existing note ownership and prevents new notes from reusing published identities. If cloud access fails, startup pauses new writes and reports the problem; start MemIndex again after restoring access to resume recovery.

- Keep pending project-wide moves applied to session metadata when restoring a cloud-synced snapshot.

- Preserve session deletion barriers when merging restored snapshot data, including related tool history and pending uploads.

- Keep SQLite server API-key verification and first-use upgrades off the request loop. A bounded crypto queue returns a retryable response when full, and keys revoked, expired or changed during verification cannot authorize requests.

- Render useful context from a note's text, title, subtitle, facts, or concepts when its narrative is empty.

- Finish stale job recovery and held-note release before closing the database during server shutdown.

- Timeline file labels use forward slashes consistently on Windows and other platforms.

- Bulk vector rebuilds yield between rows so live indexing and foreground work stay responsive. External Chroma processes start at a lower CPU priority on Linux and macOS when available.

- Slow vector searches fall back to keyword results within a shared search budget, while healthy background reads continue warming the index.

- The memory feed keeps loading older history when the browser batches multiple scroll intersection events after a refresh.

- Update, start, and restart now wait while your memory is being prepared, with a brief progress message. A slow safety copy or one-time upgrade no longer makes an update incorrectly report that the worker is not running.

- MemIndex can write notes with Claude Code installed through WinGet on Windows, including when its shortcut is missing or an older copy is first on your PATH.

- Give each Windows user a stable server port by default while preserving explicitly configured ports.

- Report queue worker startup failures without leaving an unhandled promise rejection that can terminate the server.

- The worker now finishes route registration with JSON error and not-found handlers, including after a failed startup, while keeping search, corpus and sync routes reachable. Late route registration now fails visibly instead of silently returning a not-found response.

### Security

- Apply configured secret redaction to captured session and event metadata before storing it.

- Capture keys with write permission receive identifiers and status without saved prompts, event content, or metadata. Keys with read permission keep full responses.

- Keep Codex sign-in and token refresh writable while MemIndex uses your ChatGPT subscription, including Windows installations without symlink permissions.

- Folder context updates normalize absolute paths before checking project boundaries and preserve context files being edited through another path spelling.

- Keep Gemini API keys out of request URLs so they do not appear in access logs.

- Remove private and injected memory text from generated note metadata as well as its displayed content.

- Stop retrying note generation when its queued scope is invalid or its API key has been revoked.

- Legacy memory capture and summary requests now honor the server's configured rate limits, request and token quotas, and usage metering before starting generation work.

- Manually saved server memories now remove private sections and filter recognized secrets from content and nested metadata before storage, using the same rules as captured events. Memories with no content left after filtering are rejected.

- Refuse unusable Host headers in MCP connect commands before creating a key or redeeming an invite. Docker names, fully qualified names, valid IP addresses and ports remain supported; MEMINDEX_PUBLIC_URL still supplies the public address when configured.

- Store newly issued Postgres API keys as salted scrypt hashes and verify them off the request loop with bounded work. Existing SHA-256 keys keep signing in without rehashing or changing their stored digest, preserving their use after a rollback. Newly issued scrypt keys require the new server and will not work on the previous SHA-256-only version.

- Postgres TLS policy from the explicit setting, URL sslmode, or PGSSLMODE remains effective when the driver reparses URL certificate options. Certificate paths and other connection settings are preserved; plain URLs with no TLS settings keep TLS off.

- Postgres connections honor all supported TLS modes, including certificate verification, with explicit settings taking precedence over the database URL and environment defaults.

- Create memory data and hook spool directories with owner-only permissions, and tighten directories left readable by earlier installations.

- Hosted health checks expose readiness and queue counts without publishing authentication details, backend addresses or executable paths. Detailed diagnostics remain available to local administrators.

- Limit unauthenticated server info to identity, readiness, boundary status and queue counts. Omit authentication configuration, schema version, connection details and raw queue errors.

- Require read and write access when an owner or admin creates a read-only recall key. A write-only capture key cannot delegate access to existing notes.

- Reject job listing offsets beyond 10,000 instead of allowing an expensive database scan or returning the same capped page repeatedly.

- Server viewer pages stop at the newest 10,000 items and explain when that limit is reached. Invalid page offsets are rejected before querying stored notes.

- Private-tag text and recognized secrets are removed before tool captures reach either local capture queue, including temporary files and saved replay progress. Secret redaction follows your configured settings. Queue files and folders have owner-only permissions.

  On first use after updating, existing pending and archived JSON captures are cleaned while keeping their replay order and identity. This includes expired captures and captures held for previously used hosted destinations. Unreadable captures and unfinished temporary writes are removed.

- Remove private-tagged content and redact recognized secrets before SQLite server notes reach storage or search indexes. Private-only writes cannot create an empty note or clear its last searchable field. Secret redaction follows the existing setting (on by default); private tags are always removed.

## [1.7.4] — Hundreds of reliability fixes, and private text and secrets kept out of more places

### Fixed

- More than 300 reliability fixes across capture, the worker, search, cloud sync, the viewer and every agent integration. Among them: deleting a memory also removes it from search by meaning, even when the vector store was down at the time; the database connection closes cleanly when startup fails; a damaged spool entry no longer blocks the ones after it; long memory feeds in the viewer stay fast by drawing only the cards on screen; and Postgres connections honour every `sslmode`.

- Restored OpenCode tool identities, Qoder capture, Windows setup hooks, merged-project file recall, legacy imported-note updates, and durable sync recovery checkpoints. Fixed Codex timeout cleanup, fork context typing, transcript replacement detection, and macOS temporary-directory handling.

### Security

- The installer only downloads over HTTPS, no longer looks in the current folder when finding programs to run, and creates temporary files under random names that cannot be swapped in beforehand.

- Text inside `<private>` tags is now removed from notes saved through the local memory API, from the previous reply shown at session start, and from Pi output before it is shortened, so no half-tag is left behind. Secret filtering now also catches URL passwords (including ones that start with `$` or `{`; a variable such as `${DB_PASS}` is left readable), Perplexity, NVIDIA NIM, Runcrate, Slack app-level and refresh, and GitHub user-to-server tokens, AWS session tokens and lowercase secret keys, PGP and encrypted private keys, bearer tokens in header objects, and values under plain `token`, `secret` and `api_key` keys. Cloud sync applies your redaction to session titles and to changes it sets aside.

## [1.7.3] — Search by meaning loads after an update, and Codex trust works on Windows

### Fixed

- Codex hook trust checks and setup commands now work on Windows when Codex was installed through WinGet.

- Fixed search by meaning staying off after an install or update because the worker started from a folder without its libraries. Worker launchers now prefer an installed folder with the libraries present. Notes waiting for search by meaning are picked up on the next indexing pass, and `npx memindex doctor` checks the running worker and explains when a restart is needed.

## [1.7.2] — Codex memory survives updates, and usage reporting with an off switch

### Changed

- Anonymous usage reporting is now on by default, with one notice during installation and no extra question. It reports feature use, counts, timings, token use, costs and scrubbed error diagnostics to MemIndex's PostHog project, never your notes, prompts or code. Turn it off with `npx memindex telemetry disable`, `DO_NOT_TRACK=1` or `MEMINDEX_TELEMETRY=off`; a saved disable choice stays off on later installs. Reporting stays off in CI and tests unless explicitly enabled.

### Fixed

- Codex setup and updates now offer to trust MemIndex's hooks, so memory recording can continue after a release changes them. Run `npx memindex codex trust-hooks` to trust them later, or add `--yes` to accept without a prompt. `npx memindex doctor` now checks Codex hook trust and shows how to fix it when needed.

- The Jira import, its command and its errors now show how to connect Jira, and the cloud-sync command turns sync on with `npx memindex sync connect` instead of asking for settings typed by hand.

### Security

- hono, which the MCP SDK brings in, is updated to 4.13.18 for five published security fixes.

## [1.7.1] — Deleted sessions stay deleted

### Fixed

- Deleted sessions stay deleted when old activity is replayed, imported, or synced. A deliberate restore can allow them to be imported again.

- Code outlines keep complete parameters and return types, including object defaults and destructuring, and leave function bodies out of signatures.

## [1.7.0] — Faster hooks, worktree notes that come home, and knowledge agents on any provider

### Added

- Choose which bundled skills to install with `MEMINDEX_SKILLS_DISABLED`, a comma-separated list of skill names. Install, repair and update keep the choice; remove a name and run repair to restore that skill.

### Changed

- Hooks start faster and use less memory, with the same activity capture and automatic upgrades for installed agents.
- The note writer now keeps up to 100,000 conversation characters by default, reducing its token use. Existing settings still on the old 400,000-character default move to the new limit once; customised limits stay unchanged. Set `MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS` to choose another limit.
- The worker now permanently removes old plugin versions from its cache to recover disk space. The newest two usable versions, registered installs and copies still used by a running session or worker are kept.

### Fixed

- Doctor now reads dependency details from the running worker and keeps its worker rows consistent, including on a custom port. An unavailable dependency report no longer calls a responding worker stopped.
- Keep session context within delivery limits, respect search dates even when semantic search is unavailable, and remove remotely deleted memories from search. Recover cleanly from temporary startup or connection failures, and keep memories about distinct code identifiers separate. Cancelling an API-key prompt now stops installation without changing providers. Improve Cursor transcript discovery and source outlines for annotations, exports, accessors, docstrings, and headings.
- Knowledge agents answer through your selected provider, so they work without a Claude login. Failed or empty provider replies return an error instead of an answer.
- Sessions in a main repository folder now recall notes from its worktrees in startup context and folder-scoped search, with the same ranking as the repository's own notes. Worktree sessions still read their own notes plus the parent's, and saved project keys stay unchanged.

## [1.6.0] — A viewer that looks like MemIndex, and secrets kept out by default

### Changed

- Secret redaction is now on by default, including for existing installs through a one-time settings change. To turn it off, set `MEMINDEX_REDACT_ENABLED` to `false` in `settings.json`; that choice is kept. The environment variable `MEMINDEX_REDACT_ENABLED=false` also turns it off.
- The memory viewer has the MemIndex look: the owl, our type and blue palette across Timeline, Sessions, Savings and settings, in light and dark. Fonts are bundled so it works offline, and it fits phone screens.
- The data folder and the worker's listening address can now be changed only in `settings.json` or the environment, not from the settings page.

### Fixed

- Imported Jira tickets and code-review decisions show clean titles, a useful one-line summary and their real source. Running an import again refreshes older notes without changing their links.
- Memory writes work with the older SQLite on macOS 12.
- Unattended updates keep your choice of local or hosted memory.
- Cache cleanup never removes the version an open session or the running installer is using.
- An interrupted install or update can no longer leave an agent's config or hook files half written.

### Security

- Secret redaction now catches keys printed at the start of a line, Cookie headers, and Atlassian, Heroku, Grafana, Postman, Pulumi and Doppler tokens.
- Excluded projects stay out of memories saved by hand, and command exclusions also cover Antigravity.

## [1.5.0] — Safer stops and upgrades, steadier memory capture

### Added

- Language and writing modes can be combined, and session context can include notes from other projects.

### Changed

- Log files older than 30 days are now deleted. Set `MEMINDEX_LOG_RETENTION_DAYS` to `0` to keep every log, or to another number of days.
- Notes and session context use a git branch only while it is active. Detached checkouts and branches with no activity for 14 days use project context instead. Set `MEMINDEX_BRANCH_ACTIVE_DAYS` to change the window. Existing notes keep their branch tags.
- The OpenClaw installer no longer accepts `--api-key`. Pass `--api-key-file`, or set `MEMINDEX_GEMINI_API_KEY` or `MEMINDEX_OPENROUTER_API_KEY`.
- The data and log folders, and the current log file, can now be read only by your own user account.
- `smart_outline` and `smart_unfold` refuse source files over 512 KiB, as search already did. Read a larger file directly.
- Context updates follow links that stay inside the workspace and refuse links that lead outside it. New context files follow your umask; existing files keep their permissions.
- Searches with a bad date or paging value now return an error that says what is wrong.

### Fixed

- Notes resume after you sign in again, even when the login change cannot be detected right away. A paused note writer retries after its sign-in cooldown without needing a restart.
- Codex gets its memory back after compaction, and `adopt` and `cleanup` show help without running.
- Memory capture recovers more reliably from busy queues, interrupted connections and rate limits, and keeps work that can be retried.
- The memory viewer refreshes its busy status after a lost connection, long searches stay responsive, and Macs find existing logins more reliably.

### Security

- Credentials stay out of process arguments and routine tool logs. Skills and shutdown commands check the worker before sending its secret. Retrieved memory stays inside its data block in search results, and memory sync streams exports without leaving temporary copies.
- Stopping or upgrading MemIndex no longer sends the worker secret to a program that has taken over the worker's port. A worker that cannot prove it is yours is stopped directly instead, so upgrades from older versions still stop the old worker cleanly.
- A library the memory search server depends on was updated to close two moderate issues: a dropped connection could crash it, and a path with backslashes could get past its path checks.

## [1.4.6] — Memory skills only, and the branch panel you can see

### Changed

- The plugin now ships only memory skills. Removed 13 workflow skills because they were not memory features: babysit, do, make-plan, design-is, oh-my-issues, pathfinder, standup, what-the, wowerpoint, learn-codebase, smart-explore, agent-cost-report and screenpipe. Six new skills give each memory feature a slash command: import-jira, import-reviews, import-chats, distill, savings and pin.

### Fixed

- Session start shows a compact branch panel with pinned notes and up to five recent branch notes (the project's newest when the branch has none yet), kept under 2,000 bytes so it stays visible in the terminal. The agent still receives its full context.

## [1.4.5] — Distill finds the rule behind your fixes

### Fixed

- Distill groups hosted notes by meaning and words rules from the oldest decision, or a decision stated in the notes' text, using a fix's title only when there is neither. If the server's search fails, the run falls back to shared words and says so in its summary. Rules already applied are not proposed again.

## [1.4.4] — Distill reads hosted notes

### Fixed

- `npx memindex distill` now reads the notes on a MemIndex server. Before, it looked at none of them, because hosted notes keep their type and title in a different place than local ones.

## [1.4.3] — Every command checks the worker

### Security

- Every command and integration that talks to your local worker now checks it is the real worker before it sends the install secret or your notes. That covers search, savings, pin and unpin, sync status, doctor, distill, the Jira import, the corpus tools and the OpenCode, DSH, Pi and Windsurf integrations. If another program is answering on the worker port, they send it nothing and say the worker could not be verified.

## [1.4.2] — The worker proves who it is

### Security

- Text that a tool, a web page or a teammate wrote is now kept apart from the instructions MemIndex gives to models. The note writer is told that the user's request and tool output are data, and that text cannot close the block it sits in. A prompt that is all private is no longer stored or handed to the note writer; one stored by an older version is stripped again whenever it is read. In Claude Cowork, quoted passwords inside tool fields are now removed before upload, memory added to an agent's task is cleaned of secrets and cannot break out of its wrapper, and the agent call is no longer approved for you, so your own permission rules for agents apply (you may be asked once). The bug-report tool now formats logs with no tools at all and marks them as data.

- A page on another local port can no longer call the worker from a browser: only the viewer page the worker serves itself and the origins in MEMINDEX_ALLOWED_ORIGINS may. The worker now refuses a work-state folder that is a network share, a device path, relative or missing, and ignores such a folder when it builds context, so a request can no longer make it reach out to another computer. A text full of unclosed private or system tags, or of private-key headers with no end, no longer stalls the worker or the hosted server. CLAUDE.md is now written through a fresh temporary file and never through a link that leads outside the project (a CLAUDE.md that links to AGENTS.md in the same project still works), and observation titles in it stay on one table row. If you open a viewer from another local port, add its origin to MEMINDEX_ALLOWED_ORIGINS. The Windows Bun installer now downloads its script over HTTPS.

- Hooks, the MCP server and the viewer link now check that the program on the worker port is your own worker before they send it your install secret or any notes. The worker proves it holds the secret by answering a random challenge, so another account on the same computer can no longer collect them by taking the port while the worker is down. Notes wait in the hook spool until the real worker answers. A worker started by an older version cannot answer the challenge, so it is replaced the first time a hook from this version runs. If you set MEMINDEX_WORKER_AUTOSTART=false, run `npx memindex restart` once after updating.

## [1.4.1] — Safer with cloned repositories and mixed versions

### Changed

- The docs and the install and sync commands now say the hosting key is made in your MemIndex account, shown once, and never sent by email.

### Fixed

- A session started before an update no longer swaps the newer MemIndex worker back for its older one, which used to cut off notes that were being written. The worker is replaced only by a strictly newer plugin; an older or unreadable version leaves the running worker in place and says so once in the log. A session from before 1.4.0 that cannot read memory from a newer worker now sees a line telling it to update, and the worker logs that once.

### Security

- Running memindex inside a cloned repository can no longer run that repository's code. The commands, the hooks, the MCP server and the integration installers now take the worker and MCP scripts from your installed copy and never search the current folder, whatever version it claims. A standalone integration install such as `npx memindex kimi install` on a machine with no installed copy now stops and asks you to run `npx memindex install` first. Developers who want their checkout used can set MEMINDEX_DEV_HOOK_SOURCE=1 or MEMINDEX_WORKER_SCRIPT_PATH (see CONTRIBUTING.md).

## [1.4.0] — Locked reads, installs that finish on their own, and past chats in memory

### Added

- **See what your memory saves you.** A new Savings tab in the viewer and `npx memindex savings` show the tokens saved and an estimated dollar value per day, per project and in total (last 30 days; `--days`, `--project`, `--here` and `--json` change what is shown). Both read the same worker answer, `GET /api/savings`, so they always print the same numbers. The saving for a note is the work tokens it recorded minus the tokens it costs to read back, the same figure the session-start panel shows as a percentage. Dollars use the input price of the model that did the work, and say "estimate"; notes without a recorded or priced model use the Claude Sonnet price and the page says so. Notes that recorded no work tokens are counted separately and left out.
- **A status line that tells you when memory is not being saved.** `npx memindex install` now offers a Claude Code status line (it never replaces one you already have; `--status-line` turns it on without asking, `--no-status-line` skips it). It reads "memory: saved 5 min ago" in green, and turns red as "MEMORY NOT SAVING" with the reason when the worker is not ready or saves failed in the last 15 minutes. It only reads, and answers in about 40 ms.
- **The session-start panel opens with a warning when memory is not being saved**, naming the reason and the command that fixes it.
- `npx memindex distill` reads the decisions and fixes your memory keeps repeating and suggests rules for CLAUDE.md (and AGENTS.md where you have one) and skill files for procedures you keep following. Each suggestion names the notes it came from. It writes nothing until you approve each item with `--apply`, and only inside one marked section.
- Secret redaction now also removes Google OAuth client secrets and access tokens, and Databricks, HashiCorp Vault, Supabase, Sentry, Linear, Notion, NVIDIA and Perplexity keys, plus GitLab, Hugging Face, npm, Groq, xAI, Slack and Discord webhooks, Stripe webhook secrets, PyPI, SendGrid, DigitalOcean, Shopify, Docker Hub, temporary AWS keys and session tokens, Basic-auth headers, `--auth-token` style command flags, passwords inside URLs, and bare `token` / `secret` / `api_key` values in JSON and env lines, from tool output before a note is written or sent to the model provider.
- A "Built with MemIndex" issue form, so people can suggest their project for the Built with MemIndex page on memindex.ai.
- **Import past code-review decisions into memory.** `npx memindex import reviews --repo owner/name` turns each GitHub review thread that was resolved, or answered by a person, into a decision note: what the reviewer raised, how it was settled, the file, the line and a link to the pull request. When an agent opens that file, the ruling appears in the file's context, even if the file has changed since. Run it again and only new or changed threads are written. `--limit`, `--since YYYY-MM-DD`, `--project` and `--dry-run` are supported, and it works with the local worker and with MemIndex hosting. The GitHub token comes from `GITHUB_TOKEN` or from `gh auth token`; it is never printed, logged or stored in a note. Review text is stored quoted and labelled as untrusted.
- The worker's save route takes an optional note `type` and a list of `files`, so a note can be a decision and can belong to files.
- `npx memindex doctor` now checks the note writer. It says plainly when the configured note-writing provider cannot work (no Claude login or key, an expired login, a Claude or Codex command that will not launch, a provider with no key or model and whether Claude can stand in) or has kept failing, and it lists the worker's dependencies (Bun, uv, tree-sitter, a writable data folder, and anything the running worker reports missing). A broken note writer is now a failed required check instead of "all is well".
- Import past chats from other coding agents into memory. `npx memindex import chats --from codex` (Codex CLI) and `--from gemini` (Gemini CLI) read the chats those tools saved on this machine and send them through the same path as live work, so the note writer turns them into notes. `--from claude-code` does the same as `transcript import`. `--dir` points at another folder, `--since` and `--until` limit the time window, and `--dry-run` shows how many chats, prompts, tool uses and summaries would be sent, with an estimate of what writing the notes costs, before anything is spent. Running it again skips chats already imported, and a chat the tool's own hooks already captured is not sent twice. A chat that does not record its working folder is counted and skipped.
- Control when and how notes are written: `MEMINDEX_OBSERVER_ENABLED=false` stops all new note-writing model calls while memory, search and the session-start panel keep working; the status line and the session-start line say "notes paused" instead of reporting a failure. `MEMINDEX_PROVIDER_BY_SOURCE` picks the note writer per agent (for example `{"codex":"codex","claude":"claude"}`). `MEMINDEX_DISABLE_SUMMARY=true` skips the end-of-session summary for headless runs. A long-lived Claude token (`CLAUDE_CODE_OAUTH_TOKEN` in `~/.memindex/.env`) keeps capture going when the stored Claude login expires, and sessions paused because Claude was signed out try again within a minute of a different token appearing.

### Changed

- The README now opens with what MemIndex does and the one-line install, lists what you get and which agents work, and has a Modes section with all 29 language modes, `code--chill` and `personal`.
- **A database newer than the installed plugin now says so.** The worker logs one line and `/api/readiness` returns it (status `failed`, with a `reason`) instead of a bare "initializing". The line names the fix: `npx memindex@latest update`. `/api/readiness` also reports `lastSavedAt` once the worker is ready.
- Pull requests no longer carry the built files under `plugin/`. After each merge to `main` a workflow rebuilds them from the merged source and commits them, and CI refuses a pull request that changes them. Unreleased changelog entries are now one file each under `changes/`, assembled into `CHANGELOG.md` at release.
- Reading your memory from the worker now needs the install secret, like writing does. Before, any program on your computer could read every note over the worker's HTTP API. Now every read route (`/api/*`, `/v1/*` and the live `/stream`) answers 401 unless the request carries the `X-Memindex-Secret` header; only `/api/health` and `/api/readiness` stay open. Hooks, the MCP server, the CLI, the viewer, Observation TV on this machine and the Hermes, OMP, OpenClaw and OpenCode integrations send it for you. The viewer must be opened from the link MemIndex prints when a session starts; a bare `localhost` page now explains that it was not let in. A script of your own sends the secret from the `worker-secret` file in your data folder, without putting it on a command line: `printf 'X-Memindex-Secret: %s\n' "$(cat ~/.memindex/worker-secret)" | curl -H @- http://127.0.0.1:38701/api/stats` (use your own port). **Upgrading:** an agent or tool that was already running keeps the old behavior until it is restarted; if you see "needs the install secret", restart it or run `npx memindex update`, and `npx memindex doctor` now warns when the worker and the command are different versions. `/api/health` still answers anyone with the version, process id and data folder, but the worker file path, model setup and dependency state now need the secret. A remote Observation TV with `MEMINDEX_TV_TOKEN` is unchanged.

### Fixed

- Antigravity CLI: MemIndex no longer registers the pre-tool hook, which auto-approved every Antigravity tool call and queued each call twice. Installing or updating removes it from existing installs and leaves other hooks alone.
- Antigravity CLI: each tool call is recorded once, MCP calls are recorded under their real tool names, and your prompt is recorded once per turn instead of once per model call.
- The note writer now picks up a proxy (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, in any letter case) and `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` that you set only in the `env` block of Claude Code's `settings.json`. Before, a proxy kept only there was ignored, every capture failed to connect and no notes were stored. Nothing else from that file is passed through.
- Several notes written by hand about one file now all show in that file's context. Before, only one of them did.
- An agent or script can now install MemIndex with no prompts: `npx memindex install --yes` takes every default, names the choices it made, starts the worker and waits until it is ready, and exits non-zero with the command to run if it cannot. npx memindex doctor now exits 0 or 1 cleanly on Windows instead of crashing after its checks pass. npx memindex start, stop, restart and status print one plain sentence (add --json for the machine output). The installer no longer prints the viewer link with your sign-in secret; run npx memindex viewer to open it, or npx memindex viewer --print to show the full link.
- Copilot CLI: the MemIndex memory tools are now registered in `~/.copilot/mcp-config.json` (or the folder `COPILOT_HOME` names), where Copilot CLI reads them, merged with the servers already there. Uninstall removes only our entry, and the old entry in `~/.github/copilot/mcp.json` is cleaned up.
- Notes on OpenRouter and OpenAI-compatible gateways survive reasoning models and gateway quirks. Reasoning is off by default so it cannot eat the output budget and leave a session with no notes. A reply cut off at the output limit is requested once more. A gateway that rejects the reasoning setting is asked again without it. A model that refuses is reported as a refusal in the status panel, not as an outage.
- Windows: the background worker now starts directly, without PowerShell, so antivirus programs that block PowerShell's encoded commands no longer stop MemIndex from starting. Each Windows user also gets their own default port (the same one every time for that user) instead of one port shared by every account, and Goose is set up in its Windows folder, %APPDATA%\Block\goose\config.

## [1.3.0] — Memory that knows your branch, pins, and Jira import

### Added

- **Import Jira tickets into memory.** `npx memindex import jira --project KEY` turns each ticket into one note in the area `jira-<key>`: key, summary, status, resolution, type, priority, assignee, labels, the description as plain text and the newest five comments. Run it again and it skips tickets that have not changed and replaces the ones that have, by key. `--limit`, `--since YYYY-MM-DD`, `--jql "..."` and `--dry-run` (counts, a sample note, and how many notes a real run would write) are supported. It works with the local worker and with MemIndex hosting. Your Jira token comes from `JIRA_API_TOKEN` (with `JIRA_EMAIL` and `JIRA_BASE_URL`) or from the new settings `MEMINDEX_JIRA_BASE_URL`, `MEMINDEX_JIRA_EMAIL` and `MEMINDEX_JIRA_API_TOKEN`; it is never printed, logged or stored in a note. `GET /api/settings` shows only `[set]` for the token.
- Jira imports rewrite a changed ticket's note in place (the worker's save route takes a new `upsert` flag), so its id and pins stay and nothing is deleted before its replacement is stored. Imported text is labelled as untrusted and quoted. A run with no `--limit` that would write more than 200 notes asks first (or needs `--yes`), and Jira rate limits are waited out.
- **Memory knows your git branch.** Every new note records the branch it was written on, and the first time the worker starts after the update, earlier notes get a branch from your `git reflog` where one can be found. Notes from the branch you are on rank first in the session-start panel and in search; notes from other branches rank lower and are never hidden.
- **Pins.** Pin a note so every session start shows it first, with an optional one-line reason: `npx memindex pin <id> --why "..."`, `npx memindex unpin <id>` (this branch's pin; `--project-wide` or `--all` for the others), or the `pin_memory` and `unpin_memory` tools. A pin belongs to the branch you made it on, or to the whole project with `--project-wide`. When that branch has been merged into your default branch, its pins become project-wide at the next session start.
- **A new session-start panel.** The header now reads `[memindex] recent context · <branch> · <project> · <time>`, followed by how many notes are tagged on the branch and in the project, and a `📌 Pinned on this branch` block with each pin's reason. Notes from another branch carry a `⎇ <branch>` mark.
- **MemIndex hosting ranks the same way.** Hooks send the branch with each event; the server keeps it with the note, ranks search and session-start context by it, and returns the branch counts. Pins are not on hosting yet.
- New setting `MEMINDEX_BRANCH_MEMORY_ENABLED` (default `true`).
- New setting `MEMINDEX_SEND_BRANCH_TO_HOSTING` (default `true`). Set it to `false` to keep branch names on this machine: ranking by branch still works locally, and MemIndex hosting receives no branch.
- `npx memindex unpromote [--branch <name>]` puts pins that moved to the whole project back on the branch they came from, and they stay there.
- A pin on a branch that was deleted, or squash-merged and then deleted, stays in the panel marked `[branch gone: <name>]` instead of disappearing.

### Changed

- The session-start header changed from `# [<project>] recent context, <time>` to the panel header above. Set `MEMINDEX_BRANCH_MEMORY_ENABLED` to `false` to keep the old header.
- A branch counts as merged only on proof: its last commit is in the default branch and either a merge commit brought it in or it had commits of its own. Pins are promoted only when the folder belongs to the same repository the pin was made in, and the move is recorded so it can be undone, for each branch on its own.
- Removing a pin now names what goes. `DELETE /api/pins/:id` with a blank branch, or with nothing, is a 400; `?branch=`, `?projectWide=true` or `?all=true` choose. `unpin_memory` and `npx memindex unpin` default to the current branch.
- The first-start branch backfill is tracked per checkout and only counts as done when the reflog was read. A folder that is missing or unmounted, or a git error, is retried at the next start.
- Branch names and pin reasons in the panel are shown as plain quoted text: control characters and new lines are removed and long values are cut.
- Session start spends at most about 1.5 seconds on git, caches the answer until the default branch moves, and keeps the rendered-panel cache. Without git installed, branch features are off and everything else works.
- The database moves to schema version 68, stamped only after the whole migration succeeds, and MemIndex takes a snapshot first. A failed migration leaves the database at its old version and openable by the previous release. An older MemIndex refuses to open a version 68 database, so update every machine that shares one data folder.

### Fixed

- A note written in the same second as a branch switch no longer gets a branch, since which branch it belongs to cannot be told.
- A search that asks for a sort order keeps that order instead of being re-sorted by branch.
- `unpin_memory` refuses conflicting choices such as a branch together with `all`.
- Talking to an older server, the plugin drops the branch and retries only when the server says it does not know that field; any other error is reported as an error.

## [1.2.0] — Search by meaning without Python, notes for every session

### Added

- **Notes you save under the project `global` now show up in every session.**
  They appear in the session-start panel whatever folder you open, including a
  folder with no notes of its own. They take at most a quarter of the slots, so
  your project's own notes still lead, and a new global note never pushes out
  the project's last summary.
- **Copilot CLI capture.** `npx memindex install --ide copilot-cli` now sets up
  hooks in `~/.copilot/hooks/memindex.json` (it follows `COPILOT_HOME`). Copilot
  CLI sessions are recalled at the start, recorded as you work, and summarized
  at the end. `memindex copilot-cli install`, `status` and `uninstall` manage
  it, and a hooks file that is not MemIndex's is never overwritten.

### Changed

- **Search by meaning now runs inside MemIndex.** It no longer needs `uv`, Python
  or a separate `chroma-mcp` process, the part of an install that broke most
  often. It uses the same model Chroma used (all-MiniLM-L6-v2). The model is a
  23 MB download the first time it is needed, and works offline after that.
  Your notes get vectors again in the background after the update, a few at a
  time, and search keeps working by word until they are ready. The old `chroma/`
  folder is left where it is. A Chroma server of your own
  (`MEMINDEX_CHROMA_MODE=remote`) or another embedding function still use
  `chroma-mcp`.
- **The install is about 175 MB smaller.** The search library ships its engine
  for every operating system and chip; the install now keeps only the files for
  your own computer.
- **The session-start panel stays current.** It is rebuilt when you change a
  context setting or when the notes it was built from change, instead of being
  served from an older copy.
- **The hosting offer is easier to spot.** At the start of a Claude Code
  session it now sits right under the "View Observations Live" link, marked
  with a sparkle and in bold yellow, instead of as a plain line at the very
  end. It is still one line, and `MEMINDEX_HOSTING_OFFER=false` still turns it
  off. It now describes the trial the way memindex.ai does: "from $30 a month,
  with a 30-day trial".
- The Community link now opens the MemIndex channel in the Imogen Labs Discord.
- Dependencies updated: TypeScript 7 for type checking, tree-sitter 0.27.1 for
  code reading (with checksums for every platform), OpenTelemetry API 1.10 and
  unist-util-visit 5.2. The unused tsup build tool was removed.

### Fixed

- **Endless Mode keeps your messages when you drive Claude Code with `claude -p`.**
  The session record kept only the agent's replies for sessions started or
  resumed with `claude -p`, so after a compaction the agent saw its own answers
  but not what you asked. Every message you send that way is now kept word for
  word.

### Security

- **The plugin now requires a Zod release with a security fix.** It installed
  Zod 4.4.3, which could run out of memory validating oversized input
  (GHSA-mrhx-c7xc-m3w5). It now installs 4.6.7.

## [1.1.1] — Endless Mode actually picks up where you were

### Fixed

- **Endless Mode now works after a compaction.** MemIndex wrote the session
  record and asked Claude to read it, but Claude Code tells the model to resume
  straight away, and the request lost every time: in real sessions the record
  was never opened. The start of the next turn now carries the end of the
  record itself, up to about 7,000 characters cut at the start of a turn, with
  the path to the full record for anything earlier.

## [1.1.0] — Recall before every message, Cloud Sync, and four more agents

Your agent now gets related memories before each message without having to
search, your memory can follow you between machines, and MemIndex works with
Grok Build, Muse Code, Antigravity and Cowork.

### Added

- **Recall before every message.** Before each prompt, MemIndex adds the most
  related past work: observations, session summaries and earlier prompts. It is
  on in personal mode and off in code mode; set `MEMINDEX_SEMANTIC_INJECT` to
  `true` or `false` to choose.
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
  When you install with `npx memindex install` on an Antigravity that supports
  session start, memory is added once per session instead of on every model
  call, so its prompt cache keeps working.
- **Cowork.** The Cowork plugin now talks to MemIndex hosting.
- **Hosting offer.** A new session shows one line about MemIndex hosting. It
  isn't shown on resumed sessions, in Codex, or if you already use hosting. Set
  `MEMINDEX_HOSTING_OFFER` to `false` to hide it.

### Fixed

- On Windows, hooks no longer flash a console window.
- A test run with a temporary home can no longer take over your real memory
  worker and write your sessions into a temporary folder.
- A memory tool given a wrong argument now says which argument is wrong,
  instead of returning an empty result that looked like nothing was found.

### Removed

- **Running your own MemIndex server.** `memindex server start`, `stop`,
  `restart` and `status`, `memindex server keys rotate`,
  `memindex server worker start` and `memindex server jobs` are gone. Use
  MemIndex hosting to share memory between machines. The local worker is
  unchanged: `memindex worker start|stop|restart|status` still work, and
  `memindex server api-key create|list|revoke` still manages the API keys of
  the local worker's REST API.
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

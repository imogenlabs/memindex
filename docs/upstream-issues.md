# Upstream issues checked against MemIndex main (AMEM-7)

Checked: all 35 open issues of thedotmack/claude-mem, against MemIndex main at e12433e (upstream v13.37.0 base), on macOS. Upstream was read only.

Verdicts: Reproduced 12, Not reproduced 6, Not applicable 17.

| Upstream # | Title | Verdict | Evidence | Our ticket | State |
|---|---|---|---|---|---|
| 4772 | Observation and advisor-call ingest create sessions with project = '' when cwd is missing | Reproduced | src/services/worker/http/shared.ts fell back to '' (lines 147, 456); session init uses 'unknown'. Ran: ingest tests red before, green after. | AMEM-28 | Fixed here (upstream PR 4774 taken) |
| 4770 | Semantic search silently drops matches older than 90 days | Reproduced | src/services/worker/search/types.ts:7 hard-coded 90 days, no setting read anywhere. | AMEM-29 | Fixed here (upstream PR 4773 taken, setting MEMINDEX_SEARCH_RECENCY_DAYS) |
| 4768 | A setting to omit the Pro trial line | Not reproduced | The fork has no trial line: AMEM-23/25 replaced it; grep of plugin/scripts/worker-service.cjs for the trial text: 0 matches. | - | Not applicable to MemIndex |
| 4764 | install --help (and update/uninstall --help) runs the command | Reproduced | src/npx-cli/index.ts: install/update/uninstall cases never look at -h/--help (parseInstallOptions is strict:false). | AMEM-30 | Fixed here (upstream PR 4767 taken) |
| 4763 | Codex hooks crash: Cannot find module 'zod/v3' | Reproduced | plugin/hooks/codex-hooks.json takes PLUGIN_ROOT when the scripts exist, no node_modules check. Ran a resolver probe (tests/infrastructure/codex-hook-root-dependencies.test.ts): it picks the root without node_modules. Not run in a real Codex CLI. | AMEM-38 | Open: test.failing in the repo; upstream PRs 4771 and 4766 are candidates |
| 4758 | smart_* never work on glibc < 2.39 | Reproduced (check logic only) | isTreeSitterCliAvailable returns true for any existing file (ran against a garbage file). The glibc load failure itself cannot be tested on macOS. | AMEM-39 | Open: test.failing in the repo |
| 4757 | Viewer: PromptCard renders long prompts in full | Reproduced | src/ui/viewer/components/PromptCard.tsx renders prompt_text with no clamp. | AMEM-31 | Fixed here (upstream PR 4765 taken) |
| 4745 | No generic password=/token= redaction; skip patterns ignore PowerShell | Reproduced | Ran redactSensitive: password=, DB_PASSWORD=, client_secret and Bearer values came back unchanged; shellCommandOf ignored the PowerShell tool. | AMEM-32 | Fixed here (upstream PR 4762 taken) |
| 4737 | 90s idle timeout fires on queue wait with a self-hosted backend; failures spend the paid-send budget | Reproduced | streamed-chat-completion.ts: DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS = 90_000 read by no setting; parked batches had no resend path. The streaming ask is already done in the fork. Not run against a slow backend. | AMEM-33 | Fixed here: MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS, upstream PR 4769 (resend), and a connection that never opened (refused, unresolvable) is no longer charged as a paid send. A silence after the connection opened is still charged, because the backend may have queued the work |
| 4607 | Defaults include maintainer-personal integrations | Reproduced | SettingsDefaultsManager.ts: Grok-bot awareness, Grok inject and CCS align defaulted to 'true' with two hard-coded agent UUIDs. | AMEM-34 | Fixed here (upstream PR 4622 taken) |
| 4605 | Privacy statements contradict the shipped defaults | Not reproduced | With no MEMINDEX_TELEMETRY_KEY telemetry is off (src/services/telemetry/consent.ts). Only stale upstream text remains in docs/public/installation.mdx:33. | - | No code defect; the install docs still describe the upstream sign-in (docs rewrite is separate) |
| 4580 | Observations captured during a quota cooldown are lost if the worker restarts | Reproduced (by code) | The message buffer is RAM only and nothing replayed tool_uses with observation_id IS NULL. The restart itself was not run (the worker was not started). | AMEM-35, AMEM-41 | Fixed here, not by upstream PR 4690 (dropped: it could re-send work the generator already consumed). Each tool use now carries a durable disposition (pending, sent, parked, done; schema v66) and the startup replay re-feeds only the pending ones. Proved with a restart simulated as a new SessionManager over the same database (tests/worker/quota-orphan-recovery.test.ts); a real worker restart was not run |
| 4430 | version-bump skill tells an agent to read npm credentials | Reproduced | plugin/skills/version-bump/SKILL.md:55-72 shipped to every install (plugin is in package.json files). | AMEM-36 | Fixed here (upstream PR 4575 taken with changes: moved out of plugin/, wording kept to the maintainer's policy) |
| 4208 | Let tag pushes publish to npm again (trusted publishing) | Not applicable | A proposal from a third party, not a defect; our publishing is the maintainer's. | - | None |
| 4198 | SyncHub projector stalled | Not applicable | Hub-side defect in upstream's hosted service. The client already tolerates the case: src/services/sync/CloudSync.ts:1689-1700. | - | None |
| 4191 | Cloud sync stuck: SyncHub push response violates head_seq <= projected_seq | Not applicable | Same as 4198: hub-side; client relaxed at CloudSync.ts:1689-1700. | - | None |
| 4159 | Warmup-ping observer sessions pollute session pickers | Not reproduced | No warmup-ping code exists in our tree (grep for warmup). | - | None |
| 4138 | docs: ~10x token savings claim unverifiable | Not reproduced (code) | Search is AND tokens with OR widening (SessionSearch.ts:456-480); the claim text remains in some docs. | - | None; the marketing claim is a docs cleanup, not a defect |
| 4131 | CLI help text for --runtime server implies self-hosted, but install needs cmem.ai | Not reproduced | Help text is corrected in the fork and no cmem.ai sign-in exists in install. | - | None |
| 4121 | Windows: per-hook bash preamble costs ~3.5s on every tool call | Reproduced (structure) | The nvm probe in plugin/hooks/hooks.json forks ls, sed, sort, tail on every hook. The 3.5s is Windows-only and was not measured here; test shows 4 forks before and none after on a box without nvm. | AMEM-37 | Fixed here (hook prelude only probes when ~/.nvm exists) |
| 3982 | [plan-25] Search read path (FTS/CJK) | Not reproduced | Fixed in the fork: 34 CJK and search tests pass (ran them). | - | None |
| 3763 | CMEM Pro: which model powers cmem-observer? | Not applicable | Pro / hosted only. | - | None |
| 3618 | [plan-24] Server Runtime & Cloud Sync Contract | Not applicable | Tracking issue. Spot check: the push-guard children (4191, 4198) are hub-side. | - | None |
| 3611 | [plan-23] Host Integration Contracts | Not applicable | Tracking issue; not spot-checked (needs live hosts). | - | None |
| 3610 | [plan-22] Chroma Sidecar Contract | Not applicable | Tracking issue; not spot-checked (needs chroma/uvx). | - | None |
| 3609 | [plan-21] SQLite Schema Evolution & Queue State Integrity | Not applicable | Tracking issue. Spot check by reading: the platform_source index is guarded; no v23 fixture was run. | - | None |
| 3608 | [plan-20] Project Identity & Injection Scope | Not applicable | Tracking issue; not spot-checked. Its empty-project symptom is upstream issue 4772 (fixed). | - | None |
| 3607 | [plan-19] Observer Subprocess Isolation | Not applicable | Tracking issue; not spot-checked (needs the claude CLI). | - | None |
| 3606 | [plan-18] Observer Response Pipeline | Not applicable | Tracking issue; noted OutputRecovery.ts:25-27, no repro. | - | None |
| 3605 | [plan-17] Hook Wrapper Contract | Not applicable | Tracking issue. Spot checks: no login-shell call and no break-in-pipe left in the hook template. Its cost symptom is 4121 (fixed). | - | None |
| 3604 | [plan-16] Canonical Install Identity & Bundle Integrity | Not applicable | Tracking issue. Spot check: hook root discovery fine, but see 4763 for the dependency gap. | - | None |
| 3603 | [plan-15] Worker Port & Liveness Authority | Not applicable | Tracking issue; not checked (needs a live worker, which this machine runs for real). | - | None |
| 3602 | [plan-14] Child Process Ownership | Not applicable | Tracking issue. Spot check: the chroma-mcp registry key stays fixed but the tracked PID is unregistered first; partial, needs a live test. | - | None |
| 3372 | The Merge Clinic: how to get your PR merged | Not applicable | Upstream contributor guidance. | - | None |
| 2785 | [plan-12] Provider & Extensibility Roadmap | Not applicable | Roadmap of new features, no defects. | - | None |

Not testable on this machine and so not guessed: the glibc load failure in 4758 (macOS), the Windows timing in 4121, a real Codex CLI run for 4763, a worker restart for 4580, a slow self-hosted backend for 4737.

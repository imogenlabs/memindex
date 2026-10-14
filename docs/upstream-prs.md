# Upstream pull requests reviewed for MemIndex (AMEM-8)

Reviewed: all 59 open pull requests of thedotmack/claude-mem. Upstream was read only. Credit: each taken change keeps the original author as the commit author in this repo; the global commit hook here strips Co-authored-by trailers, so the author field carries the credit.

## Taken (9)

| Upstream PR | Title | Author | Verdict | Reason | Our commit |
|---|---|---|---|---|---|
| 4774 | fix(ingest): register unknown project when hook payloads have no cwd | akushonkamen | Taken with changes | Fixes AMEM-28; kept 'unknown' fallback; re-applied on our async project lookup | ddc21dc7 |
| 4773 | fix(search): make the implicit 90-day recency window configurable | akushonkamen | Taken with changes | Setting renamed MEMINDEX_SEARCH_RECENCY_DAYS | c402251a |
| 4767 | fix(cli): show help for install, update, uninstall instead of running them | drakeo338 (Younes Beriane) | Taken | Test made macOS-proof and MemIndex-named | 6405c1fe |
| 4765 | fix(viewer): clamp long prompts behind a Show more disclosure | akushonkamen | Taken | Applied as is | bac75dbc |
| 4762 | fix(redaction,ingest): generic credential built-ins; PowerShell skip; config docs | akushonkamen | Taken with changes | Merged with our memindex_key pattern and MEMINDEX_ setting names; review fix: also matches JSON inside serialized tool output. Covers 4756 (PowerShell skip) | 63644fe7 |
| 4761 | fix(privacy): strip nested and overlapping memory tags | DeryFerd (Dery Ferdika) | Taken | Applied as is | 1c74f9fe |
| 4769 | fix(worker): let an operator resend a parked batch with a fresh paid-send budget | akushonkamen | Taken | Applied as is (localhost-only route, no billing change) | 089b1f31 |
| 4622 | fix(settings): default maintainer-personal integrations off | udsy19 (Udaya Vijay Anand) | Taken with changes | Re-applied with MEMINDEX_ names | ed3a52d8 |
| 4575 | fix(skills): keep the version-bump release skill maintainer-only | somil14 (Somil Athole) | Taken with changes | Moved the skill and kept the scope check for smashingtags/memindex; left out the added confirmation gate because the maintainer lets agents publish | f90f468e |

## Not taken (50)

| Upstream PR | Title | Author | Verdict | Reason |
|---|---|---|---|---|
| 4726 | Integration: claude-mem & AIML API (rehost #3745) | thedotmack | Declined | New AIML provider plus cmem-pro-costs/telemetry edits; a provider feature we did not ask for. |
| 4626 | Fix hook spool delivery to remote workers | Kizuno18 | Declined | Draft, large new remote-ingest endpoint + token + uploader; remote-worker feature, not a small fix. |
| 4619 | Add childhood post-release babysitting skill | thedotmack | Declined | Maintainer skill and skill-id telemetry; meta. |
| 4570 | Rename Claude app plugin to cmem-pro, carry cmem.ai connector | thedotmack | Declined | cmem.ai/Pro branding and connector. |
| 4569 | feat(work-state): sync work state to the cloud | thedotmack | Declined | Cloud sync content kind (hosted). |
| 4518 | Snapshot recorded query-plan assertions | thedotmack | Declined | Main already fixed: tests/context/newest-per-project-key.test.ts:110 iterates [...captured]. |
| 4486 | fix(cowork): preserve prompt order while extending capture deadline | thedotmack | Declined | Cowork plugin is the cmem.ai Pro connector; blocked on claude-mem-pro cloud ordering. |
| 4453 | feat(opencode): native v2 connectors, version-aware install | DEAN-Cherry | Declined | Large integration feature (bundled third-party code), not requested. |
| 4374 | feat(skills): add community-sweep | thedotmack | Declined | Maintainer skill for landing upstream PRs; meta. |
| 4341 | Add bounded media contracts and native decoder validation | thedotmack | Declined | Large media/cowork/cloud feature with CI workflow and native deps. |
| 4283 | feat(skills): add learn-code-history skill | thedotmack | Declined | New skill plus plan doc; feature not asked for. |
| 4282 | fix(hooks): run Claude lifecycle hooks under Grok Build on Windows | nathan-v | Declined | Grok Build host support via new .cmd launcher; overlaps the other Windows hook PRs (see 3403), niche host. |
| 4259 | feat(sync): self-hosted E2E-encrypted sync for cloud sessions | tanji-dg | Declined | Large cloud-sync feature (E2E codec, setup scripts); not wanted. |
| 4210 | feat(skills): add Agent Cost Report | thedotmack | Declined | New skill with upstream skill-id telemetry. |
| 4182 | [WIP] Optimize bash preamble for Windows | Copilot bot | Declined | WIP bot PR with unchecked boxes; overlaps 3403. |
| 4156 | fix(sync): rebase a conflicted entity instead of stalling push queue | ljluestc | Declined | Main already fixed: src/services/sync/CloudSync.ts:273 parses revision_hash_conflict/stale_revision and :1311 handles it. |
| 3925 | Plan: Skill Telemetry (PostHog events) | thedotmack | Declined | Plan doc for telemetry to upstream. |
| 3853 | feat(copilot-cli): capture lifecycle hooks | ARosentiehl24 | Declined | New host integration, large, with docs and CI. |
| 3827 | fix(installer): provider choice first, collapse browser trip | thedotmack | Declined | Edits Pro trial funnel (cmem-pro-costs); hosted upsell. |
| 3751 | feat(backup): cmem Backups as a Pro add-on | thedotmack | Declined | Pro paid add-on with encrypted cloud copies. |
| 3750 | feat(helix): HelixDB backend | thedotmack | Declined | New database backend and pro backup plan; large. |
| 3745 | Integration: claude-mem & AIML API | hugoaimlapi | Declined | Superseded by rehost 4726; provider feature not asked for. |
| 3707 | feat(cowork): claude-mem-cowork plugin | thedotmack | Declined | cmem.ai Pro endpoint plugin. |
| 3694 | feat(search): in-worker search-by-meaning instead of Python subprocess | hipvlady | Declined | Replaces the Chroma stack with a new embedding path; too large and invasive. |
| 3687 | 30-day Pro trial, fallback provider, pay-now upsell | claude (bot) | Declined | Pro trial and upsell. |
| 3617 | plans: re-cluster issue backlog into plan-14..24 masters | thedotmack | Declined | Maintainer planning docs. |
| 3564 | fix(windows): run Claude Code hooks as exec-form node launchers | posthog bot | Declined | Same change as 3403 (fork prefers the human PR); regenerated hooks.json conflicts with our rename. |
| 3548 | refactor: remove dead code repo-wide (-6.7k lines) | thedotmack | Declined | Stale giant refactor with rebuilt bundles; would conflict with everything. |
| 3518 | feat(npx-cli): add setup command; update keeps settings | thedotmack | Declined | New CLI command and installer behaviour change; not asked for. |
| 3516 | fix(worker): bound observer context growth with window compaction | thedotmack | Declined | Main already has it: src/services/worker/context-window.ts, resolveContextWindowTokens used in OpenAICompatibleProvider.ts:31, MEMINDEX_OBSERVER_CONTEXT_WINDOW setting. |
| 3488 | Compact mem-search MCP observation output | thedotmack | Declined | Main already has compact MCP text output (src/servers/mcp-text-format.ts); PR touches rebuilt bundles and sync plans. |
| 3477 | docs(cloud-sync): self-update before SyncHub | thedotmack | Declined | Cloud-sync skill doc edit; hosted. |
| 3403 | fix(hooks): run Claude hooks as exec-form Node launchers | rodboev | Candidate, not taken this round | Real Windows console-flash fix, tests included, but regenerates all hooks.json and conflicts with our memindex paths: hand-port via src/build/hook-shell-template.ts and regenerate. Supersedes 3564/4182. |
| 3322 | feat: Endless Mode v1 | thedotmack | Declined | Big experimental feature with slide assets. |
| 3297 | fix(worker): bind Claude SDK subprocess trees to worker Job Object | SaadSharif4 | Declined | Stacked on unmerged #3286; WindowsJobObject module is not in our tree; Windows-only. |
| 3192 | fix(chroma): recycle chroma-mcp when memory exceeds limit | eralpozcan | Candidate, not taken this round | Real leak backstop (23 GB report), tests included; CONFLICTING on ChromaMcpManager/worker-service/SettingsDefaults; not in ours (no memory watchdog); needs port with MEMINDEX_ setting name. |
| 3034 | [codex] feat(provider): add Agy CLI observation provider | pg-adm1n | Declined | New provider, 100+ files including i18n; not asked for. |
| 3027 | Disable Claude Code native auto-memory by default + memory transfer | thedotmack | Declined | Changes user-facing defaults and edits native memory; opinionated, bundles rebuilt. |
| 2833 | feat(transcripts): Claude Code transcript backfill | SurfingDoggo | Declined | Large feature (historical replay), stale. |
| 2583 | feat: add PreCompact hook to capture state before compaction | AmeliaLiu0803 | Declined | Opt-in feature, conflicting, touches 9 files incl. all providers. |
| 2523 | feat: add Vertex AI support for Gemini provider | Camaraterie | Declined | Provider feature, stale, rebuilt bundles. |
| 4760 | feat(codex): give a fresh subagent the memory timeline | thedotmack | Declined | New Codex hook feature, 12 files +636/-405; not small. |
| 4759 | Restore mem-search workflow, rename auto to flash_search | thedotmack | Declined | Product redesign of mem_search; a design call, plus rebuilt bundles. |
| 4766 | fix(codex): reject a host root without its dependencies in hook resolver | bfs2021 | Candidate, not taken this round | Real bug (Codex hooks die on missing zod/v3; fork's codex-hooks.json has no node_modules check); mergeable upstream but patch does not apply to ours (template/test/script drift): port in hook-shell-template.ts and regenerate. |
| 4690 | fix(worker): recover observations orphaned by a quota-cooldown restart | akushonkamen | Taken, then dropped after local review | Re-feeds tool rows that have no observation link, but a link is also missing for work the generator already consumed (noise skips, summary-only replies) and for a batch parked after paid sends, so it can send paid work twice. Needs a durable processing disposition first; the bug stays open. |
| 4771 | fix(codex): bundle Zod so cached hooks load without node_modules | gokusenz | CANDIDATE (not taken this round) | Fixes the 4763 crash by editing the built bundle; does not apply to our rename, needs a rebuild from source and a size check. |
| 4756 | fix(ingest): apply SKIP_BASH_PATTERNS to the PowerShell tool | kevin9327 | DECLINE | Covered by taken PR 4762. |
| 4463 | fix(sync): preserve prototype-named canonical payload keys | rudycelekli | CANDIDATE (not taken this round) | Clean small sync fix with tests; sync is the self-hosted hub path, no reported defect for us. Take next round. |
| 4424 | fix(sync-hub): cut Durable Object row writes per request | necatisozer | DECLINE | Cloudflare Durable Object sync-hub cost work for upstream's hosted hub. |
| 4519 | fix(opencode): honor the 2.0.23 host contract | percy-raskova | DECLINE | Validation of PR 4453, which is declined (large OpenCode feature). |

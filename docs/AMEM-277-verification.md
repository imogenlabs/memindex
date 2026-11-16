# AMEM-277 verification

Source review covers all 21 requested rows against branch base `8d894b93` (v1.6.0), plus the newer local `origin/main` ref `ba2fafd1`. The two newer commits do not resolve these rows. The thirteen B defects remain in the base. Changes are contained fixes; the five TAKE features are excluded.

This continuation performs file inspection, edits, and Git operations only. No project code, tests, installation, build, typecheck, worker, or repository script is executed on the production Mac. Earlier execution claims in the draft have not been independently verified and are not acceptance evidence. The tests below are coverage mappings for T320 CI, not passing results.

| Row | Disposition | Evidence |
| --- | --- | --- |
| B2 | Fixed | `context-session-start.test.ts` and `endless/session-start-endless-mode.test.ts`: final context, including the OAuth hint, memory instructions, and Endless Mode early return, stays within 10,000 characters. The long-record case preserves its latest state and closing delimiter. |
| B7 | Fixed | `file-context.test.ts` and `progressive-memory-search.test.ts`: platform passes through both hooks, HTTP, index, timeline, details, and continuation scope. |
| B9 | Fixed | `find-claude-executable.test.ts`: adding, changing, or clearing the configured executable invalidates cached discovery. |
| B10 | Fixed | `SearchManager.timeline-anchor.test.ts`: accepts the hash-prefixed observation anchor printed by search. |
| B11 | Fixed | `field-optimizer.test.ts`: retains the head and tail of a paid condensation within the complete wrapper budget. |
| B12 | Fixed | `inherited-reliability.test.ts`: busy initialization recovers, persistent busy stops after five attempts and releases its lock, non-busy errors propagate, failed connections close. |
| B13 | Fixed | `inherited-reliability.test.ts`: boot progress continues after a disconnected subscriber throws. |
| B14 | Fixed | `inherited-reliability.test.ts`: a joining viewer receives initial state without resetting another viewer. |
| B15 | Fixed | `inherited-reliability.test.ts`: file lookup keeps the latest batch members when timestamps tie at the limit. |
| B18 | Fixed | `provider-cancellation.test.ts`: cancelling either personal-key prompt stops without changing provider settings. |
| B19 | Fixed | `cursor-project-slug.test.ts`: transcript discovery covers underscores, spaces, dot folders, separator runs, and Windows paths. |
| B20 | Fixed | `inherited-reliability.test.ts`: closing the store invalidates outstanding statements immediately and remains safe to repeat. |
| B21 | Fixed | `inherited-reliability.test.ts`: observation opening and closing tags accept spaces, tabs, and newlines before the angle bracket. |
| U1 | Confirmed and fixed | `chroma-sync-corrupt-collection.test.ts`: concurrent writers share one corrupt-collection drop. Applies to the optional external vector backend. |
| U2 | Not applicable: intentional retry policy | `watcher-anchor-retry.test.ts` and `processor-observation-retry.test.ts` cover retries from the rejected line, preserved checkpoints, and avoiding replay of earlier accepted records. `watcher.ts` retains the rejected line as its checkpoint; dropping it would deliberately lose memory. |
| U3 | Confirmed by source; deferred under the redesign exception | `DataRoutes.ts` deletes children and the session without a durable session deletion marker. `SessionStore.createSDKSession` checks only the current row and inserts when absent; transcript `processor.ts` reaches it through `http/shared.ts`, and `SessionRoutes.ts` calls it for hooks. `SessionStore.importSdkSession` and `SyncApply.upsertStubSession` also insert independently. Existing `sync_entity_heads` tombstones identify content records rather than platform/session identities. Durable prevention needs a schema migration and a shared policy across these paths, including explicit restore semantics. A process-local guard would not survive restart. No runtime reproduction is claimed. |
| U4 | Confirmed and fixed | `sync-tombstone-vectors.test.ts`: deletion follows prior vector writes; category tests use production-formatted observation, summary, and prompt documents, including `session_summary` metadata and overlapping SQLite IDs. |
| U5 | Confirmed and fixed | `codex-app-server-client.test.ts`: stopped-child recycling, timeout abort-listener cleanup, asynchronous stdin errors, and per-line protocol bounds. Pool compatibility remains for CI to verify. |
| U6 | Confirmed subclaims fixed; others already handled | `tuple-hashes.test.ts` covers embedded-NUL field-boundary collisions while preserving ordinary stored hashes. `audit-code-identifiers.test.ts` and `session-store-dedup-integration.test.ts` cover distinct identifier spelling/position and legacy title keys. `canonical-date-filter.test.ts` covers canonical SQLite dates through the strategy and public `SearchManager.search`/`searchObservations` paths, including all categories, three orderings, stale/missing vector timestamps, and unchanged default recency. `file-date-order.test.ts` covers file/folder date lookup with unavailable Chroma, bounds, and pagination. Unicode query handling and NFC title identity already exist in `0604eb69`; prompt word extraction exists in `633a49be`. |
| U7 | Partial: contained fixes; signature redesign deferred | `audit-language-cases.test.ts`: distinct getter/setter identities, indented Markdown heading levels, complete Python docstrings, array-valued Java annotations, and bodyless Swift/Scala declarations. Annotation declarations and anonymous default exports also receive regressions. Export declaration labels already exist in `0604eb69`; bounded source reads already exist in `a11f2f24`, with `read-source.test.ts` and `source-limit-mcp.test.ts` coverage. Pascal is unsupported in `language-map.ts`, so adding it would be feature work. Upstream #6029 remains: `extractSignatureFromLines` stops at the first brace, truncating destructured/default-object parameters. Correct body boundaries require grammar-specific captures across supported languages; that subclaim is deferred under the redesign exception. |
| U8 | Already fixed on main in `e7bac54c` | `streamed-provider.test.ts`: an interrupted refusal counts as generated output and is never resent; only one paid send occurs. |

Acceptance mapping:

- AC1: all thirteen B rows have implementation changes and regression tests listed above. Runtime verification is pending CI.
- AC2: six U rows are addressed or ruled out with source evidence and tests. U3 and the cross-language signature-boundary portion of U7 remain confirmed and deferred under Michael's explicit large-redesign exception; AC2 is therefore partial.
- AC3: `changes/inherited-reliability.fixed.md` is the changelog fragment; prose was reviewed against `changes/README.md` and the customer-copy skill. No executable check is needed for the fragment text.

Unverified until T320 CI: compilation/typecheck, test discovery and isolation, all regression assertions, native grammar compatibility, SQLite connection cleanup under real contention, vector backend behavior, and Codex child-process/stream behavior. CI must run typecheck and the full suite after Michael authorizes a push. This branch is not pushed, merged, or transitioned for acceptance.

No new migration or automatic backfill is added. Ordinary content hashes retain their old values; fields containing embedded NULs use unambiguous framing for future writes. Code-identifier title keys preserve punctuation and position on new writes; old keys may cause one extra stored copy until an explicit backfill. The canonical lookup also checks the stored title to avoid merging prose into a legacy code-identifier row. Existing upgrade migrations remain in place. Upgrade compatibility of persisted hashes still needs execution on an approved runner.

Generated plugin bundles left by the earlier run are excluded from this ticket's commit and preserved in the working tree. They must not be included in a later PR; the main-branch bundle workflow owns them.

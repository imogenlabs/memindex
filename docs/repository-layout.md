# Repository layout decisions

The [repository map](../README.md#repository-map) lists every tracked top-level
folder, including hidden folders, and each package under `integrations/`.
MemIndex maintains the retained code and integrations; that does not change the
authorship or required notices of inherited code. A directory is not dead merely because the worker does not import it.

## Retained features and distribution inputs

`package.json` explicitly ships the plugin, agent marketplace manifests,
OpenClaw, OMP, Hermes, Pi and DeepSeek Harness assets. The build reads their
manifests, bundles integration code and checks distribution inputs. In particular,
`integrations/pi/` contains required attribution rather than extension source;
the source lives under `src/integrations/`.

`scripts/check-shipped-content.cjs` checks the main plugin and the Cowork, Cursor,
Grok Bot and OpenClaw distributions. `tests/infrastructure/plugin-distribution.test.ts`
and `tests/infrastructure/maintainer-skills-not-shipped.test.ts` also read plugin
paths. Their presence is intentional, including the five skill trees under these
distributions. This inventory does not claim those copies are generated or kept
identical by a build step.

`cursor-hooks/README.md` documents a manual shell-hook installation in addition
to the installer implemented under `src/services/integrations/`. `ragtime/` is an
executable email-corpus processor, not a dataset or an empty scaffold. Both stay.

`plugin/modes/` includes translated coding modes, email investigation, law study
and token observation. These are features and remain in place. The notification
and bot integrations under `src/services/integrations/` also remain. This cleanup
does not remove behavior. Agent packages live under `integrations/`.

## Supporting folders

The CI workflows read `scripts/`, `src/`, `tests/`, `docker/`, `integrations/hermes/`,
`integrations/openclaw/` and `site/`. `vitest.config.ts` selects `vitest/*.test.ts`;
`tests/integration/opencode-installer.test.ts` reads
`fixtures/hosts/opencode-mcp.json`. `scripts/eval-read-gate.ts` reads `evals/`.
Those evaluation cases include the earlier Read-blocking behavior; their presence
does not describe the current hook, which allows native reads through.

`docs/` includes architecture and public documentation sources, decisions,
historical references, presentation images and expense-pricing datasets. The
price dataset generator is `scripts/openrouter-price-history/build-dataset.py`;
README translation tooling is under `scripts/translate-readme/`. These are
supporting material, not runtime storage of a user's memory.

The hidden plugin folders provide host discovery and manifests.
`scripts/sync-plugin-manifests.js` reads the Claude Code, Codex, Qoder and Cursor
manifests; the Grok Bot manifest points into `integrations/grok-bot/`.
`.agents/plugins/marketplace.json` is explicitly included in the npm package.

## Workspace and historical material

`.agent/` and `.windsurf/` hold empty memory-rule placeholders for agent
workspaces. `.codex/config.toml` is maintainer MCP configuration with local paths,
not a portable installation guide. `.claude/` retains maintainer commands,
permissions, a release skill and an earlier installer plan. These are explained
here rather than treated as unused product code.

`.maestro/` contains inherited triage playbooks, not a runtime service.
`scripts/old-name-allowlist.cjs` explicitly recognizes that directory as a
historical record. The same gate recognizes `.plan/` and `.claude/plans/`, and
`.npmignore` excludes `.plan/` and `.claude/` from distribution. Those references
remain intact, so these records stay. They are not new MemIndex plans or
instructions to execute.

## Removed leftover

Only `.claude/reports/test-audit-2026-01-05.md` was removed: a one-time report
scoring an earlier set of 41 test files, with recommendations rather than
executable tests or current operating instructions. A case-insensitive tracked
text search at the pre-cleanup commit found zero references outside the report
to its filename, its `test-audit` stem or its title. The commit body records the
exact search and base revision. None of the tests discussed in that report was
removed or changed.

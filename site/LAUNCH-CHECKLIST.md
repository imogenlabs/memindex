# Launch claims and evidence

AMEM-55 presents capabilities found in this checkout. AMEM-47 owns publication;
this checklist does not authorize a deployment or claim that Michael has reviewed
the preview. Delivery records below come from the repository history, including
AMEM-2 for capabilities imported with the original implementation.

| Claim | Delivery record | Implementation evidence |
| --- | --- | --- |
| Capture useful work and restore context | AMEM-2 | `src/cli/handlers/`, `src/services/context/` |
| Search by meaning and follow a timeline | AMEM-2, AMEM-7, AMEM-8 | `src/services/worker/search/`, `src/servers/mcp-server.ts` |
| Local viewer, private tags, excluded projects, delete notes or projects | AMEM-2 | `src/ui/viewer/`, `src/services/worker/http/routes/DataRoutes.ts` |
| Import existing memory without changing the source | AMEM-69 | `src/services/import/memory-import.ts`, `old-plugin-source.ts` |
| Export all memory or one project and import the file again | AMEM-70 | `src/services/import/memory-export.ts`, `src/server/services/HostedMemoryExport.ts` |
| Replay Claude Code transcripts and ingest memory files locally | AMEM-44 (transcript replay), AMEM-2 (memory files) | `src/services/transcripts/claude-code-import.ts`, `src/services/memory/ingest.ts` |
| Merge projects | AMEM-2 | `src/services/infrastructure/ProjectMerge.ts` |
| Track work state across local sessions | AMEM-2 | `src/services/sqlite/work-state.ts`, `src/services/context/sections/WorkStateRenderer.ts` |
| Query selected local notes through a knowledge agent; code search and outlines | AMEM-2 | `src/services/worker/knowledge/`, `src/servers/mcp-server.ts` |
| Continue compacted Claude Code sessions with the local worker | AMEM-74 | `src/services/endless/BottleRenderer.ts` |
| Install from the public npm package | AMEM-51 | `src/npx-cli/commands/install.ts`, `.github/workflows/npm-publish.yml` |
| All 18 installer targets, including Hermes | AMEM-2, AMEM-54 | `src/npx-cli/commands/ide-detection.ts`, `src/services/integrations/` |
| Paid hosting, server-side note-writing, shared memory and customer separation | AMEM-1; launch operations reviewed under AMEM-47 | `src/server/`, `site/app/lib/checkout.ts` |
| Nightly hosted backups | AMEM-47 launch operations proof required | Confirm the deployed backup schedule and restore proof before publication |
| Setup and reference documentation | AMEM-53 | `site/docs/`, `site/docs/pages.json` |

The catalog in `app/lib/integrations.ts` matches all installer target IDs and
labels. Copilot CLI, Goose, Roo Code and Warp offer search without automatic
conversation capture. Claude Desktop has a documented manual MCP connection.
Pi recording depends on its release and worker compatibility. Gemini is a
note-writing provider, not an agent target. Qoder and Claude Cowork are not
advertised as shipped integrations.

Hosting retains the existing Lite ($30), Pro ($70), and Max ($100) monthly
plans and Lite's 30-day trial. This change does not alter checkout or billing.
It removes the old minute-sync guarantee because hosting uses central server
memory. Local-only features are identified in the feature overview.

- [x] Features and all supported installer targets appear in prerendered HTML.
- [x] Agent names match the installer; setup links resolve to built guides.
- [x] Public text and metadata pass the pricing-wording and competitor checks.
- [x] Pilot and cloud recordings with superseded pricing language are replaced by existing stills in page playback and structured metadata.
- [x] Site typecheck, build, tests, indexability gate and gate self-test pass.
- [x] Desktop, tablet and phone layouts have no horizontal overflow; mobile menu opens and closes with Escape.
- [ ] Michael reviews the private preview.
- [ ] AMEM-47 verifies deployed hosting, billing, customer isolation and nightly backup/restore evidence before publication.

Run the commands in `README.md` to repeat the static proof. No memory worker or
live memory database is needed. Revert the AMEM-55 commit to roll back this site
change. No push, merge, release or deployment is part of this task.

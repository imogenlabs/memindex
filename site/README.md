# MemIndex site

The marketing site and documentation share one static build and domain.
Documentation lives at `/docs`. No DNS change or separate service is needed.

`pages.json` lists the marketing routes. `docs/pages.json` lists the public
documentation, its metadata and navigation groups. Both feed prerendering and
the sitemap. The docs share a route module at `app/routes/docs.tsx`; every
listed address gets its own HTML file. The nginx configuration serves those
files and returns the existing real 404 for missing paths.

The home page covers capture and recall, semantic search, the memory viewer,
privacy and deletion, import and export, Claude Code transcript replay,
work-state tracking, knowledge agents, and Endless Mode. Endless Mode resumes
compacted Claude Code sessions; do not describe it as available in every agent.
Examples and search results are illustrative, not customer evidence.
The pilot and cloud chapter show existing still images because their recordings
use superseded pricing language. Their revised story text is not a transcript.
The other eight films retain playback.

The installer targets are checked against
`../src/npx-cli/commands/ide-detection.ts`: Claude Code, OpenCode, OpenClaw,
Windsurf, Codex CLI, T3 Code, Kimi Code, Cursor, Grok Bot, Copilot CLI,
Antigravity, OMP, Hermes Agent, Pi, DeepSeek Harness, Goose, Roo Code and Warp.
`app/lib/integrations.ts` supplies the marketing agent list. Native capture
integrations and MCP search connections must be presented separately.
Copilot CLI, Goose, Roo Code and Warp search existing memory without automatic
conversation capture. Pi capture depends on compatibility and needs a separate
check. Other agents' capture and context details belong in their guides.

Gemini is a note-writing provider, not an installer agent target. Qoder has no
installer, and Claude Cowork has no verified setup here. Neither belongs in the
supported capture list. Keep provider choices separate from agent choices.
The source repository is private; do not invite visitors to read it. Preserve
the inherited Apache notices in the product distribution.

Hosting uses the server runtime for central memory. Retired cloud-sync settings
do not move memory between local databases. Do not promise a sync interval.
Public purchase actions say “Start trial”; the trial lasts 30 days. Hosting
links to the pricing page for plan details.

`LAUNCH-CHECKLIST.md` maps the public claims to implementation evidence and
delivery records, and records the publication checks still owned by the launch.

## Documentation source

The 29 Markdown pages in `docs/` include a Settings reference checked against
the current defaults. The other pages originated in the reviewed draft at
`/Volumes/Workspace/_tools/out/openwiki-trial/wiki-draft/`. That folder's
`index.md`, `gaps.md` and `harvest.md` record the original review. Current code
governs capability claims. Its five editorial records are not public pages.
Keep unsupported procedures out of public docs;
Cowork and Qoder have availability notes, not setup recipes. Hosting links to
the marketing pricing page instead of maintaining a second set of prices.

The Markdown renderer assigns stable heading anchors and converts links between
draft pages into `/docs` links. Agent setup comes from each integration's own
page. The chooser shows one guide at a time. Copy commands includes the entire
setup command block, preserving multiple lines, followed by the doctor check.
Full-text search reads all public pages in the browser; it has no external
search service. With scripts disabled, the page text, default setup and links
to all guides remain readable.

The docs use the site's colours and typefaces, with a separate dark theme.
Diagrams are SVG/CSS, have text equivalents, support reduced motion and provide
a pause control. The architecture shows local and server setups separately.

## Verify

Run from this folder. These commands do not start or contact a memory worker.

```sh
npm ci --ignore-scripts --cache /Volumes/Workspace/_tools/out/npmcache
npm run typecheck
npm run build
npm test
npm run check
npm run check:self-test
npm run report
```

For authorized local site checks, keep temporary files in the worktree's
private scratch directory. There is no ESLint configuration for this site. Its type gate is
`npm run typecheck`.

The indexability gate reads built HTML without JavaScript. It checks titles,
descriptions, canonical URLs, content, links, robots rules and the sitemap.
It also requires every docs manifest page, checks real article text separately
from navigation, and rejects broken docs links and public editorial pages.
The self-test proves it rejects broken fixtures, including omitted docs and
an empty article surrounded by substantial navigation.

Use `npm run preview` to inspect only the static output at
`http://127.0.0.1:4187`. The site workflow runs the same checks. Its existing
main-branch image job is the publication path; building locally publishes
nothing.

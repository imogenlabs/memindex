# MemIndex site

The marketing site and documentation share one static build and domain.
Documentation lives at `/docs`. No DNS change or separate service is needed.

`pages.json` lists the marketing routes. `docs/pages.json` lists the public
documentation, its metadata and navigation groups. Both feed prerendering and
the sitemap. The docs share a route module at `app/routes/docs.tsx`; every
listed address gets its own HTML file. The nginx configuration serves those
files and returns the existing real 404 for missing paths.

The home-page FAQ includes the command for importing history from the old
plugin. Introduce Claude Cowork as Anthropic's desktop agent workspace on
each page that discusses it; keep navigation labels short.

## Documentation source

The 28 Markdown pages in `docs/` come from the reviewed draft at
`/Volumes/Workspace/_tools/out/openwiki-trial/wiki-draft/`. That folder's
`index.md`, `gaps.md` and `harvest.md` govern the content. Its five editorial
records are not public pages. Keep unsupported procedures out of public docs;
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

Set `TMPDIR` to a private folder under `/Volumes/Workspace/_tools/out` for local
checks. There is no ESLint configuration for this site. Its type gate is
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
nothing. Revert the documentation commit to remove this addition.

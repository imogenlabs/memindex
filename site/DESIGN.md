# MemIndex: a continuing thought

The launch site introduces persistent memory to people working with AI
agents. Its first job is to make a new session inheriting past context feel
obvious. Its second is to make hosting worth buying: the notes are written
for you, and the same memory follows you across machines, coding agents,
MCP clients and Claude Cowork.

The existing light identity is preserved.

- Cloud white: #F7F9FF, the main canvas.
- Ink: #14213D, readable type and the new-session terminal.
- Ultramarine: #3155F5, actions and memory connections.
- Periwinkle: #E8EDFF, supporting surfaces.
- Peach: #FFC7AD, a small accent for remembered decisions.
- White: #FFFFFF, raised working surfaces.

Manrope gives headlines a distinctive, compact rhythm. DM Sans keeps longer
reading relaxed. IBM Plex Mono appears only where the content is code or a
technical sample. The wordmark is text. Product diagrams use native HTML,
CSS or SVG. Tock and Nib appear in the supplied films and their existing
picture frames; this work creates no new artwork. There are no customer
logos or testimonials. The visual direction remains deliberately light.

The home page opens with one promise, one primary action, and the Tock and
Nib pilot. Its portrait player sits beside the left-aligned introduction on
desktop and stacks on a phone. The film introduces the same memory handoff
in human terms: a builder who forgets, and a friend who keeps the notes.
The previous animated handoff is replaced here so there is one introduction.

The page then explains capture, remember, recall; lets a visitor try three
illustrative semantic searches; shows an illustrative local viewer; and
explains private tags and deleting notes or projects. Hosting comes first
in the comparison with running it yourself. A payment-project example is
fictional demonstration content, not customer evidence.

The how-it-works page is a picture-book reading of all ten Tock and Nib
chapters in order. Its introduction makes the analogy explicit: Tock is
the AI coding agent; Nib is MemIndex. `app/lib/memory-steps.ts` shares the
unchanged capture, remember and recall explanation with the home page.
A chapter contents list leads to generous reading sections, each with its
title, description opener, portrait film, complete narration and five
uncropped pictures. The narration is always readable, with no disclosure
or script required. The picture strip scrolls within itself on narrow
screens. Supplied alt text and each image's dimensions accompany every frame.

`app/lib/episodes.json` is the source for the films, pictures and narration.
The shared player loads the video only when someone chooses play, then uses
native controls. There is no autoplay. Posters, narration and the pictures
keep the explanation useful without JavaScript. Each chapter has its own
VideoObject metadata and a stable jump link.

The integrations page presents Claude Code, Codex, Hermes Agent, Copilot
CLI, Cursor, Windsurf, Antigravity, Kimi, OpenCode, Pi, OpenClaw and Grok.
`app/lib/integrations.ts` is the shared list for that page and the home page.
It distinguishes agents that capture work from hosted search through any
MCP client and the shared memory available in Claude Cowork.

Pricing presents Lite ($30/month, 30-day free trial), Pro ($70, 2.5 times
Lite's usage) and Max ($100, 5 times Lite's usage, extra billed at cost).
The existing checkout URLs remain the single source of purchase links in
app/lib/checkout.ts. Lite is for one person's daily work. Lite and Pro pause
hosted note-writing at the month's allowance, with no surprise charges.
Max continues with extra usage billed at cost. After checkout, the customer
gets an email with their key and one line to connect.
The final chapter, Nib Moves to the Cloud, sits beside the three plans on
desktop and below them on tablets. It explains the hosting choice without
replacing the plan details or checkout links.

The hosting page shows the same memory reaching different machines within
about a minute. It explains why the note-writing model is chosen and tested
for accuracy, customer separation tested on every change, and nightly
backups. About tells the story of MemIndex. Policy pages use the same
typography with a quieter reading layout and describe the local and hosted
data flows. Mobile navigation is keyboard accessible and closes with Escape.

The self-host page offers the real installation command:

```sh
curl -fsSL https://memindex.ai/install | bash
```

`app/components/install-command.tsx` shares the command block across the
home, integrations and self-host pages. The command remains visible without
JavaScript. The copy button confirms success or explains how to copy
manually when clipboard access is unavailable. The public `/install`
endpoint belongs to the installer delivery; this static site does not
implement it. Documentation shares this site's static build at `/docs`.

Removed: the email sign-up form and its unused endpoint, release hedging,
undecided-model copy, unsupported provider details, and the competing home
animation. The films play on request; the surrounding reading stays steady.

The prerendered HTML, route-specific metadata, structured data, robots.txt,
sitemap generation and real 404 behavior are preserved. `pages.json` is the
page list for marketing routes; `docs/pages.json` lists documentation. Both feed
prerendering and the sitemap. Each page has its own title, description and canonical
URL, at least 150 words and at least three internal links. Documentation also needs
readable article content, separately from navigation; brief availability notes stay
brief. The error page remains noindex. Verify from `site/`:

```sh
npm run typecheck
npm run build
npm test
npm run check
npm run check:self-test
npm run report
```

These checks use the static site output. No worker, development server or
live memory store is involved.

The launch site is reviewed at desktop, tablet and phone widths, including
the navigation, search demo, install copy feedback and reduced-motion
presentation. Nothing is committed or deployed by this task.

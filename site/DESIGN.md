# MemIndex: a continuing thought

The launch site introduces persistent memory to people working with AI
agents. Its first job is to make a new session inheriting past context feel
obvious. Its second is to make hosting worth buying: the notes are written
for you, with central memory available to compatible agents across machines.
Native capture integrations and connections that search existing memory are
shown separately, so visitors know what their agent can do.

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
Nib pilot illustration. Its portrait sits beside the left-aligned introduction
on desktop and stacks on a phone. The story introduces the memory handoff
in human terms: a builder who forgets, and a friend who keeps the notes.
The previous animated handoff is replaced here so there is one introduction.

The page then explains capture, remember, recall; lets a visitor try three
illustrative semantic searches; shows an illustrative local viewer; and
explains private tags and deleting notes or projects. The feature overview
also covers memory import and export, replaying Claude Code transcripts,
tracking current work, creating knowledge agents, and continuing compacted
Claude Code sessions with Endless Mode. These have explicit agent limits.
Hosting comes first in the comparison with running it yourself. A
payment-project example is fictional demonstration content, not customer evidence.

The how-it-works page is a picture-book reading of all ten Tock and Nib
chapters in order. Its introduction makes the analogy explicit: Tock is
the AI coding agent; Nib is MemIndex. `app/lib/memory-steps.ts` shares the
unchanged capture, remember and recall explanation with the home page.
A chapter contents list leads to generous reading sections, each with its
title, description opener, portrait illustration or film, story text and five
uncropped pictures. The narration is always readable, with no disclosure
or script required. The picture strip scrolls within itself on narrow
screens. Supplied alt text and each image's dimensions accompany every frame.

`app/lib/episodes.json` is the source for the films, pictures and narration.
The shared player loads the video only when someone chooses play, then uses
native controls. There is no autoplay. Posters, narration and the pictures
keep the explanation useful without JavaScript. The pilot and cloud recordings
carry superseded pricing language, so they show their existing still images
instead; their revised text is story copy, not an audio transcript. These two
chapters use ImageObject metadata; the eight playable chapters use VideoObject.
Every chapter keeps its stable jump link.

The integrations page covers the installer's 18 targets: Claude Code,
OpenCode, OpenClaw, Windsurf, Codex CLI, T3 Code, Kimi Code, Cursor, Grok Bot,
Copilot CLI, Antigravity, OMP, Hermes Agent, Pi, DeepSeek Harness, Goose,
Roo Code and Warp. The list is checked against
`src/npx-cli/commands/ide-detection.ts` in the repository root.
`app/lib/integrations.ts` is the shared list for that page and the home page.
Copilot CLI, Goose, Roo Code and Warp connect to existing memory through MCP
search, without automatic conversation capture. Pi recording requires a
compatibility check. The remaining agents' guides describe capture and
context differences. Gemini writes notes as a provider; it is not an agent
target. Qoder has no installer and Claude Cowork has no verified setup here.
Their availability notes must not imply automatic capture.

Pricing presents Lite ($30/month, 30-day trial), Pro ($70, 2.5 times
Lite's usage) and Max ($100, 5 times Lite's usage, extra billed at cost).
The existing checkout URLs remain the single source of purchase links in
app/lib/checkout.ts. Lite is for one person's daily work. Lite and Pro pause
hosted note-writing at the month's allowance, with no surprise charges.
Max continues with extra usage billed at cost. After checkout, the customer
gets an email with their key and one line to connect.
The final chapter’s illustration, Nib Moves to the Cloud, sits beside the three plans on
desktop and below them on tablets. It explains the hosting choice without
replacing the plan details or checkout links.

The hosting page explains central memory through the server runtime and
managed note-writing. It promises no fixed sync interval; the retired
cloud-sync path is not part of the product. About tells the story of MemIndex.
Policy pages use the same
typography with a quieter reading layout and describe the local and hosted
data flows. Mobile navigation is keyboard accessible and closes with Escape.

The self-host page offers the real installation command:

```sh
npx memindex@latest install
```

`app/components/install-command.tsx` shares the command block across the
home, integrations and self-host pages. The command remains visible without
JavaScript. The copy button confirms success or explains how to copy
manually when clipboard access is unavailable. The package comes from npm;
the source repository is private. Documentation shares this site's static
build at `/docs`. Inherited Apache notices remain in the distribution.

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

Review the launch site at desktop, tablet and phone widths, including
the navigation, search demo, install copy feedback and reduced-motion
presentation. A local build does not publish the site.

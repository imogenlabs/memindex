# MemIndex design, round four

For developers who want their coding agent to find the reasoning behind old
code, without reconstructing a conversation from weeks ago.

The approved identity stays: Sora and IBM Plex Mono, glacier white (#F8FBFA),
petrol (#102C3A), sea green (#087D75), and pale mint (#E3F2EC). Dark mode uses
deep blue surfaces and a lighter mint accent. The wordmark is typographic.
Every product visual is HTML, CSS, or inline SVG; no generated or raster art.

The home page makes one argument: remember why. After the hero, a working
search example demonstrates finding a decision by meaning. A compact process
row explains how the notes get there, then local and hosted choices, questions,
and a trial invitation complete the argument. The hero opens with all three
remembered notes already present. Its 14-second loop holds those notes for
four seconds, searches for five seconds, opens a new session for 1.2 seconds,
then reveals whole notes 0.6 seconds apart. The wordmark-only ending is removed.
Only the human's search query is typed. Scenes and captions crossfade with
opacity and delayed visibility; the notes themselves determine the stage height.
All animation text is prerendered HTML. Motion pauses off-screen, in hidden
tabs and with its pause control; reduced motion and no JavaScript show all notes.
A requestAnimationFrame clock renders React only when visible content changes. The old notebook/
terminal implementation and unused illustration CSS are removed. Both home
“How it works” links now lead to the search section, the first argument.
Example content is identified once in the first visual's readable caption.

Body text starts at 16px, navigation and buttons at 14px, fine print and footer
text at 13px. Illustration labels never go below 12px. Content uses a 1160px
maximum width and reflows at phone widths. Reduced motion is respected. The
system theme can be changed in the header, or inside the menu on phones.
The trial action stays visible in the closed phone header. Opening the menu
hides that header action and shows one full-width trial row in the menu. Contact is hello@memindex.ai, in the footer and Privacy.

All purchase links work as ordinary anchors. The three plan checkout URLs live
only in `app/lib/checkout.ts`, using the PM's supplied Lemon Squeezy address
until the PM supplies distinct URLs. Lite says “Start free trial”; Pro says
“Buy Pro”; Max says “Buy Max”. Other buying calls use “Start free trial”.
Navigation to the pricing page says “Pricing” or “See pricing”.

Lite is $30 a month, with a 30-day free trial and included usage for one person's
daily work. Pro is $70 with 2.5 times Lite's included usage. Max is $100 with
5 times Lite's included usage, plus usage beyond it billed at cost. Exact
included amounts are shown at checkout. On Lite and Pro, hosted note-writing
pauses when the month's included usage is used until next month or an upgrade;
no surprise charges. Max keeps going, with excess usage billed at cost.
Cards no longer repeat the shared features; the shared feature band follows
the grid and onboarding sentence. Each card carries its own allowance policy;
the repeated policy paragraph and Lite under-button trial line are removed.
The free self-hosted option stays
separate; its code and install steps arrive with the public release.

Hosting statements about customer separation, automated cross-customer tests
on every change, sync within about a minute, AWS and nightly backups are
confirmed by the PM. Unconfirmed secret-redaction promises were removed.
MCP is explained in the pricing FAQ; its shared-feature line stays short. Privacy and Terms
remain prominently marked as drafts pending legal review. Hosting and Privacy
say a model we choose and test writes the notes through OpenRouter. No model
is named while the choice is pending; Privacy says it will be named here once
chosen. No provider terms or model-training promise has been invented. Pricing and Hosting say:
“You get an email with your key and one line to connect Claude Code or Codex.”

The About maker card has one heading. The 404 offers a plain explanation and
two routes back, without loading-like artwork or repeated footer descriptions.
Policy navigation no longer follows the whole policy on phones. The hero
headline is the sole “Good work” line; About says “Built because we needed
it.” and the footer keeps the product description. Self-hosting links to
the runnable original claude-mem while MemIndex's code remains private.
The license line has no premature checkmark. Both ownership illustrations
use the same labelled-node style, without squeezed labels at 320px.

Review artifacts are in `design-review/index.html`: all eight pages at 1440px
and 390px in light and dark, plus open menus and actual hover and keyboard-focus
states, plus hero frames 150ms after every boundary, whole-note arrivals and
steady product states on desktop and phone in both themes. `ROUND-4.md` maps
Fable's round-three items 1–10 and every removal to the changes. Earlier captures
are archived under `design-review/previous-rounds/round-3/`. The review folder
holds site-only build, indexability, type and browser proof. No ESLint command
is configured for this site.

Production robots.txt, sitemap generation, prerender routes and nginx's real
404 configuration are preserved. The review server mirrors file lookup and
returns the built 404 with a 404 status for unknown URLs; it is a preview,
not evidence of a live deployment. Nothing is committed or deployed in this round.

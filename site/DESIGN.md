# MemIndex: a continuing thought

The site introduces persistent memory to developers who use Claude Code and
Codex. Its first job is to make a new session inheriting past context feel
obvious. Its second is to explain the choice: free software on your machine,
or paid hosting that carries memory between machines.

The new identity replaces the earlier petrol-and-mint design entirely.

- Cloud white: #F7F9FF, the main canvas.
- Ink: #14213D, readable type and the new-session terminal.
- Ultramarine: #3155F5, actions and memory connections.
- Periwinkle: #E8EDFF, supporting surfaces.
- Peach: #FFC7AD, a small accent for remembered decisions.
- White: #FFFFFF, raised working surfaces.

Manrope gives headlines a distinctive, compact rhythm. DM Sans keeps longer
reading relaxed. IBM Plex Mono appears only where the content is code or a
technical sample. The wordmark is text. Every illustration is native HTML,
CSS or SVG; there are no generated assets, customer logos or testimonials.
The visual direction is deliberately light, with a dark product terminal.

The home page opens with one promise, one primary action, and a spatial
memory handoff. Source notes connect to a fresh coding session through
MemIndex. The choreography supports the explanation; it is not a decorative
background. A static composition preserves the message without JavaScript
or with reduced motion. Pause and replay controls let the viewer choose.

The page then explains capture, remember, recall; lets a visitor try three
illustrative semantic searches; distinguishes local and hosted memory;
answers practical questions; and invites a 30-day trial. A payment-project
example is fictional demonstration content, not customer evidence.

Pricing presents Lite ($30/month, 30-day free trial), Pro ($70, 2.5 times
Lite's usage) and Max ($100, 5 times Lite's usage, extra billed at cost).
The existing checkout URLs remain the single source of purchase links in
app/lib/checkout.ts. Exact allowance details stay at checkout. Existing
product facts and policy qualifications are retained; Privacy and Terms
remain explicitly marked as drafts awaiting legal review.

The hosting page shows the same memory reaching different machines. The
self-host page explains the local pieces without inventing install steps.
About tells the story of MemIndex and introduces Michael Ashley at
Imogen Labs. Policy pages use the same typography with a quieter reading
layout. Mobile navigation is keyboard accessible and closes with Escape.

The self-host page offers a release email sign-up in the existing visual
style. `app/lib/waitlist.ts` holds the single `WAITLIST_ENDPOINT`, currently
`/api/waitlist`. With JavaScript the form sends JSON containing `email` and
`source` (`self-host`) and shows an inline success or retry message. Without
JavaScript it makes a normal URL-encoded POST to the same address. The host
must provide that endpoint and accept both content types; this static site
does not store sign-ups itself.

Removed: the previous theme switch, the old narrow multi-scene hero,
repeated feature explanations and the old palette. The new site spends its
motion on the memory handoff and keeps the surrounding reading steady.

The prerendered HTML, route-specific metadata, structured data, robots.txt,
sitemap generation and real 404 behavior are preserved. Build with
`npm run build`; preview the built output with `npm run preview` (localhost
port 4187). No worker or live memory store is involved.

Review evidence for this direction is kept under design-review/studio/.
Earlier round captures in design-review/ show superseded designs. Nothing
is committed or deployed by this task.

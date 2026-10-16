import { Link } from "react-router";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/self-host",
    title: "Run MemIndex yourself, free and open source | MemIndex",
    description:
      "Run MemIndex on your own machine for free. What it needs, what runs, and where your notes are kept. Install steps arrive with the public release.",
  });
}

const PARTS = [
  [
    "Capture",
    "Small hooks",
    "Your agent runs small scripts when a session starts, when you send a message, after each step, and when the session ends.",
  ],
  [
    "Remember",
    "A local worker",
    "A small service on your machine turns what happened into notes and summaries, and answers searches.",
  ],
  [
    "Keep",
    "Your own database",
    "One file on your computer holds every session, note, and summary. Your memory lives with your work.",
  ],
  [
    "Find",
    "Search by meaning",
    "A local index finds the right note even when the words in your search are different from the words you used before.",
  ],
  [
    "See",
    "A local viewer",
    "A web page on your own machine lets you browse every session and every note, so you can see what your agent remembers.",
  ],
];

export default function SelfHost() {
  return (
    <div className="secondary-page selfhost-page">
      <section className="container page-hero secondary-hero">
        <div>
          <p className="eyebrow">Free to run yourself</p>
          <h1 className="display">
            Your machine.
            <br />
            Your memory.
          </h1>
          <p className="lead">
            The whole product, on your computer. Your notes stay there. You choose the model that writes them.
          </p>
          <p>
            The code is not public yet. Until then, the{" "}
            <a className="prose-link" href="https://github.com/thedotmack/claude-mem" rel="noopener">
              original claude-mem runs today
            </a>
            .
          </p>
          <div className="secondary-actions">
            <a className="button button-primary" href="#getting-ready">
              What you'll need
            </a>
            <Link className="text-link" to="/hosting">
              Or let us host it
            </Link>
          </div>
        </div>
        <div className="local-machine">
          <div className="visual-caption">
            <span className="visual-dot" />
            On your machine<span>Illustrative example</span>
          </div>
          <div className="machine-window">
            <div className="machine-window-bar">
              <span />
              <span />
              <span />
              <p>Project memory</p>
            </div>
            <div className="machine-command">
              <span>↳</span> A new session, with a history.
            </div>
            <div className="machine-record">
              <span className="detail-label">Decision</span>
              <p>Keep the webhook check.</p>
              <span>Reason and context saved together.</span>
            </div>
            <div className="machine-record">
              <span className="detail-label">Next step</span>
              <p>Move refund tests off the shared database.</p>
              <span>Ready when the next session starts.</span>
            </div>
            <div className="machine-ready">
              <span className="visual-dot" />
              Memory available to your agent
            </div>
          </div>
          <div className="machine-base">
            <span>Local notes</span>
            <span>Local search</span>
            <span>Local viewer</span>
          </div>
          <p className="machine-exception">
            The model you choose receives the activity it needs to write your notes.
          </p>
        </div>
      </section>
      <section id="getting-ready" className="container section-space readiness-section">
        <div>
          <p className="eyebrow">Coming with the public release</p>
          <h2 className="section-heading">
            A little preparation.
            <br />
            Then back to work.
          </h2>
          <p className="lead">
            Install steps will be here with the public release. Here is what you will need.
          </p>
          <p className="secondary-fine">MemIndex is free under Apache 2.0.</p>
        </div>
        <dl className="requirements-list">
          <div>
            <dt>Your agent</dt>
            <dd>Claude Code or Codex.</dd>
          </div>
          <div>
            <dt>Your runtime</dt>
            <dd>Node.js 20 or newer.</dd>
          </div>
          <div>
            <dt>The supporting tools</dt>
            <dd>Bun and uv. The installer adds them if they are missing.</dd>
          </div>
          <div>
            <dt>Your choice of model</dt>
            <dd>Claude, Gemini, OpenRouter, or any service that works like the OpenAI API.</dd>
          </div>
        </dl>
      </section>
      <section className="secondary-band">
        <div className="container section-space">
          <div className="secondary-section-top">
            <div>
              <p className="eyebrow">Inside your workspace</p>
              <h2 className="section-heading">
                Small parts.
                <br />
                One lasting memory.
              </h2>
            </div>
            <p>
              You keep working with your agent. MemIndex captures the work, keeps the useful parts, and brings
              them back when they matter.
            </p>
          </div>
          <div className="anatomy-list">
            {PARTS.map(([verb, title, body]) => (
              <article key={title}>
                <span>{verb}</span>
                <h3>{title}</h3>
                <p>{body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
      <section className="container section-space ownership-section">
        <p className="eyebrow">Yours to keep</p>
        <h2 className="section-heading">Open code. No expiry date.</h2>
        <div className="ownership-columns">
          <p>
            MemIndex will be released under the Apache 2.0 license. Once it is public, you can read it, change
            it, and run it however you like, for as long as you like, at no cost.
          </p>
          <div>
            <p>
              Prefer to have someone else look after it? Hosting keeps your memory in step across machines,
              with no server for you to maintain.
            </p>
            <div className="secondary-actions">
              <Link className="text-link" to="/hosting">
                How hosting works <span aria-hidden="true">↗</span>
              </Link>
              <Link className="text-link" to="/pricing">
                See pricing
              </Link>
              <Link className="text-link" to="/about">
                Why we built it
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

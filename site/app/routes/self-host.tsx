import { Link } from "react-router";
import { InstallCommand } from "@/components/install-command";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/self-host",
    title: "Install free, open-source agent memory | MemIndex",
    description:
      "Install MemIndex with one command. Free, Apache 2.0 memory for AI agents, with meaning-based search, a local viewer and control over what stays.",
  });
}

const PARTS = [
  [
    "Capture",
    "The useful parts",
    "MemIndex watches your agent work and writes short notes about what changed, what was decided, and what failed.",
  ],
  [
    "Remember",
    "The next session",
    "The right notes come back when you return. Your agent can pick up the thread without asking you to explain the project again.",
  ],
  [
    "Find",
    "Search by meaning",
    "Find the reason behind a line of code from weeks ago, even when the words in your question are different from the original note.",
  ],
  [
    "See",
    "A local viewer",
    "Browse every session and note in your local viewer. See what your agent remembers instead of wondering what it kept.",
  ],
  [
    "Choose",
    "What stays",
    "Use private tags to keep material out of memory. Delete a single note or a whole project whenever you want.",
  ],
];

function LocalMemory() {
  return (
    <div
      className="local-workspace"
      role="img"
      aria-label="A project note about why a webhook check exists, saved for the next session. Your notes, search and memory viewer are on your computer. Illustrative diagram."
    >
      <div className="workspace-label">
        <svg viewBox="0 0 24 20" fill="none" aria-hidden="true">
          <rect x="4" y="2" width="16" height="12" rx="2" />
          <path d="M1 18h22" />
        </svg>
        Your workspace<span>Local by design</span>
      </div>
      <div className="local-note local-note-back" aria-hidden="true">
        <span>Decision saved</span>
        <p>The reason, with the change.</p>
      </div>
      <div className="local-note local-note-front">
        <div>
          <span className="note-category">Project memory</span>
          <span className="note-tab" aria-hidden="true" />
        </div>
        <h3>Keep the webhook check.</h3>
        <p>
          It catches duplicate deliveries before they reach the payment flow.
        </p>
        <div className="local-note-bottom">
          <span className="note-status-dot" />
          Ready for the next session
        </div>
      </div>
      <div className="local-components">
        <span>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <ellipse cx="12" cy="5" rx="7" ry="3" />
            <path d="M5 5v13c0 4 14 4 14 0V5M5 11c0 4 14 4 14 0" />
          </svg>
          Your notes
        </span>
        <span>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="6" />
            <path d="m15 15 6 6" />
          </svg>
          Your search
        </span>
        <span>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M3 9h18M9 9v11" />
          </svg>
          Your viewer
        </span>
      </div>
      <div className="model-boundary">
        <span className="model-boundary-line" aria-hidden="true" />
        <p>
          Ready when you return<span>The right notes, next session</span>
        </p>
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="m12 3 8 5v8l-8 5-8-5V8l8-5ZM4 8l8 5 8-5M12 13v8" />
        </svg>
      </div>
    </div>
  );
}

export default function SelfHost() {
  return (
    <div className="secondary-page selfhost-page">
      <section className="container secondary-hero selfhost-hero">
        <div>
          <p className="eyebrow">Free to run yourself</p>
          <h1 className="display">
            Keep it close.
            <br />
            Keep it yours.
          </h1>
          <p className="lead">
            Free, open-source memory for the agents you already use. Install
            MemIndex with one command and keep the thread between sessions.
          </p>
          <div className="secondary-actions">
            <a className="button button-primary" href="#install">
              Install MemIndex <span aria-hidden="true">↓</span>
            </a>
            <Link className="text-link" to="/hosting">
              Explore hosting
            </Link>
          </div>
          <div id="install" className="selfhost-install">
            <InstallCommand />
          </div>
        </div>
        <LocalMemory />
      </section>

      <section
        className="container section-space readiness-section"
      >
        <div>
          <p className="eyebrow">Make yourself at home</p>
          <h2 className="section-heading">
            A small setup.
            <br />A longer memory.
          </h2>
          <p className="secondary-copy">
            Start with the agent you use every day. The wiki explains setup,
            search, private tags, and every part of running MemIndex yourself.
          </p>
          <span className="license-stamp">Free under Apache 2.0</span>
          <div className="secondary-actions">
            <a className="text-link" href="https://wiki.memindex.ai">
              Read the Docs
            </a>
            <Link className="text-link" to="/integrations">
              Find your agent
            </Link>
          </div>
        </div>
        <dl className="requirements-list">
          <div>
            <dt>Your agent</dt>
            <dd>Claude Code, Codex, Cursor, Hermes Agent, and more.</dd>
          </div>
          <div>
            <dt>Your memory</dt>
            <dd>Short notes on changes, decisions, and failed approaches.</dd>
          </div>
          <div>
            <dt>Your view</dt>
            <dd>Every session and note, available in your local viewer.</dd>
          </div>
          <div>
            <dt>Your control</dt>
            <dd>
              Keep material private with tags. Delete any note or project.
            </dd>
          </div>
        </dl>
      </section>

      <section className="selfhost-anatomy">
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
              Keep working with your agent. MemIndex keeps the useful parts,
              ready for the next conversation.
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
        <div className="ownership-heading">
          <p className="eyebrow">Yours to keep</p>
          <h2 className="section-heading">
            Open code.
            <br />
            No expiry date.
          </h2>
        </div>
        <div className="ownership-columns">
          <p>
            MemIndex is free and open source under Apache 2.0. Read the code,
            change it, and run it for as long as you like. You decide what
            your agent remembers. Private tags keep material out, and you can
            delete a note or a whole project at any time.
          </p>
          <div>
            <p>
              Want your memory wherever you work? Hosting writes your notes
              on our server and keeps your machines in step within about a
              minute. Search from any MCP client with one private link, and
              give Claude Cowork the same memory as your coding agents.
            </p>
            <div className="secondary-actions">
              <Link className="button button-secondary" to="/hosting">
                Let us look after it <span aria-hidden="true">↗</span>
              </Link>
              <Link className="text-link" to="/about">
                Why we built MemIndex
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

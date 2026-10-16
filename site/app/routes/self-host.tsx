import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";
import { pageMeta } from "@/lib/seo";
import { WAITLIST_ENDPOINT } from "@/lib/waitlist";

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
    "Small scripts follow your agent’s session: when you start, send a message, finish a step, and leave.",
  ],
  [
    "Remember",
    "A local worker",
    "A small service turns the work into notes and summaries, and brings them back when your agent needs them.",
  ],
  [
    "Keep",
    "Your own database",
    "One file on your computer holds your sessions, notes, and summaries. Your memory lives with your work.",
  ],
  [
    "Find",
    "Search by meaning",
    "A local index finds the right note even when the words in your question are different from the words you used before.",
  ],
  [
    "See",
    "A local viewer",
    "Browse sessions and notes in your browser, on your own machine. See exactly what your agent remembers.",
  ],
];

function ReleaseSignup() {
  const [status, setStatus] = useState<"idle" | "sending" | "success" | "error">("idle");
  const submitting = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const data = new FormData(event.currentTarget);
    submitting.current = true;
    setStatus("sending");
    try {
      const response = await fetch(WAITLIST_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: String(data.get("email") ?? "").trim(),
          source: data.get("source"),
        }),
      });
      if (!response.ok) throw new Error("Release signup failed");
      setStatus("success");
    } catch {
      setStatus("error");
    } finally {
      submitting.current = false;
    }
  }

  return (
    <section className="release-signup" aria-labelledby="release-heading">
      <h2 id="release-heading">Get the release</h2>
      <p className="secondary-fine">
        We’ll email you when MemIndex’s code and install steps are ready.
      </p>
      <form action={WAITLIST_ENDPOINT} method="post" onSubmit={submit} aria-busy={status === "sending"}>
        <input type="hidden" name="source" value="self-host" />
        <div className="release-signup-fields">
          <label htmlFor="release-email">
            Email address
            <input
              id="release-email"
              type="email"
              name="email"
              autoComplete="email"
              required
              maxLength={254}
              disabled={status === "sending" || status === "success"}
              aria-describedby="release-status"
            />
          </label>
          <button className="button button-primary" type="submit" disabled={status === "sending" || status === "success"}>
            {status === "sending" ? "Sending…" : status === "success" ? "You’re on the list" : "Get the release"}
          </button>
        </div>
        <p id="release-status" className="secondary-fine" role={status === "error" ? "alert" : "status"}>
          {status === "success"
            ? "You’re on the list. We’ll email you when MemIndex is ready."
            : status === "error"
              ? "We couldn’t save your email. Please try again."
              : ""}
        </p>
      </form>
    </section>
  );
}

function LocalMemory() {
  return (
    <div
      className="local-workspace"
      role="img"
      aria-label="Your notes, search and memory viewer stay on your computer. Your chosen model receives the activity needed to write notes. Illustrative diagram."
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
          Your chosen model<span>Receives activity to write the notes</span>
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
            Your notes, your machine, your choice of model. The whole MemIndex
            experience, with you in the driving seat.
          </p>
          <div className="secondary-actions">
            <a className="button button-primary" href="#getting-ready">
              Get ready to self-host <span aria-hidden="true">↓</span>
            </a>
            <Link className="text-link" to="/hosting">
              Explore hosting
            </Link>
          </div>
          <ReleaseSignup />
        </div>
        <LocalMemory />
      </section>

      <section
        id="getting-ready"
        className="container section-space readiness-section"
      >
        <div>
          <p className="eyebrow">Before you begin</p>
          <h2 className="section-heading">
            A small setup.
            <br />A longer memory.
          </h2>
          <p className="secondary-copy">
            Installation instructions will be here with the public release.
            Here’s what you’ll need to make yourself at home.
          </p>
          <span className="license-stamp">Free under Apache 2.0</span>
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
            <dd>Bun and uv. The installer adds them if they’re missing.</dd>
          </div>
          <div>
            <dt>Your choice of model</dt>
            <dd>
              Claude, Gemini, OpenRouter, or a service compatible with the
              OpenAI API.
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
            MemIndex will be released under Apache 2.0. Once the code is public,
            you can read it, change it, and run it for as long as you like, at
            no cost. Choose where it runs, which model writes your notes, and
            what your agent remembers. Your memory stays in your hands.
          </p>
          <div>
            <p>
              Prefer to have someone else look after it? Hosting keeps your
              memory in step across your machines, with no server for you to
              maintain. The software stays free. Hosting is the part you pay
              for.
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

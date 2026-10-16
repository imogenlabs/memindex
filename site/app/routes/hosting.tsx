import { Link } from "react-router";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/hosting",
    title: "Hosted memory for your coding agents | MemIndex",
    description:
      "Let us run MemIndex for you: notes written on our server, kept in step across your machines, and searchable from your coding tools.",
  });
}

const BENEFITS = [
  {
    title: "The notes write themselves.",
    body: "Your agent sends what it did to our server. A model we choose and test writes the notes there, through OpenRouter, so that work does not happen on your machine.",
  },
  {
    title: "Change machines. Keep your place.",
    body: "Work on your laptop, then on your desktop. Notes written on one show up on the other within about a minute.",
  },
  {
    title: "One memory. More ways in.",
    body: "Search your memory through MCP (the standard Claude Code and Codex use to connect tools). Add your private link to a compatible tool to give it the same context.",
  },
];

export default function Hosting() {
  return (
    <div className="secondary-page hosting-page">
      <section className="container page-hero secondary-hero">
        <div>
          <p className="eyebrow">MemIndex hosting</p>
          <h1 className="display">
            We run the server.
            <br />
            You keep coding.
          </h1>
          <p className="lead">
            Pick up where you left off, on every machine.
          </p>
          <div className="secondary-actions">
            <Link className="button button-primary" to="/pricing">
              See pricing
            </Link>
          </div>
        </div>
        <div
          className="memory-network"
          aria-label="Illustration of a laptop and desktop sharing private hosted memory"
        >
          <div className="visual-caption">
            <span className="visual-dot" />
            Your connected workspace<span>Illustrative example</span>
          </div>
          <div className="network-endpoints">
            <div>
              <svg viewBox="0 0 48 40" aria-hidden="true">
                <rect x="7" y="4" width="34" height="25" rx="3" />
                <path d="M2 34h44M18 34h12" />
              </svg>
              <strong>Laptop</strong>
              <span>Claude Code</span>
            </div>
            <div>
              <svg viewBox="0 0 48 40" aria-hidden="true">
                <rect x="4" y="2" width="40" height="27" rx="3" />
                <path d="M24 29v8M14 37h20" />
              </svg>
              <strong>Desktop</strong>
              <span>Codex</span>
            </div>
          </div>
          <div className="network-lines" aria-hidden="true" />
          <div className="network-memory">
            <svg className="network-symbol" viewBox="0 0 28 28" aria-hidden="true">
              <path d="M5 5h18v19H5zM9 2v6M14 2v6M19 2v6M9 13h10M9 17h7" />
            </svg>
            <div>
              <strong>Your project memory</strong>
              <span>Decisions, fixes, and what comes next</span>
            </div>
            <span className="network-lock" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <rect x="5" y="10" width="14" height="11" rx="2" />
                <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
              </svg>
            </span>
          </div>
          <div className="network-note">
            <span>Remembered decision</span>
            <p>Keep the direct refund path. Moving refunds to a queue made the tests too slow.</p>
            <div>
              <span className="visual-dot" />
              Available across your machines
            </div>
          </div>
          <p className="network-footer">Your account. Your notes. Your private connection.</p>
        </div>
      </section>
      <section className="secondary-band">
        <div className="container secondary-benefits">
          {BENEFITS.map((item) => (
            <article key={item.title}>
              <h2>{item.title}</h2>
              <p>{item.body}</p>
            </article>
          ))}
        </div>
      </section>
      <section className="container section-space secondary-security">
        <div className="secondary-sticky-heading">
          <p className="eyebrow">A private place for your work</p>
          <h2 className="section-heading">
            Your notes belong
            <br />
            to you.
          </h2>
          <p className="lead">
            Your memory is about your code. Keeping it apart from everyone else's is checked, not assumed.
          </p>
          <Link className="text-link" to="/privacy">
            Read the draft privacy policy <span aria-hidden="true">↗</span>
          </Link>
        </div>
        <div className="security-details">
          <article>
            <span className="detail-label">Account access</span>
            <h3>Your key opens only your memory.</h3>
            <p>
              Every request carries your key. A key belongs to one account, and the server only answers with
              that account's data. Automated tests check that customers cannot access each other's data on
              every change.
            </p>
          </article>
          <article>
            <span className="detail-label">Control</span>
            <h3>Keep what matters. Remove what doesn't.</h3>
            <p>
              You choose whether to connect your agent to hosting. Nothing is sent to us unless you turn it
              on. You can delete a single note, or everything for a project, whenever you want.
            </p>
          </article>
          <article>
            <span className="detail-label">Care and continuity</span>
            <h3>Looked after, behind the scenes.</h3>
            <p>
              The server runs on Amazon Web Services and is backed up every night. Keys are stored as a
              one-way fingerprint; you see the full key once. Remove a key and it stops working straight away.
            </p>
          </article>
        </div>
      </section>
      <section className="container secondary-callout">
        <div>
          <p className="eyebrow">Choose how you run it</p>
          <h2 className="section-heading">
            Same memory.
            <br />
            Less to look after.
          </h2>
        </div>
        <div>
          <p>
            Hosting starts with Lite at $30 a month, including a 30-day free trial. Pro is $70 and Max is
            $100 a month.
          </p>
          <p>You get an email with your key and one line to connect Claude Code or Codex.</p>
          <div className="secondary-actions">
            <Link className="button button-primary" to="/pricing">
              See pricing
            </Link>
            <Link className="text-link" to="/self-host">
              Prefer to run it yourself?
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

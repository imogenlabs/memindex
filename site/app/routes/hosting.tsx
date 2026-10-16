import { Link } from "react-router";
import { CHECKOUT } from "@/lib/checkout";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/hosting",
    title: "Hosted memory for your coding agents | MemIndex",
    description:
      "Let us run MemIndex for you: notes written on our server, kept in step across your machines, and searchable from your coding tools.",
  });
}

function HostedMemory() {
  return (
    <div
      className="host-network"
      role="img"
      aria-label="Your laptop, desktop and MCP clients connect to one private MemIndex memory. Illustrative diagram."
    >
      <div className="host-orbit host-orbit-outer" aria-hidden="true" />
      <div className="host-orbit host-orbit-inner" aria-hidden="true" />
      <svg
        className="host-connections"
        viewBox="0 0 520 450"
        fill="none"
        aria-hidden="true"
      >
        <path d="M121 105C121 165 260 145 260 220M399 105C399 165 260 145 260 220M260 220V355" />
        <path
          className="host-flow"
          d="M121 105C121 165 260 145 260 220M399 105C399 165 260 145 260 220M260 220V355"
        />
      </svg>
      <div className="host-device host-laptop">
        <svg viewBox="0 0 48 36" fill="none" aria-hidden="true">
          <rect x="8" y="3" width="32" height="23" rx="3" />
          <path d="M2 31h44l-3 3H5l-3-3Z" />
        </svg>
        <span>Your laptop</span>
        <strong>Claude Code</strong>
      </div>
      <div className="host-device host-desktop">
        <svg viewBox="0 0 48 36" fill="none" aria-hidden="true">
          <rect x="4" y="2" width="40" height="25" rx="3" />
          <path d="M24 27v7M15 34h18" />
        </svg>
        <span>Your desktop</span>
        <strong>Codex</strong>
      </div>
      <div className="host-core">
        <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path d="M8 4h16v24H8V4ZM13 9h6m-6 6h6m-6 6h6" />
          <path d="M4 8h4m-4 8h4m-4 8h4m16-16h4m-4 8h4m-4 8h4" />
        </svg>
        <strong>MemIndex</strong>
        <span>Your shared memory</span>
      </div>
      <div className="host-device host-mcp">
        <span className="mcp-glyph" aria-hidden="true">
          ↗
        </span>
        <div>
          <span>Any compatible tool</span>
          <strong>Search through MCP</strong>
        </div>
      </div>
      <p className="diagram-caption">
        One private memory. Wherever work happens.
      </p>
    </div>
  );
}

export default function Hosting() {
  return (
    <div className="secondary-page hosting-page">
      <section className="container secondary-hero hosting-hero">
        <div>
          <p className="eyebrow">MemIndex hosting</p>
          <h1 className="display">
            Your memory.
            <br />
            Every machine.
          </h1>
          <p className="lead">
            The work you did on your laptop is ready when you sit down at your
            desktop. We keep the memory running. You keep moving.
          </p>
          <div className="secondary-actions">
            <a className="button button-primary" href={CHECKOUT.lite}>
              Start your 30-day trial <span aria-hidden="true">↗</span>
            </a>
            <Link className="text-link" to="/pricing">
              See all plans
            </Link>
          </div>
          <p className="secondary-fine">Lite is $30/month after your trial.</p>
        </div>
        <HostedMemory />
      </section>

      <section className="container hosted-story">
        <div className="story-opening">
          <p className="eyebrow">Less setup. More continuity.</p>
          <h2 className="section-heading">
            A second machine
            <br />
            shouldn’t mean
            <br />
            starting over.
          </h2>
        </div>
        <div className="hosting-benefits">
          <article>
            <span className="benefit-icon" aria-hidden="true">
              ↻
            </span>
            <div>
              <h3>Change machines. Keep your place.</h3>
              <p>
                Notes written on one machine show up on the other within about a
                minute. Decisions, failed approaches, and next steps travel with
                you.
              </p>
            </div>
          </article>
          <article>
            <span className="benefit-icon" aria-hidden="true">
              ✎
            </span>
            <div>
              <h3>The notes write themselves.</h3>
              <p>
                Your agent sends its activity to our server. A model writes the
                useful parts into notes, through OpenRouter. We choose and test
                the model; the final choice is still being decided.
              </p>
            </div>
          </article>
          <article>
            <span className="benefit-icon" aria-hidden="true">
              ⌕
            </span>
            <div>
              <h3>Ask from wherever you work.</h3>
              <p>
                Add your private connection to a compatible MCP client and
                search by meaning. Find the reason for a decision, even if you
                don’t remember the words you used.
              </p>
            </div>
          </article>
        </div>
      </section>

      <section className="privacy-section">
        <div className="container section-space secondary-security">
          <div>
            <span className="privacy-seal" aria-hidden="true">
              <svg viewBox="0 0 32 32" fill="none">
                <path d="M16 3 27 7v8c0 7-11 14-11 14S5 22 5 15V7l11-4Z" />
                <path d="m11 16 3 3 7-7" />
              </svg>
            </span>
            <p className="eyebrow">A private place for your work</p>
            <h2 className="section-heading">
              Your memory.
              <br />
              On your terms.
            </h2>
            <p className="secondary-copy">
              Your notes are about your code. Keeping them apart from everyone
              else’s is checked, not assumed.
            </p>
            <Link className="text-link" to="/privacy">
              Read the draft privacy policy <span aria-hidden="true">↗</span>
            </Link>
          </div>
          <div className="security-details">
            <article>
              <h3>One account. Your own key.</h3>
              <p>
                Every request carries a key that belongs to one account. The
                server only answers with that account’s data. Automated tests
                check customer isolation on every server change.
              </p>
            </article>
            <article>
              <h3>You decide what stays.</h3>
              <p>
                Nothing is sent to hosting unless you connect it. Delete a
                single note, or everything for a project, whenever you want.
              </p>
            </article>
            <article>
              <h3>Looked after behind the scenes.</h3>
              <p>
                Hosting runs on Amazon Web Services, with nightly backups. Keys
                are stored as one-way fingerprints. You see the full key once,
                and removing it stops access straight away.
              </p>
            </article>
          </div>
        </div>
      </section>

      <section className="container section-space">
        <div className="secondary-callout">
          <div>
            <p className="eyebrow">A little less to look after</p>
            <h2 className="section-heading">
              Make yourself
              <br />
              at home.
            </h2>
          </div>
          <div>
            <p>
              Start with 30 days free on Lite. You’ll get an email with your key
              and one line to connect Claude Code or Codex.
            </p>
            <p>
              Need more room? Pro is $70/month with 2.5× Lite’s usage. Max is
              $100/month with 5×, and extra usage billed at cost.
            </p>
            <div className="secondary-actions">
              <Link className="button button-primary" to="/pricing">
                Find your plan <span aria-hidden="true">↗</span>
              </Link>
              <Link className="text-link" to="/self-host">
                Or run it yourself
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

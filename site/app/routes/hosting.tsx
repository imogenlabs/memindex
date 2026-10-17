import { Link } from "react-router";
import { CHECKOUT } from "@/lib/checkout";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/hosting",
    title: "One memory across your machines | MemIndex hosting",
    description:
      "One memory for your coding agents and Claude Cowork. Notes written for you, memory across machines, MCP search and nightly backups. Try Lite free for 30 days.",
  });
}

function HostedMemory() {
  return (
    <div
      className="host-network"
      role="img"
      aria-label="Claude Code on your laptop, Codex on your desktop, Claude Cowork and MCP clients share one private MemIndex memory."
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
          <span>Claude Cowork + MCP</span>
          <strong>The same memory</strong>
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
            From your coding agents to Claude Cowork, your work has one memory.
            We write the notes and keep your machines in step. You keep moving.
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
                Your memory stays in step across your machines within about a
                minute. Decisions, failed approaches, and the reasons behind
                your code travel with you.
              </p>
            </div>
          </article>
          <article>
            <span className="benefit-icon" aria-hidden="true">
              ✎
            </span>
            <div>
              <h3>Notes you can build on.</h3>
              <p>
                We write your notes on our server, with a model chosen and
                tested for accuracy. False notes become false memories, so
                accuracy comes first. You get the useful history without
                running the note-writing yourself.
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
                One private link lets any MCP client search your memory by
                meaning. Claude Cowork gets the same memory as your coding
                agents. Find why a decision was made weeks ago, even when you
                don’t remember the words. See the{" "}
                <Link className="text-link" to="/integrations">
                  agents you can connect
                </Link>
                .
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
              Read our privacy policy <span aria-hidden="true">↗</span>
            </Link>
          </div>
          <div className="security-details">
            <article>
              <h3>Your memory stays yours.</h3>
              <p>
                Each customer’s data is kept apart. Tests check that separation
                on every change, so privacy is part of the service we maintain.
              </p>
            </article>
            <article>
              <h3>You decide what stays.</h3>
              <p>
                Use private tags to keep things out of memory. Delete a single
                note, or a whole project, whenever you want.
              </p>
            </article>
            <article>
              <h3>Looked after behind the scenes.</h3>
              <p>
                We run hosted note-writing and take nightly backups. Your
                memory has a home you don’t have to look after, ready for the
                next session and the next machine.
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
              and one line to connect. Our{" "}
              <a className="text-link" href="https://wiki.memindex.ai">
                Docs
              </a>{" "}
              explain every part.
            </p>
            <p>
              Need more room? Pro is $70/month with 2.5× Lite’s usage. Max is
              $100/month with 5×, and extra usage billed at cost. Lite and Pro
              pause hosted note-writing when the month’s usage is used, with no
              surprise charges.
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

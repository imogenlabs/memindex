import { Link } from "react-router";

import { Arrow, MemorySearch } from "@/components/product-visuals";
import { HeroAnimation } from "@/components/hero-animation";
import { CHECKOUT } from "@/lib/checkout";
import { SITE_URL, pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/",
    title: "MemIndex: memory for AI coding agents",
    description:
      "Your agent finds the reason behind code from weeks ago. MemIndex saves decisions and fixes for Claude Code and Codex, and searches them by meaning.",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: "MemIndex",
        url: `${SITE_URL}/`,
        applicationCategory: "DeveloperApplication",
        description:
          "Persistent memory for AI coding agents. MemIndex saves short notes about each session and brings the right ones back at the start of the next one.",
        license: "https://www.apache.org/licenses/LICENSE-2.0",
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      },
      {
        "@context": "https://schema.org",
        "@type": "Organization",
        name: "MemIndex",
        url: `${SITE_URL}/`,
      },
    ],
  });
}

const STEPS = [
  {
    title: "You work.",
    body: "Code with Claude Code or Codex as usual. MemIndex follows the work as it happens.",
    label: "Capture",
    icon: "⌘",
  },
  {
    title: "It remembers.",
    body: "The important parts become short notes: what changed, what you decided, and what didn’t work.",
    label: "Remember",
    icon: "≋",
  },
  {
    title: "You move forward.",
    body: "Start a fresh session with the right context. Your agent can search further back whenever it needs to.",
    label: "Recall",
    icon: "↗",
  },
];

export default function Home() {
  return (
    <>
      <section className="home-hero">
        <div className="container">
          <div className="hero-copy">
            <p className="hero-badge">
              <span aria-hidden="true" />
              Memory for Claude Code &amp; Codex
            </p>
            <h1>
              Never start
              <br />
              from zero again.
            </h1>
            <p className="lead">
              Give your coding agent a lasting memory. Decisions, discoveries,
              and fixes, ready for the next session.
            </p>
            <div className="button-row">
              <a href={CHECKOUT.lite} className="button button-primary">
                Start free trial <Arrow />
              </a>
              <a href="#how-it-works" className="button button-secondary">
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path d="m7 5 7 5-7 5V5Z" fill="currentColor" />
                </svg>
                See how it works
              </a>
            </div>
            <p className="hero-release">
              30 days free. Then $30/month on Lite.
            </p>
          </div>
          <div id="how-it-works">
            <HeroAnimation />
          </div>
          <div className="hero-compatible">
            <p>A continuing conversation, with the tools you already use.</p>
            <div>
              <span>Claude Code</span>
              <span>Codex</span>
              <span>Any MCP client</span>
            </div>
          </div>
        </div>
      </section>

      <section className="container context-section section-space">
        <div className="section-intro-row">
          <h2 className="section-heading">
            The code is there.
            <br />
            The context should be, too.
          </h2>
          <p className="lead">
            A new session shouldn’t mean explaining your project all over again.
            Give your agent the history that makes its next move a better one.
          </p>
        </div>
        <ol className="process-grid">
          {STEPS.map((step, i) => (
            <li key={step.title}>
              <div className="process-illustration" aria-hidden="true">
                <span className={"process-glyph glyph-" + i}>{step.icon}</span>
                <span className="process-trail" />
                <span className="process-output">
                  {
                    [
                      "Working on payments",
                      "Decision saved",
                      "Context restored",
                    ][i]
                  }
                </span>
              </div>
              <div className="process-step">
                <span>{i + 1}</span>
                {step.label}
              </div>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="search-section">
        <div className="container search-layout">
          <div className="search-copy">
            <p className="eyebrow">Remember the why</p>
            <h2 className="section-heading">
              Find the thought
              <br />
              behind the code.
            </h2>
            <p className="lead">
              “Why did we drop the refund queue?” Your agent can ask its memory
              just like that.
            </p>
            <p>
              MemIndex searches by meaning, so it finds the decision even when
              the words are different. The reason from three weeks ago becomes
              the context for what you do next.
            </p>
            <div className="search-caption">
              <span aria-hidden="true">↳</span>Less archaeology. More building.
            </div>
          </div>
          <MemorySearch />
        </div>
      </section>

      <section className="container section-space ownership-section">
        <div className="section-intro-row">
          <h2 className="section-heading">
            Your memory.
            <br />
            Your kind of setup.
          </h2>
          <p className="lead">
            The software is free. Hosting is the part you pay for. Choose how
            much you want to look after.
          </p>
        </div>
        <div className="ownership-grid">
          <article className="ownership-local">
            <div className="ownership-topline">
              <span>Self-hosted</span>
              <span>Free, forever</span>
            </div>
            <div className="local-sketch" aria-hidden="true">
              <div className="sketch-window">
                <div>
                  <i />
                  <i />
                  <i />
                </div>
                <span>your-project / memory</span>
                <p>
                  Decisions.
                  <br />
                  Discoveries.
                  <br />
                  Everything you learned.
                </p>
                <small>Saved on your machine.</small>
              </div>
              <span className="sketch-license">Apache 2.0</span>
            </div>
            <h3>
              Make yourself
              <br />
              at home.
            </h3>
            <p>
              Run MemIndex on your own machine. Your sessions, notes, and
              summaries stay there. You choose the model that writes them.
            </p>
            <Link to="/self-host" className="ownership-link">
              Explore self-hosting <Arrow />
            </Link>
          </article>
          <article className="ownership-hosted">
            <div className="ownership-topline">
              <span>Hosted by us</span>
              <span>From $30/month</span>
            </div>
            <div className="cloud-sketch" aria-hidden="true">
              <span className="sketch-device">Your laptop</span>
              <span className="sketch-connection" />
              <span className="sketch-hub">
                One
                <br />
                memory.
              </span>
              <span className="sketch-connection" />
              <span className="sketch-device">Your desktop</span>
            </div>
            <h3>
              Take your context
              <br />
              everywhere.
            </h3>
            <p>
              We run MemIndex for you. Notes sync across your machines, and any
              MCP client can search them through your private connection.
            </p>
            <Link to="/hosting" className="ownership-link">
              Explore hosting <Arrow />
            </Link>
          </article>
        </div>
      </section>

      <section className="container home-questions">
        <div>
          <p className="eyebrow">Good questions</p>
          <h2 className="section-heading">
            A little more
            <br />
            context.
          </h2>
          <a href="mailto:hello@memindex.ai" className="text-link">
            Ask us anything
          </a>
        </div>
        <div className="faq-list">
          <details>
            <summary>
              What does MemIndex actually remember?
              <span aria-hidden="true">+</span>
            </summary>
            <p>
              Short notes about the work: decisions, discoveries, fixes, and
              things that didn’t work. Each session also gets a summary. A
              viewer on your machine lets you browse what your agent remembers.
            </p>
          </details>
          <details>
            <summary>
              Does it work with my coding agent?
              <span aria-hidden="true">+</span>
            </summary>
            <p>
              MemIndex captures work from Claude Code and Codex. With hosting,
              your memory is also searchable from any MCP client. MCP is the
              standard these tools use to connect to outside services.
            </p>
          </details>
          <details>
            <summary>
              What’s free, and what do I pay for?
              <span aria-hidden="true">+</span>
            </summary>
            <p>
              The software is free under Apache 2.0. Code and installation steps
              arrive with the public release. Hosting is optional: Lite is
              $30/month with a 30-day free trial.{" "}
              <Link to="/pricing" className="text-link">
                Compare all plans.
              </Link>
            </p>
          </details>
          <details>
            <summary>
              Where does my data go?<span aria-hidden="true">+</span>
            </summary>
            <p>
              Self-hosted notes live on your computer. Your chosen model
              receives the activity it needs to write them. With hosting, notes
              live on our server, separate from other customers. Read the{" "}
              <Link to="/privacy" className="text-link">
                draft privacy policy.
              </Link>
            </p>
          </details>
        </div>
      </section>

      <section className="container home-cta">
        <div className="cta-orbit" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div>
          <p>You’ve already done the thinking.</p>
          <h2>Keep the momentum.</h2>
          <p>Give your next session a head start.</p>
          <a href={CHECKOUT.lite} className="button">
            Start free trial <Arrow />
          </a>
          <small>30 days free. Then $30/month on Lite.</small>
        </div>
      </section>
    </>
  );
}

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
    title: "Work as you always do.",
    body: "Keep talking to Claude Code or Codex. MemIndex follows the files your agent reads, the commands it runs, and the changes it makes.",
    label: "During the session",
  },
  {
    title: "Keep what matters.",
    body: "The work becomes short, plain notes: what changed, what you decided, and what did not work. Each session ends with a summary.",
    label: "As the work happens",
  },
  {
    title: "Start with the context.",
    body: "Your next session in that project begins with the notes that matter. Your agent can search further back whenever it needs to.",
    label: "When you come back",
  },
];

export default function Home() {
  return (
    <>
      <section className="home-hero">
        <div className="container hero-grid">
          <div className="hero-copy">
            <p className="eyebrow">Memory for Claude Code and Codex</p>
            <h1 className="display">
              Good work
              <br />
              shouldn’t
              <br />
              start over.
            </h1>
            <p className="lead">
              The fix you made three weeks ago. The reason you ruled something out. MemIndex helps your coding
              agent find both, without you explaining them again.
            </p>
            <div className="button-row">
              <a href={CHECKOUT.lite} className="button button-primary">
                Start free trial <Arrow />
              </a>
              <a href="#how-it-works" className="button button-secondary">
                See how it works
              </a>
            </div>
            <p className="hero-release">Free to run yourself. Hosting from $30 a month. 30&nbsp;days free.</p>
          </div>
          <HeroAnimation />
        </div>
      </section>

      <section className="search-section" id="how-it-works">
        <div className="container search-layout">
          <div>
            <p className="eyebrow">Search the reasoning</p>
            <h2 className="section-heading">
              The reason behind
              <br />
              the line of code.
            </h2>
            <p className="lead">
              Ask why the refund queue disappeared. MemIndex finds the decision from weeks ago, even if the
              note says “keep the direct path.” It searches by meaning, so your agent gets the reason
              without you remembering the exact words.
            </p>
            <p className="search-explainer">
              Your agent reads the matching notes and their context. You carry on with the work, instead of
              reconstructing an old conversation.
            </p>
          </div>
          <MemorySearch />
        </div>
      </section>

      <section className="container section-space">
        <div className="section-intro-row">
          <h2 className="section-heading">
            How a decision
            <br />
            becomes a memory.
          </h2>
          <p className="lead">
            MemIndex records the work as it happens, then brings the relevant notes into the conversation
            when your agent needs them.
          </p>
        </div>
        <ol className="process-grid">
          {STEPS.map((step, i) => (
            <li key={step.title}>
              <div className="process-step">
                <span>{String(i + 1).padStart(2, "0")}</span>
                <span>{step.label}</span>
              </div>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <div className="container continuity-strip">
        <p>
          Same project.
          <br />
          <strong>A continuing conversation.</strong>
        </p>
        <div>
          <span>Claude Code</span>
          <span className="continuity-line" aria-hidden="true" />
          <span className="continuity-memory">MemIndex</span>
          <span className="continuity-line" aria-hidden="true" />
          <span>Codex</span>
        </div>
      </div>

      <section className="container section-space ownership-section">
        <div className="section-intro-row">
          <h2 className="section-heading">
            Choose who looks
            <br />
            after your notes.
          </h2>
          <p className="lead">
            One product, two ways to look after it. Keep everything on your machine, or let us take care of
            hosting.
          </p>
        </div>
        <div className="ownership-grid">
          <article className="ownership-local">
            <span className="ownership-label">On your machine</span>
            <div className="hosting-visual" aria-hidden="true">
              <span className="hosting-node">agent</span>
              <span className="hosted-wire" />
              <span className="hosting-center">memory</span>
              <span className="hosted-wire" />
              <span className="hosting-node">on disk</span>
            </div>
            <h3>
              Local by choice.
              <br />
              Free by design.
            </h3>
            <p>
              Your sessions, notes, and summaries live on your computer. Choose the model that writes them.
              Nothing else is sent anywhere unless you turn it on.
            </p>
            <p className="ownership-license">
              Apache 2.0. Code arrives with the public release.
            </p>
            <Link to="/self-host" className="text-link">
              Explore self-hosting
            </Link>
          </article>
          <article className="ownership-hosted">
            <span className="ownership-label">Looked after by us</span>
            <div className="hosting-visual" aria-hidden="true">
              <span className="hosting-node">laptop</span>
              <span className="hosted-wire" />
              <span className="hosting-center">memory</span>
              <span className="hosted-wire" />
              <span className="hosting-node">desktop</span>
            </div>
            <h3>
              Same context.
              <br />
              Every machine.
            </h3>
            <p>
              We write your notes on our server and keep them in step across your machines. Search that memory
              through your private link from any MCP client (the standard Claude Code and Codex use to connect
              tools).
            </p>
            <p className="ownership-license">
              From $30 a month. Lite includes 30 days free.
            </p>
            <Link to="/hosting" className="text-link">
              Explore hosting
            </Link>
          </article>
        </div>
      </section>

      <section className="container home-questions">
        <div>
          <h2 className="section-heading">The practical details.</h2>
          <Link to="/about" className="text-link">
            Why we built it
          </Link>
        </div>
        <div className="faq-list">
          <details>
            <summary>
              What does MemIndex remember?<span aria-hidden="true">+</span>
            </summary>
            <p>
              Short notes about the work: decisions, discoveries, fixes, and things that did not work. Each
              session also gets a summary. A viewer on your own machine shows every session and note, so you
              can see what your agent knows.
            </p>
          </details>
          <details>
            <summary>
              Is the software free?<span aria-hidden="true">+</span>
            </summary>
            <p>
              Yes. MemIndex is free under the Apache 2.0 license. The code and install steps arrive with the
              public release. Hosting is optional; see{" "}
              <Link to="/pricing" className="text-link">
                the plans and prices
              </Link>
              .
            </p>
          </details>
          <details>
            <summary>
              Where do my notes live?<span aria-hidden="true">+</span>
            </summary>
            <p>
              Self-hosted notes live on your computer. Your chosen model sees the activity it needs to write
              them. With hosting, notes are stored on our server and kept apart from other customers. Read the{" "}
              <Link to="/privacy" className="text-link">
                draft privacy policy
              </Link>
              .
            </p>
          </details>
        </div>
      </section>

      <section className="container home-cta">
        <div>
          <p>Let your agent find the reason.</p>
          <h2>
            You solved it once.
            <br />
            Build from there.
          </h2>
        </div>
        <div>
          <p>
            Try hosted memory for 30 days.
            <br />
            Then $30 a month on Lite.
          </p>
          <a href={CHECKOUT.lite} className="button">
            Start free trial <Arrow />
          </a>
        </div>
      </section>
    </>
  );
}

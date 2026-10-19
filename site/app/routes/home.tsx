import { Link } from "react-router";

import { Arrow, MemorySearch } from "@/components/product-visuals";
import { EpisodeVideo } from "@/components/episode-video";
import { InstallCommand } from "@/components/install-command";
import { CHECKOUT } from "@/lib/checkout";
import { AGENTS } from "@/lib/integrations";
import { AgentName } from "@/components/agent-name";
import { PILOT, videoObject } from "@/lib/episodes";
import { MEMORY_STEPS } from "@/lib/memory-steps";
import { SITE_URL, pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/",
    title: "MemIndex: a lasting memory for your AI agents",
    description:
      "Keep the context behind your work. Free, open source memory for AI agents, with hosting that brings your memory to every machine and Claude Cowork.",
    jsonLd: [
      videoObject(PILOT),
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

export default function Home() {
  return (
    <>
      <section className="home-hero">
        <div className="container">
          <div className="hero-copy">
            <p className="hero-badge">
              <span aria-hidden="true" />
              A lasting memory for your AI agents
            </p>
            <h1>
              Never start
              <br />
              from zero again.
            </h1>
            <p className="lead">
              Your agent’s next session starts with what you already learned.
              Keep the decisions, discoveries, and fixes that move your work forward.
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
          <figure id="how-it-works" className="home-pilot">
            <figcaption>
              <p>MemIndex in under a minute</p>
              <h2>Meet Tock and Nib.</h2>
            </figcaption>
            <EpisodeVideo episode={PILOT} priority />
            <p className="pilot-caption">A brilliant builder. A little owl. One tiny page.</p>
            <Link to="/how-it-works" className="text-link">Read and watch their story</Link>
          </figure>
          <div className="launch-compatible">
            <p>A continuing conversation, with the tools you already use.</p>
            <div className="launch-agents" aria-label="Supported agents">
              {AGENTS.map((agent) => <span className="agent-chip" key={agent}><AgentName name={agent} /></span>)}
            </div>
            <Link to="/integrations" className="text-link">Explore the integrations and more</Link>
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
          {MEMORY_STEPS.map((step, i) => (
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

      <section className="container section-space memory-control">
        <div className="memory-control-copy">
          <p className="eyebrow">You decide what stays</p>
          <h2 className="section-heading">A memory you<br />can see for yourself.</h2>
          <p className="lead">
            Open the local viewer to browse every session and note. See what
            your agent remembers, and keep it useful.
          </p>
          <div className="memory-controls">
            <p><strong>Keep private things private.</strong> Private tags keep
              the things you mark out of memory.</p>
            <p><strong>Leave things behind.</strong> Delete a single note or
              a whole project whenever you want.</p>
          </div>
          <Link to="/self-host" className="text-link">Get to know your memory</Link>
        </div>
        <figure className="memory-viewer">
          <figcaption><span>Your local viewer</span><span>Illustrative example</span></figcaption>
          <div className="viewer-layout">
            <div className="viewer-sessions">
              <p>Sessions</p>
              <div><span>Refund investigation</span><small>Decision saved</small></div>
              <div><span>Payment webhook</span><small>Fix remembered</small></div>
              <div><span>Refund tests</span><small>Next step noted</small></div>
            </div>
            <div className="viewer-note">
              <span className="result-kind">Decision</span>
              <h3>Keep the direct refund path</h3>
              <p>Moving refunds to a queue made the tests too slow. We kept the direct path.</p>
              <div className="viewer-note-context">The change, with its reason.</div>
            </div>
          </div>
          <p className="viewer-footer">Your sessions. Your notes. Your call.</p>
        </figure>
      </section>

      <section className="container ownership-section launch-ownership">
        <div className="section-intro-row">
          <h2 className="section-heading">
            Keep the memory.
            <br />
            Hand us the upkeep.
          </h2>
          <p className="lead">
            The software is free. Hosting gives all your machines and agents
            one memory, with the note-writing and care handled by us.
          </p>
        </div>
        <div className="ownership-grid">
          <article className="ownership-hosted">
            <div className="ownership-topline">
              <span>Hosted by us</span>
              <span>From $30/month</span>
            </div>
            <div className="cloud-sketch" aria-hidden="true">
              <span className="sketch-device">Your laptop</span>
              <span className="sketch-connection" />
              <span className="sketch-hub">One<br />memory.</span>
              <span className="sketch-connection" />
              <span className="sketch-device">Your desktop</span>
            </div>
            <h3>
              Take your context
              <br />
              everywhere.
            </h3>
            <p>
              Notes stay in step across your machines within about a minute.
              Claude Cowork, Anthropic’s desktop agent workspace, gets the same
              memory as your coding agents. Any MCP client can search it with
              one private link.
            </p>
            <ul className="hosted-promise-list">
              <li>Notes written on our server, with a model tested for accuracy.</li>
              <li>Your data kept apart, tested on every change.</li>
              <li>Nightly backups, taken care of.</li>
            </ul>
            <Link to="/hosting" className="ownership-link">
              Make yourself at home <Arrow />
            </Link>
          </article>
          <article className="ownership-local">
            <div className="ownership-topline">
              <span>Run it yourself</span>
              <span>Free and open source</span>
            </div>
            <div className="local-sketch" aria-hidden="true">
              <div className="sketch-window">
                <div><i /><i /><i /></div>
                <span>your-project / memory</span>
                <p>Decisions.<br />Discoveries.<br />Everything you learned.</p>
                <small>Saved on your machine.</small>
              </div>
              <span className="sketch-license">Apache 2.0</span>
            </div>
            <h3>
              All yours.
              <br />
              In one line.
            </h3>
            <p>
              Install persistent memory on your own machine. Browse every
              session, search by meaning, and choose what stays. The software
              is free under Apache 2.0.
            </p>
            <InstallCommand />
            <Link to="/self-host" className="ownership-link">
              Explore self-hosting <Arrow />
            </Link>
          </article>
        </div>
        <p className="launch-plan-note">
          Start with 30 days free on Lite. Then $30/month for one person’s daily work.{' '}
          <Link to="/pricing" className="text-link">Compare Lite, Pro, and Max</Link>.
        </p>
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
              Can I bring memory from another tool?
              <span aria-hidden="true">+</span>
            </summary>
            <p>
              Bring your history from the old plugin with one command:{" "}
              <code>npx memindex import</code>. Your original memory stays untouched.
            </p>
          </details>
          <details>
            <summary>
              Does it work with my coding agent?
              <span aria-hidden="true">+</span>
            </summary>
            <p>
              From Claude Code, Codex, and Hermes Agent to Cursor, OpenClaw,
              and Grok, MemIndex works where you do. With hosting, Claude
              Cowork and any MCP client can search the same memory.{' '}
              <Link to="/integrations" className="text-link">Find your agent.</Link>
            </p>
          </details>
          <details>
            <summary>
              What’s free, and what do I pay for?
              <span aria-hidden="true">+</span>
            </summary>
            <p>
              The software is free under Apache 2.0. Install it with one line
              and run it yourself. Hosting is optional: Lite is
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
                privacy policy.
              </Link>
            </p>
          </details>
          <details>
            <summary>
              Why does the note-writing model matter?<span aria-hidden="true">+</span>
            </summary>
            <p>
              A false note becomes a false memory. Your agent may use that
              memory to make its next decision. We choose and test the hosted
              model for accuracy, because getting the history right comes first.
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
          <p>One memory for the work ahead. We’ll take care of it.</p>
          <a href={CHECKOUT.lite} className="button">
            Start free trial <Arrow />
          </a>
          <small>30 days free. Then $30/month on Lite. Your key and one line to connect arrive by email.</small>
        </div>
      </section>
    </>
  );
}

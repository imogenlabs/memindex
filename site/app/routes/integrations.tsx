import { Link } from "react-router";
import { InstallCommand } from "@/components/install-command";
import { AGENTS } from "@/lib/integrations";
import { AgentName } from "@/components/agent-name";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/integrations",
    title: "Memory for your AI agents and MCP clients | MemIndex",
    description:
      "Keep the thread in Claude Code, Codex, Cursor and more. Add hosting to share memory across machines, MCP clients and Claude Cowork.",
  });
}

export default function Integrations() {
  return (
    <div className="secondary-page integrations-page">
      <section className="container secondary-hero integrations-hero">
        <div>
          <p className="eyebrow">Works where you work</p>
          <h1 className="display">
            Your agent.
            <br />
            A longer memory.
          </h1>
          <p className="lead">
            Keep using the tools you love. MemIndex remembers what changed,
            what you decided, and what didn’t work, so your next session has
            somewhere to start.
          </p>
          <div className="secondary-actions">
            <Link className="button button-primary" to="/self-host">
              Install for free <span aria-hidden="true">↗</span>
            </Link>
            <Link className="text-link" to="/hosting">
              Take memory everywhere
            </Link>
          </div>
        </div>
        <div className="integrations-agent-panel">
          <p>Persistent memory for</p>
          <ul className="integrations-agent-list" aria-label="Supported agents">
            {AGENTS.map((agent) => (
              <li key={agent}><AgentName name={agent} /></li>
            ))}
          </ul>
          <p>And more. Find your setup in the <a href="https://wiki.memindex.ai">Docs</a>.</p>
        </div>
      </section>

      <section className="container section-space integrations-story">
        <div>
          <p className="eyebrow">In your coding agent</p>
          <h2 className="section-heading">
            Pick up the reason.
            <br />
            Keep moving.
          </h2>
          <p className="secondary-copy">
            MemIndex watches your agent work and turns the useful parts into
            short notes. It brings the right ones back next session. Search
            by meaning to find the reason behind a line of code from weeks
            ago, even when you don’t remember the words you used.
          </p>
          <p className="secondary-copy">
            The local viewer shows every session and note. Private tags keep
            material out of memory, and you can delete a single note or a
            whole project whenever you choose. The software is free and open
            source under Apache 2.0.
          </p>
        </div>
        <div className="integrations-install-panel">
          <h3>Start with one line.</h3>
          <p>
            Install MemIndex, then follow the Docs for your agent’s setup.
            Every part of capture, search, and managing your memory is
            explained there.
          </p>
          <InstallCommand />
          <a className="text-link" href="https://wiki.memindex.ai">
            Open the Docs <span aria-hidden="true">↗</span>
          </a>
        </div>
      </section>

      <section className="integrations-hosting-band">
        <div className="container section-space integrations-story">
          <div>
            <p className="eyebrow">With MemIndex hosting</p>
            <h2 className="section-heading">
              The same memory.
              <br />
              More places to use it.
            </h2>
            <p className="secondary-copy">
              Let us write the notes on our server with a model chosen and
              tested for accuracy. Your memory stays in step across all your
              machines within about a minute. Each customer’s data is kept
              apart, tested on every change, and backed up nightly.
            </p>
            <div className="secondary-actions">
              <Link className="button button-primary" to="/pricing">
                Find your hosting plan <span aria-hidden="true">↗</span>
              </Link>
              <Link className="text-link" to="/hosting">
                Explore hosting
              </Link>
            </div>
          </div>
          <div className="integrations-connections">
            <article>
              <span className="integrations-connection-mark" aria-hidden="true">↗</span>
              <div>
                <h3>Any MCP client</h3>
                <p>
                  One private link lets any MCP client search your hosted
                  memory. The context you saved while coding is within reach
                  wherever you ask for it.
                </p>
              </div>
            </article>
            <article>
              <span className="integrations-connection-mark" aria-hidden="true">↻</span>
              <div>
                <h3>Claude Cowork, too</h3>
                <p>
                  Your Cowork sessions get the same memory as your coding
                  agents. Bring the decisions and lessons from your project
                  into the rest of your work.
                </p>
              </div>
            </article>
            <p className="integrations-after-checkout">
              After checkout, we email your key and one line to connect.
              Lite includes a 30-day free trial.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

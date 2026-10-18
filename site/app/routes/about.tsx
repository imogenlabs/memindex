import { Link } from "react-router";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/about",
    title: "About MemIndex | Give good work a longer memory",
    description:
      "Why we built MemIndex: free, open-source memory for AI agents, with hosting that keeps the work you care about connected across your machines.",
  });
}

export default function About() {
  return (
    <div className="secondary-page about-page">
      <section className="container about-hero">
        <p className="eyebrow">The reason we’re here</p>
        <h1 className="display">
          Good work deserves
          <br />a longer memory.
        </h1>
        <div className="about-opening">
          <p>
            We use AI coding agents all day. Starting every session by
            explaining the project again felt like losing the thread of our
            own work.
          </p>
          <p>
            The decisions were good. The discoveries mattered. We wanted them to
            stay with us.
          </p>
        </div>
      </section>

      <section
        className="container memory-thread"
        aria-label="How memory connects your work across sessions"
      >
        <div className="thread-line" aria-hidden="true" />
        <article>
          <span className="thread-point" aria-hidden="true" />
          <p className="thread-label">While you work</p>
          <h2>
            Something
            <br />
            clicks.
          </h2>
          <p>
            A decision, a fix, a path that didn’t work. The small things that
            make the next step possible.
          </p>
        </article>
        <article>
          <span className="thread-point" aria-hidden="true" />
          <p className="thread-label">When the session ends</p>
          <h2>
            The useful
            <br />
            parts stay.
          </h2>
          <p>
            Short notes keep the reason with the change. A project becomes more
            than a collection of files.
          </p>
        </article>
        <article>
          <span className="thread-point" aria-hidden="true" />
          <p className="thread-label">Next time you begin</p>
          <h2>
            You keep
            <br />
            the thread.
          </h2>
          <p>
            The right memory returns. Your agent picks up with the context that
            got you here.
          </p>
        </article>
      </section>

      <section className="origin-band">
        <div className="container section-space origin-section">
          <div>
            <p className="eyebrow">Our work, remembered</p>
            <h2 className="section-heading">
              Made for
              <br />
              real work.
              <br />
              Made to last.
            </h2>
            <Link
              className="text-link"
              to="/self-host"
            >
              Explore MemIndex <span aria-hidden="true">↗</span>
            </Link>
          </div>
          <div className="origin-story">
            <p className="origin-lead">
              MemIndex is our answer to a familiar frustration: doing good work
              together, then having to explain it all again tomorrow.
            </p>
            <p>
              At Imogen Labs, we work with coding agents every day. A useful
              discovery can be a single sentence: why we chose one approach,
              what failed, or what to try next. Losing that sentence means
              repeating the investigation. MemIndex keeps it with the project,
              so the next conversation starts with something worth knowing.
            </p>
            <p>
              We make MemIndex for people who want to keep that continuity
              without making note-taking another job. Keep your memory on your
              own machine, or let us host it across your machines. Search by
              meaning to find the reason behind a line of code from weeks ago.
              Open the local viewer to see every session and note. Use private
              tags to keep things out of memory, and delete a note or a whole
              project whenever you want.
            </p>
            <p>
              Your choice of agent should not decide what you remember.
              MemIndex works with Claude Code, Codex, Hermes Agent, Copilot CLI,
              Cursor, Windsurf, Antigravity, Kimi, OpenCode, Pi, OpenClaw, Grok
              and more. Explore the{" "}
              <Link className="prose-link" to="/integrations">
                integrations
              </Link>{" "}
              to find your way in.
            </p>
            <div className="credit-line">
              <span>Made by</span>
              <strong>Imogen Labs</strong>
              <span>For the work ahead</span>
            </div>
          </div>
        </div>
      </section>

      <section className="container section-space about-principles">
        <div>
          <p className="eyebrow">The things we care about</p>
          <h2 className="section-heading">
            Dependable
            <br />
            is the point.
          </h2>
        </div>
        <div className="principle-stack">
          <article>
            <h3>Accuracy comes first.</h3>
            <p>
              A false note can become a false memory. With hosting, we write
              your notes on our server using a model we choose and test for
              accuracy. Remembering the work correctly is the point.
            </p>
          </article>
          <article>
            <h3>Open by design.</h3>
            <p>
              MemIndex is free and open source under Apache 2.0. Read it,
              change it, and run it on your own machine. One line installs it;
              the memory you build is yours to inspect and manage.
            </p>
          </article>
          <article>
            <h3>A clear way to support it.</h3>
            <p>
              Hosting pays for the care behind shared memory: notes written
              for you, your machines kept in step within about a minute, one
              private search link for any MCP client, and nightly backups.
              Claude Cowork, Anthropic’s desktop agent workspace, gets the
              same memory as your coding agents.
            </p>
          </article>
        </div>
      </section>

      <section className="container about-maker">
        <div className="maker-name" aria-hidden="true">
          Imogen
          <br />
          Labs<span>The company behind MemIndex</span>
        </div>
        <div>
          <p className="eyebrow">Built by Imogen Labs</p>
          <h2 className="section-heading">
            Built because
            <br />
            we needed it.
          </h2>
          <p>
            MemIndex is for keeping momentum: fewer repeated explanations, more
            of the decisions and discoveries that make your work yours.
          </p>
          <div className="secondary-actions">
            <Link className="button button-primary" to="/pricing">
              Find your hosting plan <span aria-hidden="true">↗</span>
            </Link>
            <Link className="text-link" to="/hosting">
              See how hosting works
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

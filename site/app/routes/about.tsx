import { Link } from "react-router";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/about",
    title: "About MemIndex and the claude-mem project",
    description:
      "Why MemIndex exists, who makes it, and the open-source project it is built on: claude-mem by Alex Newman, under the Apache 2.0 license.",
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
            explaining the project again felt like losing the thread of our own
            work.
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
            <p className="eyebrow">A debt of gratitude</p>
            <h2 className="section-heading">
              Alex Newman
              <br />
              started
              <br />
              something good.
            </h2>
            <a
              className="text-link"
              href="https://github.com/thedotmack/claude-mem"
              rel="noopener"
            >
              Explore claude-mem <span aria-hidden="true">↗</span>
            </a>
          </div>
          <div className="origin-story">
            <p className="origin-lead">
              MemIndex builds on claude-mem, the open-source project that showed
              an agent could keep a useful memory of its own work.
            </p>
            <p>
              We used it every day and came to depend on it. We wanted a version
              we could look after ourselves, changing slowly and carefully. That
              became MemIndex.
            </p>
            <p>
              claude-mem is released under Apache 2.0. We keep the original
              copyright notice with the code, and our own changes will be
              published under the same license.
            </p>
            <div className="credit-line">
              <span>Built on</span>
              <strong>claude-mem</strong>
              <span>by Alex Newman</span>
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
            <h3>Used here first.</h3>
            <p>
              Your agent’s memory becomes part of your working day. We use
              MemIndex in our own work and test changes before they ship.
            </p>
          </article>
          <article>
            <h3>Free means the whole product.</h3>
            <p>
              The software is free. Once the code is public, you can read it,
              change it, and run it on your own machine under Apache 2.0.
            </p>
          </article>
          <article>
            <h3>A clear way to support it.</h3>
            <p>
              We make money by running MemIndex for people who would rather not
              run it themselves. That’s hosting: the same memory, with less to
              look after.
            </p>
          </article>
        </div>
      </section>

      <section className="container about-maker">
        <div className="maker-name" aria-hidden="true">
          Michael
          <br />
          Ashley<span>Imogen Labs</span>
        </div>
        <div>
          <p className="eyebrow">Made by Michael Ashley at Imogen Labs</p>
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
            <a
              className="button button-primary"
              href="mailto:hello@memindex.ai"
            >
              Say hello <span aria-hidden="true">↗</span>
            </a>
            <Link className="text-link" to="/self-host">
              Explore the software
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

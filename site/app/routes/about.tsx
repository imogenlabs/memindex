import { Link } from "react-router";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/about",
    title: "About MemIndex | Made by Imogen Labs",
    description:
      "Meet MemIndex, made by Imogen Labs to give good work a longer memory. Why we made it, what we care about, and how we keep your work yours.",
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
              own machine, or let us host it across your machines. Either way,
              you should be able to see what is remembered and decide what
              stays. Your work deserves that care.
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

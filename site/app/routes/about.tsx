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
      <section className="container page-hero about-hero">
        <p className="eyebrow">Why MemIndex exists</p>
        <h1 className="display">
          Built because
          <br />
          we needed it.
        </h1>
        <div className="about-opening">
          <span className="about-rule" aria-hidden="true" />
          <p>
            We use AI coding agents all day. Explaining the same project at the start of every session kept
            costing us time. MemIndex is the fix we wanted for ourselves.
          </p>
        </div>
      </section>
      <section className="secondary-band">
        <div className="container section-space origin-section">
          <div>
            <p className="eyebrow">Where it began</p>
            <h2 className="section-heading">
              Built on the work
              <br />
              of claude-mem.
            </h2>
            <a className="text-link" href="https://github.com/thedotmack/claude-mem" rel="noopener">
              Explore the original project <span aria-hidden="true">↗</span>
            </a>
          </div>
          <div className="origin-story">
            <p className="origin-lead">
              Alex Newman's claude-mem did the hard part first: showing that an agent can keep a useful memory
              by writing short notes about its own work.
            </p>
            <p>
              We used claude-mem every day and came to depend on it. We wanted a version that changes slowly
              and carefully, so we took the code and now look after it ourselves, as MemIndex.
            </p>
            <p>
              The project is released under the Apache 2.0 license. Its original copyright notice stays with
              the code, as the license asks, and our own changes will be published under the same license.
            </p>
            <div className="credit-line">
              <span>Original project</span>
              <strong>claude-mem</strong>
              <span>By Alex Newman</span>
            </div>
          </div>
        </div>
      </section>
      <section className="container section-space about-principles">
        <div>
          <p className="eyebrow">How we work</p>
          <h2 className="section-heading">
            Dependable is
            <br />
            the whole point.
          </h2>
        </div>
        <div className="principle-stack">
          <article>
            <h3>Used here first.</h3>
            <p>
              Your agent's memory is part of your working day. We use MemIndex in our own work, and every
              change is tested before it ships.
            </p>
          </article>
          <article>
            <h3>Free means the whole product.</h3>
            <p>
              The software is free and stays free. Once the code is public, you can run it on your own machine
              under Apache 2.0.
            </p>
          </article>
          <article>
            <h3>A straightforward way to support it.</h3>
            <p>
              We make money one way: by running MemIndex for people who would rather not run it themselves.
              That is hosting. Same idea, less to look after.
            </p>
          </article>
        </div>
      </section>
      <section className="container about-maker">
        <div>
          <h2 className="section-heading">
            Made by Michael Ashley
            <br />
            at Imogen Labs.
          </h2>
          <p>
            We built MemIndex because we wanted to keep moving forward with our agents, without losing the
            decisions and discoveries that got us here.
          </p>
          <div className="secondary-actions">
            <Link className="button button-primary" to="/self-host">
              Run it yourself
            </Link>
            <Link className="text-link" to="/hosting">
              Explore hosting
            </Link>
            <Link className="text-link" to="/pricing">
              See pricing
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

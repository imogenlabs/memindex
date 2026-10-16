import { Link } from "react-router";

import { Section } from "@/components/page";
import { Button } from "@/components/ui/button";
import { SITE_URL, pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/",
    title: "MemIndex: memory for AI coding agents",
    description:
      "MemIndex gives Claude Code and Codex a memory that lasts between sessions, so you stop explaining the same project twice. Free to run yourself.",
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
    title: "It watches the work",
    body: "While your agent works, MemIndex sees what it does: the files it reads, the commands it runs, the changes it makes.",
  },
  {
    title: "It writes short notes",
    body: "As the work goes, it writes short, plain notes: what changed, what was decided, and what did not work. Each session ends with a summary.",
  },
  {
    title: "It brings them back",
    body: "The next session in that project starts with the notes that matter. The agent can also search for older ones when it needs them.",
  },
];

export default function Home() {
  return (
    <>
      <section className="mx-auto grid max-w-5xl gap-12 px-4 pt-16 pb-16 sm:px-6 sm:pt-24 md:grid-cols-[1fr_minmax(0,26rem)] md:items-center">
        <div>
          <h1 className="text-4xl font-semibold sm:text-6xl">Your coding agent forgets. MemIndex remembers.</h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
            Every new session starts from zero. MemIndex gives Claude Code and Codex a memory that lasts, so decisions,
            fixes and dead ends carry over and you stop explaining the same project twice.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Button asChild size="lg">
              <Link to="/pricing">See pricing</Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link to="/self-host">Run it yourself</Link>
            </Button>
          </div>
        </div>
        <figure className="card-surface rounded-lg border bg-card p-5 font-mono text-[13px] leading-relaxed">
          <figcaption className="mb-4 flex items-center justify-between text-xs text-muted-foreground">
            <span>New session</span>
            <span>example</span>
          </figcaption>
          <p className="text-muted-foreground">From your last three sessions in this project:</p>
          <ul className="mt-3 space-y-3">
            <li>The duplicate charges came from a missing check on the payment webhook. Fixed and tested.</li>
            <li>Tried moving refunds to a queue. Dropped it: the tests got too slow.</li>
            <li>Next: move the refund tests off the shared database.</li>
          </ul>
        </figure>
      </section>

      <Section
        title="How it works"
        intro="Nothing to learn and nothing to change in how you work. You keep talking to your agent. MemIndex keeps the record."
      >
        <ol className="grid gap-8 md:grid-cols-3">
          {STEPS.map((step, i) => (
            <li key={step.title}>
              <p className="font-mono text-sm text-muted-foreground">{String(i + 1).padStart(2, "0")}</p>
              <h3 className="mt-2 text-lg font-semibold">{step.title}</h3>
              <p className="mt-2 leading-relaxed text-muted-foreground">{step.body}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="Search that stays cheap">
        <div className="grid gap-8 md:grid-cols-2">
          <p className="leading-relaxed text-muted-foreground">
            When your agent needs something older, it searches its memory in steps. First a short list of matches. Then
            what happened around the one that looks right. Full detail only for the notes it actually needs. Your
            agent's working space goes on the task, not on old history.
          </p>
          <p className="leading-relaxed text-muted-foreground">
            Search matches meaning as well as exact words, so "the login bug" finds the note about the expired session
            cookie. A small viewer on your own machine shows every session and every note, so you can see exactly what
            your agent knows.
          </p>
        </div>
      </Section>

      <Section title="Free, open, and on your machine">
        <div className="grid gap-8 md:grid-cols-2">
          <p className="leading-relaxed text-muted-foreground">
            MemIndex is free software under the Apache 2.0 license. It works with Claude Code and Codex. Your notes live
            in a database on your own computer. The model you choose sees your agent's activity so it can write them;
            nothing else is sent anywhere unless you turn it on.
          </p>
          <p className="leading-relaxed text-muted-foreground">
            If you would rather not run it yourself, we can run it for you. Hosting writes your notes on our server,
            keeps them in step across your machines, and lets any MCP client search them.{" "}
            <Link to="/hosting" className="prose-link">
              How hosting works
            </Link>
          </p>
        </div>
      </Section>

      <Section className="py-20">
        <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
          <h2 className="max-w-xl text-2xl font-semibold sm:text-3xl">Start your next session where the last one ended.</h2>
          <div className="flex flex-wrap gap-3">
            <Button asChild size="lg">
              <Link to="/pricing">See pricing</Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link to="/about">Why we built it</Link>
            </Button>
          </div>
        </div>
      </Section>
    </>
  );
}

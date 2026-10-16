import { Link } from "react-router";

import { PageHeader, Section } from "@/components/page";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/self-host",
    title: "Run MemIndex yourself, free and open source | MemIndex",
    description:
      "Run MemIndex on your own machine for free. What it needs, what runs, and where your notes are kept. Install steps arrive with the public release.",
  });
}

const PARTS = [
  {
    name: "Hooks",
    body: "Small scripts your agent runs when a session starts, when you send a message, after each step and when the session ends.",
  },
  {
    name: "The worker",
    body: "A small service on your machine. It turns what happened into notes and summaries, and answers searches.",
  },
  {
    name: "The database",
    body: "One file on your computer that holds every session, note and summary.",
  },
  {
    name: "Search by meaning",
    body: "A local index that lets a search find the right note even when the words differ.",
  },
  {
    name: "The viewer",
    body: "A web page on your own machine that lists every session and every note.",
  },
];

export default function SelfHost() {
  return (
    <>
      <PageHeader title="Run MemIndex on your own machine.">
        <p>
          The whole product, free, on your computer. Your notes stay there. The only thing that leaves is what the
          model you choose needs to write them.
        </p>
      </PageHeader>

      <section className="mx-auto max-w-5xl px-4 pb-14 sm:px-6">
        <div className="card-surface max-w-2xl rounded-lg border bg-card p-5">
          <p className="font-medium">Coming with the public release</p>
          <p className="mt-2 leading-relaxed text-muted-foreground">
            The code is not public yet. Install steps will be on this page the day it is. Until then, this is what to
            expect.
          </p>
        </div>
      </section>

      <Section title="What you will need">
        <ul className="max-w-2xl space-y-3 text-muted-foreground">
          <li className="flex gap-3">
            <span aria-hidden="true" className="text-foreground">—</span>
            Claude Code or Codex.
          </li>
          <li className="flex gap-3">
            <span aria-hidden="true" className="text-foreground">—</span>
            Node.js 20 or newer.
          </li>
          <li className="flex gap-3">
            <span aria-hidden="true" className="text-foreground">—</span>
            Bun and uv. The installer adds them for you if they are missing.
          </li>
          <li className="flex gap-3">
            <span aria-hidden="true" className="text-foreground">—</span>
            A model to write the notes. You pick it: Claude, Gemini, OpenRouter, or any service that works like the
            OpenAI API.
          </li>
        </ul>
      </Section>

      <Section title="What runs on your machine">
        <dl className="grid gap-x-12 gap-y-8 md:grid-cols-2">
          {PARTS.map((part) => (
            <div key={part.name}>
              <dt className="font-medium">{part.name}</dt>
              <dd className="mt-2 leading-relaxed text-muted-foreground">{part.body}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title="Yours to keep">
        <div className="grid gap-8 md:grid-cols-2">
          <p className="leading-relaxed text-muted-foreground">
            MemIndex will be released as open source under the Apache 2.0 license. Once it is, you can read it,
            change it and run it however you like, for as long as you like, at no cost.
          </p>
          <p className="leading-relaxed text-muted-foreground">
            Rather not run it yourself? We can host it for you.{" "}
            <Link to="/hosting" className="prose-link">
              How hosting works
            </Link>{" "}
            or{" "}
            <Link to="/pricing" className="prose-link">
              see pricing
            </Link>
            .
          </p>
        </div>
      </Section>
    </>
  );
}

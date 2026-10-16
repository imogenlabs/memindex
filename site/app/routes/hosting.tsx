import { Link } from "react-router";

import { PageHeader, Section } from "@/components/page";
import { Button } from "@/components/ui/button";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/hosting",
    title: "Hosted memory for your coding agents | MemIndex",
    description:
      "Let us run MemIndex for you: notes written on our server, kept in step across your machines, searchable from any MCP client, kept apart from others.",
  });
}

const RUNS = [
  {
    title: "We write the notes",
    body: "Your agent sends what it did to our server. Our server writes the notes with our model, so that work does not happen on your machine.",
  },
  {
    title: "Every machine stays in step",
    body: "Work on your laptop, then on your desktop. Notes written on one show up on the other within a minute.",
  },
  {
    title: "Search from any MCP client",
    body: "Add one private link to any tool that speaks MCP, and it can search the same memory as your agent.",
  },
];

const APART = [
  "Every request to the server carries your key. A key belongs to one account, and the server only answers with that account's data.",
  "We test this on every part of the server: one customer's key is used against another customer's data, and every attempt must be refused. A new part of the server that has no such test fails the build.",
  "Keys are stored only as a one-way fingerprint, and the full key is shown to you once. If you remove a key, it stops working straight away.",
];

const PRIVATE = [
  "Before anything is stored, the server removes common secrets, such as API keys and passwords, from what it receives.",
  "Anything you wrap in private tags is used in that session and never saved.",
  "You can delete a single note, or everything for a project, whenever you want.",
  "The server runs on Amazon Web Services and is backed up every night.",
];

export default function Hosting() {
  return (
    <>
      <PageHeader title="We run it. You keep working.">
        <p>
          Hosting is MemIndex without the setup. Your agents keep the same memory on every machine you use, and you
          never look after a server.
        </p>
      </PageHeader>

      <Section title="What we run for you">
        <div className="grid gap-8 md:grid-cols-3">
          {RUNS.map((item) => (
            <div key={item.title}>
              <h3 className="text-lg font-semibold">{item.title}</h3>
              <p className="mt-2 leading-relaxed text-muted-foreground">{item.body}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Your data is kept apart"
        intro="Your notes are about your code. Nobody else should ever see them, so this is checked, not promised."
      >
        <ul className="max-w-2xl space-y-4">
          {APART.map((item) => (
            <li key={item} className="flex gap-3 leading-relaxed text-muted-foreground">
              <span aria-hidden="true" className="text-foreground">
                —
              </span>
              {item}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="What is kept, and what is not">
        <ul className="max-w-2xl space-y-4">
          {PRIVATE.map((item) => (
            <li key={item} className="flex gap-3 leading-relaxed text-muted-foreground">
              <span aria-hidden="true" className="text-foreground">
                —
              </span>
              {item}
            </li>
          ))}
        </ul>
        <p className="mt-6 max-w-2xl text-sm text-muted-foreground">
          The details are in the{" "}
          <Link to="/privacy" className="prose-link">
            privacy policy
          </Link>
          .
        </p>
      </Section>

      <Section className="py-20">
        <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
          <div className="max-w-xl">
            <h2 className="text-2xl font-semibold sm:text-3xl">Hosting opens soon.</h2>
            <p className="mt-3 text-muted-foreground">
              Plans start at $30 a month, with a 30-day free trial. Sign-up is not open yet.
            </p>
          </div>
          <Button asChild size="lg">
            <Link to="/pricing">See pricing</Link>
          </Button>
        </div>
      </Section>
    </>
  );
}

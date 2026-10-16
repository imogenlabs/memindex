import { Link } from "react-router";

import { PageHeader, Section } from "@/components/page";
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
    <>
      <PageHeader title="Why MemIndex exists">
        <p>
          We use AI coding agents all day. The one thing that kept costing us time was explaining the same project
          again at the start of every session. MemIndex is the fix we wanted for ourselves.
        </p>
      </PageHeader>

      <Section title="Built on claude-mem">
        <div className="grid max-w-3xl gap-6 leading-relaxed text-muted-foreground">
          <p>
            MemIndex is built on{" "}
            <a href="https://github.com/thedotmack/claude-mem" className="prose-link" rel="noopener">
              claude-mem
            </a>
            , an open-source project by Alex Newman, released under the Apache 2.0 license. It did the hard part first:
            showing that an agent can keep a useful memory by writing short notes about its own work.
          </p>
          <p>
            We used claude-mem every day and came to depend on it. We wanted a version that changes slowly and
            carefully, so we took the code and now look after it ourselves, as MemIndex. Its original copyright notice
            stays with the code, as the license asks, and our own changes are released under the same license.
          </p>
        </div>
      </Section>

      <Section title="How we work">
        <div className="grid gap-8 md:grid-cols-2">
          <p className="leading-relaxed text-muted-foreground">
            Your agent's memory is part of your working day, so it has to be boring in the best way. Every change is
            tested on our own build machines before it ships, and we run MemIndex on our own work first.
          </p>
          <p className="leading-relaxed text-muted-foreground">
            The software is free and stays free. We make money one way: by running it for people who would rather not
            run it themselves. That is{" "}
            <Link to="/hosting" className="prose-link">
              hosting
            </Link>
            , and you can see what it costs on the{" "}
            <Link to="/pricing" className="prose-link">
              pricing page
            </Link>
            .
          </p>
        </div>
      </Section>

      <Section title="Who makes it">
        <p className="max-w-2xl leading-relaxed text-muted-foreground">
          MemIndex is made by Michael Ashley at Imogen Labs. If you want to run it yourself, start with{" "}
          <Link to="/self-host" className="prose-link">
            self-hosting
          </Link>
          .
        </p>
      </Section>
    </>
  );
}

import { Link } from "react-router";

import { PageHeader, Prose } from "@/components/page";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/terms",
    title: "Terms of use | MemIndex",
    description:
      "Terms for MemIndex’s free Apache 2.0 software and monthly hosting, including plan usage, your private connection and control of your memory.",
  });
}

export default function Terms() {
  return (
    <>
      <PageHeader title="Terms of use">
        <p>The rules for using MemIndex, in plain words.</p>
      </PageHeader>
      <Prose>
        <section>
          <h2>The software</h2>
          <p>
            MemIndex is free, open-source software released under the Apache 2.0 license. The license sets out your
            rights and responsibilities when you use, change or share the code. Read the license included with the
            software for its full terms, notices and warranty provisions.
          </p>
          <p>
            You can install MemIndex on your own machine with one command. The{" "}
            <Link to="/self-host" className="prose-link">
              installation page
            </Link>{" "}
            explains how to get started, and the{" "}
            <Link to="/integrations" className="prose-link">
              integrations page
            </Link>{" "}
            helps you connect your agents.
          </p>
        </section>

        <section>
          <h2>Hosting</h2>
          <p>
            Hosting is a paid service. Plans are billed monthly at the prices on the{" "}
            <Link to="/pricing" className="prose-link">
              pricing page
            </Link>
            . Lite is $30 per month with a 30-day free trial, for one person’s daily work. Pro is $70 per month with
            2.5 times Lite’s usage. Max is $100 per month with five times Lite’s usage and additional usage billed at cost.
          </p>
          <p>
            Lite and Pro pause hosted note-writing when the month’s usage is used, with no surprise charges. After
            checkout, an email gives you your key and one line to connect. Read about{" "}
            <Link to="/hosting" className="prose-link">
              how hosting works
            </Link>{" "}
            before choosing a plan.
          </p>
          <p>
            Your notes remain yours to inspect and manage. How MemIndex remembers your work and keeps hosted
            customers’ data apart is described in the{" "}
            <Link to="/privacy" className="prose-link">
              privacy policy
            </Link>
            .
          </p>
        </section>

        <section>
          <h2>Your connection and content</h2>
          <ul>
            <li>Do not try to reach another customer's data.</li>
            <li>Do not use the service to store anything you have no right to store.</li>
            <li>Keep your hosting key and private MCP link private.</li>
          </ul>
          <p>
            A private MCP link lets any connected MCP client search your memory. Add it only to clients you want to
            give that access. Private tags keep things out of memory, and you can delete an individual note or a whole
            project whenever you want.
          </p>
        </section>

        <section>
          <h2>Questions about using MemIndex</h2>
          <p>
            If you have a question about the software, a hosting plan or your account, write to{" "}
            <a href="mailto:hello@memindex.ai" className="prose-link">
              hello@memindex.ai
            </a>
            . The documentation at{" "}
            <a href="https://wiki.memindex.ai" className="prose-link">
              wiki.memindex.ai
            </a>{" "}
            explains every part of the product.
          </p>
        </section>
      </Prose>
    </>
  );
}

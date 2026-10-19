import { Link } from "react-router";

import { PageHeader, Prose } from "@/components/page";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/privacy",
    title: "Privacy policy | MemIndex",
    description:
      "Understand what MemIndex remembers, how hosted memory is kept apart between customers, and how to control the notes and projects you keep.",
  });
}

export default function Privacy() {
  return (
    <>
      <PageHeader title="Privacy policy">
        <p>Plain words about what MemIndex keeps, where, and who can see it.</p>
      </PageHeader>
      <Prose>
        <section>
          <h2>What memory holds</h2>
          <p>
            MemIndex watches your agent work and writes short notes about what changed, what was decided and what
            failed. Those notes help your agent pick up the thread in the next session. Search by meaning brings back
            relevant context, including the reason behind work you did weeks ago.
          </p>
          <p>
            The free, open-source software runs on your own machine. Its local viewer shows every session and note,
            so you can see what is remembered. The{" "}
            <Link to="/self-host" className="prose-link">
              installation page
            </Link>{" "}
            explains how to start with the software.
          </p>
          <p>
            When you run MemIndex yourself, writing notes sends your agent’s activity to the model service you choose,
            under that provider’s terms. Keep this in mind when choosing the model service you connect.
          </p>
        </section>

        <section>
          <h2>When you use hosting</h2>
          <p>
            Hosting writes your notes on our server using a model we choose and test for accuracy. Your memory stays
            in step across your machines within about a minute. Sessions in Claude Cowork, Anthropic’s desktop agent
            workspace, use the same memory as your coding agents, and any MCP client can search it through your private link.
          </p>
          <p>
            We keep each customer’s data apart and test that separation on every change. Hosting includes nightly
            backups. Read the{" "}
            <Link to="/hosting" className="prose-link">
              hosting page
            </Link>{" "}
            for the full service and the{" "}
            <Link to="/pricing" className="prose-link">
              plan details
            </Link>{" "}
            for how hosted note-writing usage is handled.
          </p>
        </section>

        <section>
          <h2>Keep your connection private</h2>
          <p>
            Your hosting key and private MCP link connect clients to your memory. Keep them out of public code,
            screenshots and shared documents. Use the private link only in clients you want to give access to your
            memory.
          </p>
        </section>

        <section>
          <h2>You decide what stays</h2>
          <p>
            Private tags keep things out of memory. You can delete a single note or a whole project whenever you want.
            The local viewer shows every session and note, so you can review what your agent remembers and manage
            the context it brings to future work.
          </p>
        </section>

        <section>
          <h2>Questions</h2>
          <p>
            Write to{" "}
            <a href="mailto:hello@memindex.ai" className="prose-link">
              hello@memindex.ai
            </a>{" "}
            with questions about your memory or hosted account.
          </p>
          <p>
            You can read about the people behind MemIndex on the{" "}
            <Link to="/about" className="prose-link">
              about page
            </Link>{" "}
            and the rules for using it in the{" "}
            <Link to="/terms" className="prose-link">
              terms
            </Link>
            .
          </p>
        </section>
      </Prose>
    </>
  );
}

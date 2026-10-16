import { Link } from "react-router";

import { DraftNotice, PageHeader, Prose } from "@/components/page";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/privacy",
    title: "Privacy policy (draft) | MemIndex",
    description:
      "What MemIndex keeps, where it is kept and who can see it, for the free software on your machine and for hosting. A draft pending legal review.",
  });
}

export default function Privacy() {
  return (
    <>
      <PageHeader title="Privacy policy">
        <p>Plain words about what MemIndex keeps, where, and who can see it.</p>
      </PageHeader>
      <DraftNotice>
        <strong className="font-semibold">Draft.</strong> This policy is waiting for legal review and may change.
      </DraftNotice>
      <Prose>
        <section>
          <h2>The software on your machine</h2>
          <p>
            When you run MemIndex yourself, your sessions, notes and summaries are stored in a database on your own
            computer. We never receive them.
          </p>
          <p>
            The software sends no usage data anywhere unless you turn that on yourself. To write notes, it sends your
            agent's activity to the model service you choose, under that service's own terms.
          </p>
        </section>

        <section>
          <h2>What hosting keeps</h2>
          <p>
            Nothing is sent to our hosting service unless you turn it on. When you connect your agent, our server keeps:
          </p>
          <ul>
            <li>what your agent sends it, and the notes and summaries written from that;</li>
            <li>the projects those notes belong to;</li>
            <li>your account details and a one-way fingerprint of each key, never the key itself;</li>
            <li>counts of how much you use the service, so we can apply your plan.</li>
          </ul>
          <p>The notes are written by a model we choose and test, run through OpenRouter. We name the model here once it is chosen.</p>
        </section>

        <section>
          <h2>Who can see it</h2>
          <p>
            Your keys give you access only to your own account's data. Automated tests check that customers cannot
            access each other's data on every change. How that works is on the{" "}
            <Link to="/hosting" className="prose-link">
              hosting page
            </Link>
            .
          </p>
          <p>
            The service runs on Amazon Web Services, with nightly backups. Lemon Squeezy handles payments.
            We do not sell your data and we do not use your notes for advertising.
          </p>
        </section>

        <section>
          <h2>Deleting your data</h2>
          <p>
            You can delete a single note, or everything for a project, whenever you want. Account closure procedures
            are part of the pending legal review.
          </p>
        </section>

        <section>
          <h2>Questions</h2>
          <p>
            Write to{" "}
            <a href="mailto:hello@memindex.ai" className="prose-link">
              hello@memindex.ai
            </a>{" "}
            and a person answers.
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

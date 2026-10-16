import { Link } from "react-router";

import { DraftNotice, PageHeader, Prose } from "@/components/page";
import { pageMeta } from "@/lib/seo";

export function meta() {
  return pageMeta({
    path: "/terms",
    title: "Terms of use (draft) | MemIndex",
    description:
      "The terms for using the free MemIndex software and the paid hosting service, in plain words. A draft that is waiting for legal review.",
  });
}

export default function Terms() {
  return (
    <>
      <PageHeader title="Terms of use">
        <p>The rules for using MemIndex, in plain words.</p>
      </PageHeader>
      <DraftNotice>
        <strong className="font-semibold">Draft.</strong> These terms are waiting for legal review and may change
        before hosting opens.
      </DraftNotice>
      <Prose>
        <section>
          <h2>The software</h2>
          <p>
            The MemIndex software will be released under the Apache 2.0 license. That license, and nothing on this
            page, sets what you may do with the code. In short: you may use, change and share it, including for work, as
            long as you keep the license and copyright notices with it.
          </p>
          <p>
            The software comes as it is, with no warranty. You are responsible for the machines you run it on and for
            the model service you connect it to.
          </p>
        </section>

        <section>
          <h2>Hosting</h2>
          <p>
            Hosting is a paid service. Plans are billed monthly at the prices on the{" "}
            <Link to="/pricing" className="prose-link">
              pricing page
            </Link>
            . The Lite plan starts with a 30-day free trial. What each plan includes is set out on that page when
            sign-up opens.
          </p>
          <p>
            Your notes remain yours. We keep and process them only to run the service for you, as described in the{" "}
            <Link to="/privacy" className="prose-link">
              privacy policy
            </Link>
            .
          </p>
        </section>

        <section>
          <h2>Fair use</h2>
          <ul>
            <li>Do not try to reach another customer's data.</li>
            <li>Do not use the service to store anything you have no right to store.</li>
            <li>Do not share your keys. Each key acts for your account.</li>
          </ul>
          <p>We may suspend an account that breaks these rules, and we will tell you why.</p>
        </section>

        <section>
          <h2>Changes</h2>
          <p>
            If these terms change, the new version will be posted here with the date it takes effect. You can read more
            about how{" "}
            <Link to="/hosting" className="prose-link">
              hosting works
            </Link>{" "}
            before deciding whether to use it.
          </p>
        </section>
      </Prose>
    </>
  );
}

import { Link } from "react-router";
import { pageMeta } from "@/lib/seo";

// Built once as 404.html. nginx serves it with a 404 status for unknown addresses.
export function meta() {
  return [
    ...pageMeta({
      path: "/404.html",
      title: "Page not found | MemIndex",
      description:
        "There is no page at this address. Return to MemIndex or view hosting prices.",
    }),
    { name: "robots", content: "noindex" },
  ];
}

export default function NotFound() {
  return (
    <section className="container secondary-page not-found-page">
      <div>
        <p className="eyebrow">Page not found</p>
        <h1 className="display">There is no page here.</h1>
        <p className="lead">The link may have changed, or there may be a typo in the address.</p>
        <div className="standard-section-intro">
          <p>
            MemIndex gives AI agents a persistent memory of what changed, what was decided and what failed. The home
            page shows how those short notes help the next session pick up the thread.
          </p>
          <p>
            To try it on your own machine, follow the{" "}
            <Link className="prose-link" to="/self-host">
              one-line installation guide
            </Link>
            . The software is free and open source under Apache 2.0, with a local viewer for every session and note.
            Use private tags to keep things out of memory, and delete a single note or a whole project whenever you
            want.
          </p>
          <p>
            If you work across machines, explore{" "}
            <Link className="prose-link" to="/hosting">
              hosting
            </Link>{" "}
            for shared memory, hosted note-writing and nightly backups. The{" "}
            <Link className="prose-link" to="/integrations">
              integrations page
            </Link>{" "}
            helps you find your agent or connect an MCP client to search your memory.
          </p>
          <p>
            For setup instructions, visit{" "}
            <a className="prose-link" href="https://wiki.memindex.ai">
              Docs
            </a>
            . If you followed a broken link, send its address to{" "}
            <a className="prose-link" href="mailto:hello@memindex.ai">
              hello@memindex.ai
            </a>
            .
          </p>
        </div>
        <div className="secondary-actions">
          <Link className="button button-primary" to="/">
            Back to MemIndex
          </Link>
          <Link className="text-link" to="/pricing">
            View pricing
          </Link>
        </div>
      </div>
    </section>
  );
}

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

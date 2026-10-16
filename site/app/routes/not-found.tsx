import { Link } from "react-router";

import { Button } from "@/components/ui/button";

// Built once as 404.html. nginx serves it, with a 404 status, for every
// address that has no page.
export function meta() {
  return [
    { title: "Page not found | MemIndex" },
    { name: "robots", content: "noindex" },
  ];
}

export default function NotFound() {
  return (
    <section className="mx-auto max-w-5xl px-4 py-24 sm:px-6">
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="mt-2 text-4xl font-semibold">There is no page here.</h1>
      <p className="mt-4 max-w-xl text-lg text-muted-foreground">The address may be mistyped, or the page has moved.</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Button asChild>
          <Link to="/">Go to the home page</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/pricing">See pricing</Link>
        </Button>
      </div>
    </section>
  );
}

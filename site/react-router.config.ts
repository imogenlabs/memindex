import type { Config } from "@react-router/dev/config";
import pages from "./pages.json";
import docs from "./docs/pages.json";

// Static output only: every page is written to build/client as HTML at build
// time, and nothing runs on a server. /404 is built from the catch-all route
// and becomes 404.html in scripts/postbuild.mjs.
export default {
  ssr: false,
  prerender: [
    ...pages.map((page) => page.path),
    ...docs.map((page) => `/docs${page.slug ? `/${page.slug}` : ""}`),
    "/404",
  ],
} satisfies Config;

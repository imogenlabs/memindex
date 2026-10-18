// Runs after `react-router build`. Writes sitemap.xml from the page list and
// turns the prerendered /404 page into the 404.html that nginx serves.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(site, "build", "client");
const SITE_URL = "https://memindex.ai";
const pages = JSON.parse(readFileSync(join(site, "pages.json"), "utf8"));
const docs = JSON.parse(readFileSync(join(site, "docs", "pages.json"), "utf8"));
const publicPages = [
  ...pages,
  ...docs.map((page) => ({
    path: `/docs${page.slug ? `/${page.slug}` : ""}`,
    file: `docs/${page.slug || "index"}.md`,
  })),
];

// Same rule as canonicalFor() in app/lib/seo.ts.
const urlFor = (path) => (path === "/" ? `${SITE_URL}/` : `${SITE_URL}${path.replace(/\/+$/, "")}`);

// lastmod follows the route file, or the individual documentation source.
// A file not yet committed has no history, so it gets today's date.
function lastmod(file) {
  let date = "";
  try {
    date = execFileSync("git", ["log", "-1", "--format=%cs", "--", file], { cwd: site, encoding: "utf8" }).trim();
  } catch {
    date = "";
  }
  return date || new Date().toISOString().slice(0, 10);
}

const entries = publicPages
  .map((page) => `  <url>\n    <loc>${urlFor(page.path)}</loc>\n    <lastmod>${lastmod(page.file)}</lastmod>\n  </url>`)
  .join("\n");
writeFileSync(
  join(out, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`,
);

const notFoundDir = join(out, "404");
renameSync(join(notFoundDir, "index.html"), join(out, "404.html"));
rmdirSync(notFoundDir);

// With ssr:false the build also writes a client-only fallback page. This site
// has no client-only routes, and serving it would turn unknown addresses into
// empty 200 pages, so it is not shipped.
const fallback = join(out, "__spa-fallback.html");
if (existsSync(fallback)) unlinkSync(fallback);

console.log(`postbuild: sitemap.xml with ${publicPages.length} pages, 404.html written`);

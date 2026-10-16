#!/usr/bin/env node
// Fails the build when the built site is not readable by a search engine.
//
//   node scripts/check-indexable.mjs [dir]          check build/client (or dir)
//   node scripts/check-indexable.mjs --report [dir] also print every page's words, links and title
//   node scripts/check-indexable.mjs --self-test    prove the check fails on each broken case
//
// It reads only the built files, exactly as a crawler gets them with no
// JavaScript. Pages are found on disk, not from the route list, so a page the
// build wrote but nobody listed is caught too.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SITE_URL = "https://memindex.ai";
const MIN_WORDS = 150;
const MIN_INTERNAL_LINKS = 3;
const MAX_TITLE = 59; // "under 60 characters"
const MAX_DESCRIPTION = 159; // "under 160 characters"

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#x27": "'" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k in ENTITIES) return ENTITIES[k];
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10));
    return m;
  });

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? "") : null;
};

const tags = (html, name) => html.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) ?? [];

function metaContent(html, key, value) {
  const tag = tags(html, "meta").find((t) => (attr(t, key) ?? "").toLowerCase() === value);
  return tag ? attr(tag, "content") : null;
}

function parsePage(html) {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const canonicalTag = tags(html, "link").find((t) => (attr(t, "rel") ?? "").toLowerCase().split(/\s+/).includes("canonical"));
  // Every robots tag counts: crawlers combine them and obey the strictest.
  const robots = tags(html, "meta")
    .filter((t) => /^(robots|googlebot|bingbot)$/i.test(attr(t, "name") ?? ""))
    .map((t) => attr(t, "content") ?? "")
    .join(",");

  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i);
  const body = (bodyMatch ? bodyMatch[1] : "")
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const text = decode(body.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  const words = text ? text.split(" ").filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0;

  const internalLinks = tags(body, "a")
    .map((t) => attr(t, "href"))
    .filter((href) => href && (/^\/(?!\/)/.test(href) || href === SITE_URL || href.startsWith(`${SITE_URL}/`)));

  return {
    title: titleMatch ? decode(titleMatch[1]).trim() : "",
    description: (metaContent(html, "name", "description") ?? "").trim(),
    canonical: canonicalTag ? (attr(canonicalTag, "href") ?? "").trim() : "",
    noindex: /\bnoindex\b|\bnone\b/i.test(robots),
    words,
    internalLinks: internalLinks.length,
  };
}

function htmlFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return htmlFiles(path);
    return name.endsWith(".html") ? [path] : [];
  });
}

// build/client/index.html -> https://memindex.ai/, pricing/index.html ->
// https://memindex.ai/pricing, any other x.html -> https://memindex.ai/x.html
function urlForFile(root, file) {
  const rel = relative(root, file).split(sep).join("/");
  if (rel === "index.html") return `${SITE_URL}/`;
  if (rel.endsWith("/index.html")) return `${SITE_URL}/${rel.slice(0, -"/index.html".length)}`;
  return `${SITE_URL}/${rel}`;
}

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

export function checkSite(root) {
  const errors = [];
  const pages = [];
  const fail = (where, what) => errors.push(`${where}: ${what}`);

  let files = [];
  try {
    files = htmlFiles(root);
  } catch {
    return { errors: [`${root}: no built site here`], pages };
  }

  const notFound = join(root, "404.html");
  for (const file of files.filter((f) => f !== notFound)) {
    const url = urlForFile(root, file);
    const p = { url, file: relative(root, file), ...parsePage(readFileSync(file, "utf8")) };
    pages.push(p);
    if (!p.title) fail(url, "no <title>");
    else if (p.title.length > MAX_TITLE) fail(url, `title is ${p.title.length} characters, over ${MAX_TITLE}`);
    if (!p.description) fail(url, "no meta description");
    else if (p.description.length > MAX_DESCRIPTION)
      fail(url, `description is ${p.description.length} characters, over ${MAX_DESCRIPTION}`);
    if (!p.canonical) fail(url, "no canonical link");
    else if (p.canonical !== url) fail(url, `canonical is ${p.canonical}, not its own address ${url}`);
    if (p.words < MIN_WORDS) fail(url, `only ${p.words} words of visible text, needs ${MIN_WORDS}`);
    if (p.internalLinks < MIN_INTERNAL_LINKS)
      fail(url, `only ${p.internalLinks} internal links, needs ${MIN_INTERNAL_LINKS}`);
    if (p.noindex) fail(url, "marked noindex");
  }

  for (const key of ["title", "description"]) {
    const seen = new Map();
    for (const p of pages) if (p[key]) seen.set(p[key], [...(seen.get(p[key]) ?? []), p.url]);
    for (const [value, urls] of seen) if (urls.length > 1) fail(urls.join(", "), `duplicate ${key} "${value}"`);
  }

  const sitemap = read(join(root, "sitemap.xml"));
  if (sitemap === null) fail("sitemap.xml", "missing");
  else {
    const locs = [...sitemap.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decode(m[1]));
    if (locs.length === 0) fail("sitemap.xml", "lists no pages");
    const built = new Set(pages.map((p) => p.url));
    for (const loc of locs) if (!built.has(loc)) fail("sitemap.xml", `lists ${loc}, which has no built page`);
    const listed = new Set(locs);
    for (const p of pages) if (!listed.has(p.url)) fail(p.url, "built but missing from sitemap.xml");
  }

  const robots = read(join(root, "robots.txt"));
  if (robots === null) fail("robots.txt", "missing");
  else {
    if (/^\s*Disallow\s*:\s*\/\s*(#.*)?$/im.test(robots)) fail("robots.txt", "contains Disallow: /");
    const sitemaps = [...robots.matchAll(/^\s*Sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]);
    if (!sitemaps.includes(`${SITE_URL}/sitemap.xml`)) fail("robots.txt", `no "Sitemap: ${SITE_URL}/sitemap.xml" line`);
  }

  const notFoundHtml = read(notFound);
  if (notFoundHtml === null) fail("404.html", "missing");
  else if (!parsePage(notFoundHtml).noindex) fail("404.html", "not marked noindex");

  return { errors, pages };
}

function printReport(pages) {
  const rows = [...pages].sort((a, b) => a.url.localeCompare(b.url));
  const w = Math.max(...rows.map((r) => r.url.length), 4);
  console.log(`${"page".padEnd(w)}  words  links  title`);
  for (const r of rows) console.log(`${r.url.padEnd(w)}  ${String(r.words).padStart(5)}  ${String(r.internalLinks).padStart(5)}  ${r.title}`);
  console.log("");
  for (const r of rows) console.log(`${r.url}\n  title (${r.title.length}): ${r.title}\n  description (${r.description.length}): ${r.description}`);
}

// ---------- self-test: a gate that cannot fire is no gate ----------

const filler = (n, seed) =>
  Array.from({ length: n }, (_, i) => `${seed}${i}`).join(" ");

function goodPage(path, title, extraHead = "") {
  const url = path === "/" ? `${SITE_URL}/` : `${SITE_URL}${path}`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><title>${title}</title>
<meta name="description" content="Description of ${title}"/><link rel="canonical" href="${url}"/>${extraHead}</head>
<body><nav><a href="/">Home</a><a href="/a">A</a><a href="/b">B</a></nav><main><p>${filler(MIN_WORDS + 10, "word")}</p></main>
<script>window.__x = "${filler(400, "script")}"</script></body></html>`;
}

function writeSite(dir, { pages, sitemap, robots, notFound }) {
  for (const [file, html] of Object.entries(pages)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), html);
  }
  if (sitemap !== undefined)
    writeFileSync(join(dir, "sitemap.xml"), `<urlset>${sitemap.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`);
  if (robots !== undefined) writeFileSync(join(dir, "robots.txt"), robots);
  if (notFound !== undefined) writeFileSync(join(dir, "404.html"), notFound);
}

function baseSite() {
  return {
    pages: {
      "index.html": goodPage("/", "Home"),
      "a/index.html": goodPage("/a", "Page A"),
      "b/index.html": goodPage("/b", "Page B"),
    },
    sitemap: [`${SITE_URL}/`, `${SITE_URL}/a`, `${SITE_URL}/b`],
    robots: `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`,
    notFound: `<html><head><meta name="robots" content="noindex"/><title>Not found</title></head><body>Not found</body></html>`,
  };
}

const CASES = [
  ["empty root (JavaScript-only page)", (s) => (s.pages["a/index.html"] = `<html><head><title>Page A</title><meta name="description" content="Description of Page A"/><link rel="canonical" href="${SITE_URL}/a"/></head><body><div id="root"></div><script src="/app.js"></script></body></html>`), /\/a: only 0 words/],
  ["duplicate title", (s) => (s.pages["b/index.html"] = goodPage("/b", "Page A")), /duplicate title "Page A"/],
  ["duplicate description", (s) => (s.pages["b/index.html"] = goodPage("/b", "Page B").replace("Description of Page B", "Description of Page A")), /duplicate description/],
  ["missing canonical", (s) => (s.pages["a/index.html"] = goodPage("/a", "Page A").replace(/<link rel="canonical"[^>]*>/, "")), /\/a: no canonical link/],
  ["canonical pointing at another page", (s) => (s.pages["a/index.html"] = goodPage("/a", "Page A").replace(`${SITE_URL}/a"`, `${SITE_URL}/"`)), /canonical is .*not its own address/],
  ["missing title", (s) => (s.pages["a/index.html"] = goodPage("/a", "Page A").replace(/<title>[^<]*<\/title>/, "")), /\/a: no <title>/],
  ["missing description", (s) => (s.pages["a/index.html"] = goodPage("/a", "Page A").replace(/<meta name="description"[^>]*>/, "")), /\/a: no meta description/],
  ["too few internal links", (s) => (s.pages["a/index.html"] = goodPage("/a", "Page A").replace(/<nav>.*<\/nav>/, '<nav><a href="https://example.com/">x</a></nav>')), /only 0 internal links/],
  ["noindex on a page", (s) => (s.pages["a/index.html"] = goodPage("/a", "Page A", '<meta name="robots" content="noindex"/>')), /\/a: marked noindex/],
  ["noindex in a second robots tag", (s) => (s.pages["a/index.html"] = goodPage("/a", "Page A", '<meta name="robots" content="index, follow"/><meta name="googlebot" content="noindex"/>')), /\/a: marked noindex/],
  ["Disallow: / in robots.txt", (s) => (s.robots = `User-agent: *\nDisallow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`), /contains Disallow: \//],
  ["robots.txt without a Sitemap line", (s) => (s.robots = "User-agent: *\nAllow: /\n"), /robots.txt: no "Sitemap:/],
  ["built page missing from the sitemap", (s) => (s.sitemap = [`${SITE_URL}/`, `${SITE_URL}/a`]), /\/b: built but missing from sitemap/],
  ["sitemap URL with no built page", (s) => s.sitemap.push(`${SITE_URL}/gone`), /lists https:\/\/memindex\.ai\/gone, which has no built page/],
  ["404.html without noindex", (s) => (s.notFound = "<html><head><title>Not found</title></head><body>Not found</body></html>"), /404.html: not marked noindex/],
  ["404.html missing", (s) => (s.notFound = undefined), /404.html: missing/],
];

function selfTest() {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "check-indexable-")));
  let failures = 0;
  try {
    const good = join(scratch, "good");
    writeSite(good, baseSite());
    const control = checkSite(good);
    if (control.errors.length) {
      failures++;
      console.log(`FAIL  the good site should pass, but: ${control.errors.join("; ")}`);
    } else console.log("ok    good site passes");

    CASES.forEach(([name, breakIt, expected], i) => {
      const site = baseSite();
      breakIt(site);
      const dir = join(scratch, `case-${i}`);
      writeSite(dir, site);
      const { errors } = checkSite(dir);
      if (errors.some((e) => expected.test(e))) console.log(`ok    fails on ${name}: ${errors.find((e) => expected.test(e))}`);
      else {
        failures++;
        console.log(`FAIL  did not catch ${name} (got: ${errors.join("; ") || "no errors"})`);
      }
    });
  } finally {
    // The repo's guarded helper: it removes only inside the system temp dir and
    // refuses home, root and every memory data folder.
    const { removeTree } = createRequire(import.meta.url)("../../scripts/safe-remove.cjs");
    removeTree(scratch, realpathSync(tmpdir()));
  }
  console.log(failures ? `\nself-test FAILED: ${failures} case(s)` : `\nself-test passed: the gate fails on all ${CASES.length} broken cases`);
  return failures ? 1 : 0;
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes("--self-test")) process.exit(selfTest());
  const report = args.includes("--report");
  const root = args.find((a) => !a.startsWith("--")) ?? join(dirname(fileURLToPath(import.meta.url)), "..", "build", "client");
  const { errors, pages } = checkSite(root);
  if (report) printReport(pages);
  if (errors.length) {
    console.error(`\nindexability check FAILED (${errors.length}):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`indexability check passed: ${pages.length} pages, sitemap, robots.txt and 404.html`);
}

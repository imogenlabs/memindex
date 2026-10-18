import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
import { createServer } from "vite";
import { checkSite } from "./check-indexable.mjs";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const { removeTree } = createRequire(import.meta.url)("../../scripts/safe-remove.cjs");
const origin = "https://memindex.ai";
const words = (n) => Array.from({ length: n }, (_, i) => `readable${i}`).join(" ");
const docPage = (path, body = `<h1>Agent setup</h1><p>${words(40)}</p>`) => `<!doctype html><html><head>
<title>${path}</title><meta name="description" content="A guide to ${path}">
<link rel="canonical" href="${origin}${path}"></head><body>
<nav><a href="/">Home</a><a href="/docs">Docs</a><a href="/docs/agent/setup">Setup</a>${words(180)}</nav>
<main><article>${body}</article></main></body></html>`;

function fixture(t, edit = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "memindex-docs-test-"));
  t.after(() => removeTree(root, tmpdir()));
  const files = {
    "index.html": docPage("/"),
    "docs/index.html": docPage("/docs"),
    "docs/agent/setup/index.html": docPage("/docs/agent/setup"),
    "404.html": '<html><head><meta name="robots" content="noindex"></head><body>Not found</body></html>',
    "robots.txt": `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`,
    "sitemap.xml": `<urlset>${["/", "/docs", "/docs/agent/setup"].map((path) => `<url><loc>${origin}${path}</loc></url>`).join("")}</urlset>`,
  };
  edit(files);
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), contents);
  }
  return checkSite(root, { expectedDocs: [{ slug: "" }, { slug: "agent/setup" }] });
}

test("nested docs and a short, honest article are indexable", (t) => {
  assert.deepEqual(fixture(t).errors, []);
});

test("all manifest docs must be built even if omitted from the sitemap too", (t) => {
  const { errors } = fixture(t, (files) => {
    delete files["docs/agent/setup/index.html"];
    files["sitemap.xml"] = files["sitemap.xml"].replace(`<url><loc>${origin}/docs/agent/setup</loc></url>`, "");
    for (const name of ["index.html", "docs/index.html"])
      files[name] = files[name].replace('href="/docs/agent/setup"', 'href="/docs"');
  });
  assert.ok(errors.some((error) => /expected documentation page.*not built/.test(error)), errors.join("\n"));
});

test("navigation cannot hide a JavaScript-only doc article", (t) => {
  const { errors } = fixture(t, (files) => {
    files["docs/agent/setup/index.html"] = docPage("/docs/agent/setup", '<div id="root"></div><script>renderDocumentation()</script>');
  });
  assert.ok(errors.some((error) => /article.*0 words/.test(error)), errors.join("\n"));
});

test("documentation links must resolve to a built public doc", (t) => {
  const { errors } = fixture(t, (files) => {
    files["docs/index.html"] = docPage("/docs", `<h1>Documentation</h1><p>${words(40)}</p><a href="/docs/gaps">Review gaps</a>`);
  });
  assert.ok(errors.some((error) => /broken documentation link.*\/docs\/gaps/.test(error)), errors.join("\n"));
});

test("a doc cannot canonicalize to the marketing home page", (t) => {
  const { errors } = fixture(t, (files) => {
    files["docs/index.html"] = files["docs/index.html"].replace(`href="${origin}/docs"`, `href="${origin}/"`);
  });
  assert.ok(errors.some((error) => /canonical is .*not its own address/.test(error)), errors.join("\n"));
});

test("public docs manifest maps to reviewed Markdown and excludes editorial pages", () => {
  const pages = JSON.parse(readFileSync(join(site, "docs/pages.json"), "utf8"));
  assert.equal(pages.length, 28);
  assert.equal(new Set(pages.map((page) => page.slug)).size, pages.length);
  for (const page of pages) {
    assert.ok(!/^(gaps|harvest|evidence-)/.test(page.slug));
    assert.ok(page.title && page.description && page.group);
    const source = readFileSync(join(site, "docs", `${page.slug || "index"}.md`), "utf8");
    assert.match(source, /^# /m);
    assert.doesNotMatch(source, /cloud\s+sync|claude[- ]mem/gi);
    for (const [, href] of source.matchAll(/\]\(([^)]+)\)/g)) {
      if (!href.startsWith("/docs")) continue;
      const path = href.split(/[?#]/)[0].replace(/\/$/, "");
      assert.ok(pages.some((candidate) => `/docs${candidate.slug ? `/${candidate.slug}` : ""}` === path), `${page.slug}: ${href}`);
    }
  }
});

test("agent setup extracts the complete command block for copying", async (t) => {
  const server = await createServer({
    root: site,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: "custom",
  });
  try {
    const { agentSetup, docs } = await server.ssrLoadModule("/app/lib/docs.ts");
    for (const [agent, expected] of [
      ["omp", "npx memindex install --ide omp --runtime worker\nnpx memindex start"],
      ["openclaw", "npx memindex install --ide openclaw --runtime worker\nnpx memindex start"],
      ["codex", "npx memindex install --ide codex-cli"],
    ]) {
      await t.test(agent, () => {
        const page = docs.find((page) => page.slug === `integration-${agent}`);
        assert.ok(page, `${agent}: missing integration page`);
        const setup = agentSetup(page);
        assert.equal(setup.command, expected);
        assert.match(setup.html, /The installer/);
        assert.doesNotMatch(setup.html, /npx memindex/);
      });
    }
  } finally {
    await server.close();
  }
});

const decodeHtml = (value) => value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (entity, name) => {
  const named = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
  const key = name.toLowerCase();
  if (key in named) return named[key];
  return String.fromCodePoint(parseInt(key.slice(key.startsWith("#x") ? 2 : 1), key.startsWith("#x") ? 16 : 10));
});
const visibleHtml = (html) => html.replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1>/gi, "");
const plainText = (html) => decodeHtml(visibleHtml(html).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const attributes = (html, name) => [...visibleHtml(html).matchAll(/<[a-z][^>]*>/gi)].flatMap(([tag]) => {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return match ? [decodeHtml(match[1] ?? match[2])] : [];
});

function builtDocs() {
  const pages = JSON.parse(readFileSync(join(site, "docs/pages.json"), "utf8"));
  return new Map(pages.map((page) => {
    const path = `/docs${page.slug ? `/${page.slug}` : ""}`;
    const html = readFileSync(join(site, "build/client", path, "index.html"), "utf8");
    return [path, { ...page, html, ids: attributes(html, "id") }];
  }));
}

test("all 28 built articles contain substantive text from their own reviewed source", () => {
  const pages = builtDocs();
  assert.equal(pages.size, 28);
  for (const [path, page] of pages) {
    const source = readFileSync(join(site, "docs", `${page.slug || "index"}.md`), "utf8");
    const paragraph = marked.lexer(source).find((token) => token.type === "paragraph");
    assert.ok(paragraph, `${path}: no source paragraph to verify`);
    const phrase = plainText(marked.parser([paragraph])).split(" ").slice(0, 18).join(" ");
    assert.ok(phrase.split(" ").length >= 8, `${path}: source phrase is too short`);
    const article = visibleHtml(page.html).match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1];
    assert.ok(article, `${path}: no prerendered article`);
    assert.ok(plainText(article).includes(phrase), `${path}: article is missing source text: ${phrase}`);
  }
});

test("built documentation links and anchors resolve, with no editorial links or duplicate IDs", () => {
  const pages = builtDocs();
  const errors = [];
  for (const [path, page] of pages) {
    const seen = new Set();
    for (const id of page.ids) {
      if (seen.has(id)) errors.push(`${path}: duplicate id ${id}`);
      seen.add(id);
    }
    for (const href of attributes(page.html, "href")) {
      const url = new URL(href, `${origin}${path}`);
      if (url.origin !== origin) continue;
      if (/\/(?:gaps|harvest|evidence-[^/]*)(?:\.md)?\/?$/.test(url.pathname))
        errors.push(`${path}: editorial link ${href}`);
      if (!/^\/docs(?:\/|$)/.test(url.pathname)) continue;
      const targetPath = url.pathname.replace(/\/$/, "");
      const target = pages.get(targetPath);
      if (!target) errors.push(`${path}: no built page for ${href}`);
      else if (url.hash && !target.ids.includes(decodeURIComponent(url.hash.slice(1))))
        errors.push(`${path}: no target anchor for ${href}`);
    }
  }
  assert.deepEqual(errors, []);
});

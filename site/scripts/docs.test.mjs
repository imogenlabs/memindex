import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
  assert.equal(pages.length, 29);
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

test("Settings explains every defaulted key and its literal default", () => {
  const source = readFileSync(join(site, "../src/shared/SettingsDefaultsManager.ts"), "utf8");
  const defaults = source.split("private static readonly DEFAULTS: SettingsDefaults = {")[1]?.split("\n  };")[0];
  assert.ok(defaults, "settings defaults must be found before checking coverage");
  const settings = readFileSync(join(site, "docs/settings.md"), "utf8");
  const entries = [...defaults.matchAll(/^    (MEMINDEX_[A-Z0-9_]+|CLAUDE_CODE_PATH): (.+),/gm)];
  assert.ok(entries.length >= 160, "must check the full settings list");
  for (const [, key, value] of entries) {
    const row = settings.split("\n").find((line) => line.startsWith(`| \`${key}\` |`));
    assert.ok(row, `Settings is missing ${key}`);
    const literal = value.match(/^'([^']*)'/)?.[1];
    if (literal !== undefined) {
      assert.ok(row.split(" | ")[1].includes(literal ? `\`${literal}\`` : "Empty"), `${key}: documented default differs from code`);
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

test("all 29 built articles contain substantive text from their own reviewed source", () => {
  const pages = builtDocs();
  assert.equal(pages.size, 29);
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

test("marketing lists every shipped installer target with the correct name and guide", async () => {
  const server = await createServer({
    root: site,
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: "custom",
  });
  try {
    const { AGENT_INTEGRATIONS } = await server.ssrLoadModule("/app/lib/integrations.ts");
    const installer = readFileSync(join(site, "../src/npx-cli/commands/ide-detection.ts"), "utf8");
    const targets = [...installer.matchAll(/id: '([^']+)',\s+label: '([^']+)'/g)]
      .map(([, id, name]) => ({ id, name }));
    assert.ok(targets.length >= 18, "installer evidence must contain its target list");
    assert.deepEqual(
      AGENT_INTEGRATIONS.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id)),
      targets.sort((a, b) => a.id.localeCompare(b.id)),
    );
    assert.equal(new Set(AGENT_INTEGRATIONS.map((agent) => agent.id)).size, targets.length);
    assert.deepEqual(AGENT_INTEGRATIONS.filter((agent) => agent.kind === "search").map((agent) => agent.id).sort(),
      ["copilot-cli", "goose", "roo-code", "warp"]);
    assert.equal(AGENT_INTEGRATIONS.find((agent) => agent.id === "pi").kind, "conditional");
    for (const route of ["", "integrations"]) {
      const html = readFileSync(join(site, "build/client", route, "index.html"), "utf8");
      const section = html.match(/<section\b[^>]*id="supported-agents"[^>]*>([\s\S]*?)<\/section>/)?.[1];
      assert.ok(section, `${route}: supported agents must be prerendered`);
      for (const agent of AGENT_INTEGRATIONS) {
        assert.ok(plainText(section).includes(agent.name), `${route}: missing ${agent.name}`);
        assert.ok(attributes(section, "href").includes(`/docs/integration-${agent.guide}`));
        assert.ok(builtDocs().has(`/docs/integration-${agent.guide}`));
      }
      assert.match(plainText(section), /do not automatically record conversations/);
      assert.match(plainText(section), /automatic recording needs a compatible Pi release and worker/);
      assert.match(plainText(section), /Gemini is a supported note-writing provider/);
      assert.doesNotMatch(plainText(section), /Qoder|Cowork/);
    }
  } finally {
    await server.close();
  }
});

test("launch features and paid hosting stay readable without JavaScript", () => {
  const html = readFileSync(join(site, "build/client/index.html"), "utf8");
  const features = html.match(/<section\b[^>]*id="features"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(features);
  for (const phrase of ["session summaries", "Search by meaning", "local viewer", "private material",
    "Delete a note", "Endless Mode", "Claude Code", "Import existing memory", "export everything",
    "transcript replay", "memory-file ingestion", "work state", "knowledge agent", "Code search",
    "paid hosting", "server-side note-writing", "nightly backups"])
    assert.ok(plainText(features).includes(phrase), `missing launch feature: ${phrase}`);
  assert.match(plainText(html), /\$30\/month/);
  assert.match(plainText(html), /30-day trial/);
  assert.doesNotMatch(html, /"price":"0"/);
});

// A literal model ID is configuration, not a promise about our pricing.
const pricingCopy = (html) => plainText(html.replace(/<code\b[^>]*>[a-z0-9_./-]+:free<\/code>/gi, ""));

test("pricing guard allows model IDs but still rejects price claims", () => {
  assert.doesNotMatch(pricingCopy("<code>provider/model:free</code>"), /\bfree\b/i);
  for (const html of ["Free hosting", "<code>free</code>", "<code>provider/model:free</code> Free hosting"])
    assert.match(pricingCopy(html), /\bfree\b/i);
});

test("public copy and metadata avoid prohibited pricing and competitor claims", () => {
  const routes = JSON.parse(readFileSync(join(site, "pages.json"), "utf8"));
  const pages = routes.map(({ path }) => [path, readFileSync(join(site, "build/client", path, "index.html"), "utf8")]);
  pages.push(["404", readFileSync(join(site, "build/client/404.html"), "utf8")]);
  for (const [path, page] of builtDocs()) pages.push([path, page.html]);
  for (const [path, html] of pages) {
    const copy = plainText(html) + " " + attributes(html, "content").join(" ");
    assert.doesNotMatch(pricingCopy(html) + " " + attributes(html, "content").join(" "), /\bfree\b/gi, path);
    assert.doesNotMatch(copy, /claude[- ]mem|coming soon|within about a minute/gi, path);
  }
});

test("outdated pricing recordings have still images without playback or video metadata", () => {
  for (const file of ["ep01-pilot.mp4", "ep10-nib-moves-to-the-cloud.mp4"])
    assert.equal(existsSync(join(site, "build/client/videos", file)), false, `${file} must not be published`);
  for (const route of ["", "pricing", "how-it-works"]) {
    const html = readFileSync(join(site, "build/client", route, "index.html"), "utf8");
    assert.doesNotMatch(html, /\/videos\/(?:ep01-pilot|ep10-nib-moves-to-the-cloud)\.mp4/);
    assert.match(html, /class="episode-still"/);
  }
  const story = readFileSync(join(site, "build/client/how-it-works/index.html"), "utf8");
  assert.match(story, /href="\/videos\/ep02-three-bad-days\.mp4"/);
});

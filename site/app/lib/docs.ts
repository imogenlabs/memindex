import { marked, Renderer } from "marked";
import manifest from "../../docs/pages.json";

const sources = import.meta.glob("../../docs/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
export const docPath = (slug: string) => `/docs${slug ? `/${slug}` : ""}`;
export const headingId = (text: string) =>
  text
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
const renderer = new Renderer();
renderer.heading = function ({ tokens, depth, text }) {
  return `<h${depth} id="${headingId(text)}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
};
renderer.link = function ({ href, title, tokens }) {
  const target = href.replace(/^([a-z0-9-]+)\.md(?=#|$)/, (_, slug: string) =>
    docPath(slug === "index" ? "" : slug),
  );
  const safe = target.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<a href="${safe}"${title ? ` title="${title.replace(/"/g, "&quot;")}"` : ""}>${this.parser.parseInline(tokens)}</a>`;
};
export const renderDoc = (source: string) =>
  marked.parse(source, { renderer, async: false, gfm: true }) as string;

export const docs = manifest.map((page) => {
  const source = sources[`../../docs/${page.slug || "index"}.md`];
  if (!source) throw new Error(`Missing documentation source: ${page.slug}`);
  const body = source.replace(/^# [^\n]+\n+/, "");
  const headings = [...body.matchAll(/^## (.+)$/gm)].map((match) => ({
    title: match[1],
    id: headingId(match[1]),
  }));
  const text = body
    .replace(/```[^\n]*\n|```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#*`>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    ...page,
    source,
    body,
    html: renderDoc(body),
    headings,
    text,
    path: docPath(page.slug),
  };
});
export type DocPage = (typeof docs)[number];
export const agents = docs.filter((page) =>
  page.slug.startsWith("integration-"),
);

export function agentSetup(page: DocPage) {
  const setupSection = page.body.includes("## Set up")
    ? page.body.split("## Set up")[1]
    : page.body;
  const body = setupSection
    .split(/^## (?:Use it|Check it|Search memory|Check automatic|Remove)/m)[0]
    .trim();
  const command = body.match(
    /```(?:sh|bash)\n(npx memindex(?:@latest)? install[\s\S]*?)\n```/,
  );
  const before = command
    ? body
        .slice(0, command.index)
        .replace(/Install [^\n]+ first\. Then run:\s*/, "")
    : "";
  return {
    command: command?.[1],
    beforeHtml: renderDoc(before),
    html: renderDoc(
      command ? body.slice(command.index! + command[0].length) : body,
    ),
  };
}

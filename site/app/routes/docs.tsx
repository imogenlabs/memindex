import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { Route } from "./+types/docs";
import { AgentChooser, DocsSearch } from "@/components/docs-tools";
import {
  ArchitectureDiagram,
  RememberDiagram,
} from "@/components/docs-diagrams";
import { docs } from "@/lib/docs";
import { pageMeta } from "@/lib/seo";
import "../docs.css";

export function loader({ params }: Route.LoaderArgs) {
  const page = docs.find(
    (candidate) => candidate.slug === (params["*"] || "").replace(/\/$/, ""),
  );
  if (!page) throw new Response("Page not found", { status: 404 });
  return { page };
}
export function meta({ data }: Route.MetaArgs) {
  if (!data)
    return [
      { title: "Page not found | MemIndex" },
      { name: "robots", content: "noindex" },
    ];
  return pageMeta({
    path: data.page.path,
    title: `${data.page.title} | MemIndex Docs`,
    description: data.page.description,
  });
}
const groups = [
  "Start here",
  "Install",
  "Your agent",
  "Using MemIndex",
  "Plans and hosting",
  "How it works",
  "Privacy and troubleshooting",
];
const using = [
  {
    title: "Search your memory",
    path: "/docs/how-it-works#find-the-useful-part",
  },
  {
    title: "Export and import",
    path: "/docs/how-it-works#take-your-memory-with-you",
  },
];

function DocsNav({ current, close }: { current: string; close?: () => void }) {
  return (
    <nav aria-label="Documentation">
      {groups.map((group) => (
        <section key={group}>
          <h2>{group}</h2>
          {(group === "Using MemIndex"
            ? using
            : docs
                .filter((page) => page.group === group)
                .map((page) => ({
                  title: page.title.replace(/^MemIndex for /, ""),
                  path: page.path,
                }))
          ).map((page) => (
            <Link
              key={page.path}
              to={page.path}
              aria-current={current === page.path ? "page" : undefined}
              onClick={close}
            >
              {page.title}
            </Link>
          ))}
        </section>
      ))}
    </nav>
  );
}

function Landing() {
  return (
    <>
      <h1>Your next session starts here.</h1>
      <p className="docs-lead">
        Keep the useful parts of your work for the next session.
      </p>
      <h2 id="a-little-memory">A little memory. A continuing thought.</h2>
      <RememberDiagram />
      <p>
        MemIndex turns supported agent activity into short notes. Later sessions
        can use those notes or search for earlier work. What gets captured
        depends on your agent.
      </p>
      <h2 id="what-you-need">What you need</h2>
      <ul className="docs-needs">
        <li>
          <strong>Your agent</strong>
          <span>A supported agent, already installed.</span>
        </li>
        <li>
          <strong>Node.js 20.12 or newer</strong>
          <span>
            The installer checks for Bun and uv. Windows also needs Git Bash.
          </span>
        </li>
        <li>
          <strong>A way to write notes</strong>
          <span>
            Your model account or API key for local note-writing. Model usage may
            have a cost. Hosting plans include note-writing.
          </span>
        </li>
      </ul>
      <h2 id="keep-going">Make yourself at home</h2>
      <div className="docs-next-cards">
        {[
          [
            "install",
            "Get set up",
            "Requirements, model choices and your first saved note.",
          ],
          [
            "how-it-works",
            "Follow a memory",
            "From a session to a saved note, then back into your work.",
          ],
          [
            "hosting-and-plans",
            "Choose where it lives",
            "Memory on your computer or on a server.",
          ],
          [
            "privacy",
            "Choose what stays",
            "Capture, private tags and the limits of filtering.",
          ],
          [
            "troubleshooting",
            "Find your way back",
            "Check setup, missing notes and search failures.",
          ],
          [
            "team-plan",
            "Work with a team",
            "Projects, roles and keys on a configured server.",
          ],
        ].map(([slug, title, text]) => (
          <Link key={slug} to={`/docs/${slug}`}>
            <h3>{title}</h3>
            <p>{text}</p>
            <span aria-hidden="true">↗</span>
          </Link>
        ))}
      </div>
      <h2 id="agent-integrations">Your agent, your guide</h2>
      <p>
        Each agent has its own guide in the navigation. A search connection can
        read existing memory. It does not automatically record conversations.
        Check your guide for capture, context and setup limits.
      </p>
    </>
  );
}

export default function Docs({ loaderData }: Route.ComponentProps) {
  const { page } = loaderData;
  const [dark, setDark] = useState(false);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem("memindex-docs-theme");
      setDark(
        saved
          ? saved === "dark"
          : matchMedia("(prefers-color-scheme: dark)").matches,
      );
    } catch {
      /* System light theme remains usable without storage. */
    }
  }, []);
  useEffect(() => {
    setMenu(false);
  }, [page.path]);
  const landing = page.slug === "";
  const choose = landing || page.slug === "install";
  const headings = landing
    ? [
        { id: "a-little-memory", title: "How it remembers" },
        { id: "what-you-need", title: "What you need" },
        { id: "keep-going", title: "Next steps" },
        { id: "agent-integrations", title: "Your agent" },
      ]
    : page.headings;
  return (
    <div className="docs-shell" data-theme={dark ? "dark" : "light"}>
      <div className="docs-toolbar">
        <Link to="/docs" className="docs-home">
          Documentation
        </Link>
        <DocsSearch />
        <button
          className="docs-theme"
          type="button"
          aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
          onClick={() => {
            const next = !dark;
            setDark(next);
            try {
              localStorage.setItem(
                "memindex-docs-theme",
                next ? "dark" : "light",
              );
            } catch {
              /* Theme still works without storage. */
            }
          }}
        >
          {dark ? "Light" : "Dark"}
          <span aria-hidden="true">{dark ? "☀" : "◐"}</span>
        </button>
      </div>
      <div className="docs-layout">
        <aside className="docs-sidebar">
          <DocsNav current={page.path} />
        </aside>
        <div className="docs-reading">
          <details
            className="docs-mobile-nav"
            open={menu}
            onToggle={(event) => setMenu(event.currentTarget.open)}
          >
            <summary>Browse documentation</summary>
            <DocsNav current={page.path} close={() => setMenu(false)} />
          </details>
          <article className="docs-article" key={page.path}>
            {choose && <AgentChooser />}
            {landing ? (
              <Landing />
            ) : (
              <>
                <header className="docs-article-header">
                  <p>{page.group}</p>
                  <h1>{page.title}</h1>
                </header>
                {page.slug === "how-it-works" && (
                  <>
                    <RememberDiagram />
                    <ArchitectureDiagram />
                  </>
                )}
                <div
                  className="docs-prose"
                  dangerouslySetInnerHTML={{ __html: page.html }}
                />
              </>
            )}
            <footer className="docs-article-footer">
              <span>Need a hand?</span>
              <a href="mailto:hello@memindex.ai">hello@memindex.ai</a>
              <Link to="/docs/troubleshooting">Troubleshooting</Link>
            </footer>
          </article>
        </div>
        <aside className="docs-outline">
          <nav aria-label="On this page">
            <h2>On this page</h2>
            {choose && <a href="#choose-agent">Choose your agent</a>}
            {headings.map((heading) => (
              <a key={heading.id} href={`#${heading.id}`}>
                {heading.title}
              </a>
            ))}
          </nav>
        </aside>
      </div>
    </div>
  );
}

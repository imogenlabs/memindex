import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { agents, agentSetup, docs } from "@/lib/docs";

export function AgentChooser() {
  const [slug, setSlug] = useState("integration-claude-code");
  const [copy, setCopy] = useState("");
  const page = agents.find((agent) => agent.slug === slug)!;
  const setup = agentSetup(page);
  useEffect(() => {
    const selected = new URLSearchParams(window.location.search).get("agent");
    if (agents.some((agent) => agent.slug === selected)) setSlug(selected!);
  }, []);
  const select = (value: string) => {
    setSlug(value);
    setCopy("");
    const url = new URL(window.location.href);
    url.searchParams.set("agent", value);
    window.history.replaceState(window.history.state, "", url);
  };
  const commands = `${setup.command}\nnpx memindex doctor`;
  return (
    <section className="docs-chooser" aria-labelledby="choose-agent">
      <div className="docs-chooser-top">
        <div>
          <h2 id="choose-agent">Which agent do you use?</h2>
          <p>Pick yours. See just the steps you need.</p>
        </div>
        <label>
          <span className="sr-only">Your agent</span>
          <select
            aria-label="Your agent"
            value={slug}
            onChange={(event) => select(event.target.value)}
          >
            {agents.map((agent) => (
              <option key={agent.slug} value={agent.slug}>
                {agent.title.replace(/^MemIndex for /, "")}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="docs-agent-steps" key={slug}>
        {setup.command && (
          <p className="docs-setup">
            Install your agent first. Choose <strong>Worker</strong> in the
            installer for memory on this computer. Choose your note-writing
            service and complete its account or key setup.
          </p>
        )}
        {setup.beforeHtml && (
          <div
            className="docs-prose docs-setup"
            dangerouslySetInnerHTML={{ __html: setup.beforeHtml }}
          />
        )}
        {setup.command && (
          <div className="docs-command">
            <pre>
              <code>{commands}</code>
            </pre>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(commands);
                  setCopy("Copied");
                } catch {
                  setCopy("Select the commands to copy them.");
                }
              }}
            >
              Copy commands
            </button>
            <span role="status">{copy}</span>
          </div>
        )}
        <div
          className="docs-prose docs-setup"
          dangerouslySetInnerHTML={{ __html: setup.html }}
        />
        <Link className="docs-guide-link" to={page.path}>
          Read the {page.title.replace(/^MemIndex for /, "")} guide{" "}
          <span aria-hidden="true">↗</span>
        </Link>
      </div>
      <noscript>
        <p>
          To choose a different agent without JavaScript, open its guide in the
          documentation navigation.
        </p>
      </noscript>
    </section>
  );
}

export function DocsSearch() {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const results = tokens.length
    ? docs
        .map((page) => {
          const haystack = `${page.title} ${page.text}`.toLowerCase();
          const score = tokens.every((token) => haystack.includes(token))
            ? tokens.reduce(
                (sum, token) =>
                  sum + (page.title.toLowerCase().includes(token) ? 5 : 1),
                0,
              )
            : 0;
          const at = page.text.toLowerCase().indexOf(tokens[0]);
          return {
            page,
            score,
            excerpt: page.text.slice(
              Math.max(0, at - 45),
              Math.max(0, at - 45) + 150,
            ),
          };
        })
        .filter((result) => result.score)
        .sort((a, b) => b.score - a.score)
    : [];
  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key === "k") {
        event.preventDefault();
        input.current?.focus();
        setOpen(true);
      }
    }
    document.addEventListener("keydown", shortcuts);
    return () => document.removeEventListener("keydown", shortcuts);
  }, []);
  return (
    <div
      className="docs-search"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          input.current?.focus();
          setOpen(false);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <label htmlFor="docs-search">Search the docs</label>
      <div className="docs-search-field">
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
        >
          <circle cx="10" cy="10" r="6" />
          <path d="m15 15 5 5" />
        </svg>
        <input
          id="docs-search"
          ref={input}
          type="search"
          placeholder="Find a page or a command…"
          autoComplete="off"
          value={query}
          aria-controls={open && tokens.length ? "docs-results" : undefined}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
        />
        <kbd>⌘ K</kbd>
      </div>
      {open && tokens.length > 0 && (
        <div className="docs-results" id="docs-results">
          <p role="status">
            {results.length
              ? `${results.length} matching ${results.length === 1 ? "page" : "pages"}`
              : "No pages found. Try an agent name or a shorter phrase."}
          </p>
          <ul>
            {results.map(({ page, excerpt }) => (
              <li key={page.slug}>
                <Link
                  to={page.path}
                  onClick={() => {
                    setOpen(false);
                    setQuery("");
                  }}
                >
                  <strong>{page.title}</strong>
                  <span>{excerpt}…</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <noscript>
        <p>Use the page links below to browse all guides.</p>
      </noscript>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { Link, NavLink } from "react-router";
import { CHECKOUT } from "@/lib/checkout";

const NAV = [
  { to: "/how-it-works", label: "How it works" },
  { to: "/hosting", label: "Hosting" },
  { to: "/integrations", label: "Integrations" },
  { to: "/pricing", label: "Pricing" },
  { to: "/self-host", label: "Self-host" },
];

function OwlMark() {
  return (
    <svg
      className="wordmark-owl"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="currentColor"
    >
      <path
        fillRule="evenodd"
        d="m4.2.8 3 1.8c2.6-1 6.5-1 9.2 0l3-1.8-.3 4c.7 1.1 1 2.2 1 3.4 0 1.1-.3 2.2-.8 3.1 1.2 2 1.7 3.7 1.4 5.3-.4 2.6-2.6 4.2-5.9 4.9l-.9 1.8-3.3-1-3.1 1-.6-2.4c-2.7-1.5-4.3-3.8-4.3-6.7 0-1.6.5-3 1.3-4.3a6.8 6.8 0 0 1-.4-5.1L4.2.8Zm1.7 3.9c-.5 3.1.5 5 2.6 5 2 0 3-1.9 2.4-4.3-1.4-.7-3.1-1-5-.7Zm11.9 0c-1.9-.3-3.6 0-5 .7-.6 2.4.4 4.3 2.4 4.3 2.1 0 3.1-1.9 2.6-5ZM10.5 10l1.3 1.9 1.3-1.9h-2.6Zm6.9 1.5c-1 1.2-1.4 2.3-1.9 3.5-.8 1.9-1.7 3.2-3.2 4.6 4.5-.4 6.7-3.6 5.1-8.1Z"
      />
      <path d="M9.4 7.1a.95.95 0 1 1-1.9 0 .95.95 0 0 1 1.9 0Zm6.7 0a.95.95 0 1 1-1.9 0 .95.95 0 0 1 1.9 0Z" />
    </svg>
  );
}

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    navigation.current?.querySelector("a")?.focus();
    function close(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        menuButton.current?.focus();
      }
    }
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);

  return (
    <header className="site-header">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="container header-inner">
        <Link
          to="/"
          className="wordmark"
          aria-label="MemIndex home"
          onClick={() => setOpen(false)}
        >
          <OwlMark />
          MemIndex<span aria-hidden="true">.</span>
        </Link>
        <nav
          ref={navigation}
          id="main-navigation"
          aria-label="Main"
          className={"header-nav" + (open ? " is-open" : "")}
        >
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} onClick={() => setOpen(false)}>
              {item.label}
            </NavLink>
          ))}
          <a href="https://wiki.memindex.ai" onClick={() => setOpen(false)}>
            Docs
          </a>
          <a href={CHECKOUT.lite} className="button button-primary menu-trial">
            Start free trial
          </a>
        </nav>
        <div className="header-controls">
          <a href={CHECKOUT.lite} className="button button-primary">
            Start free trial <span aria-hidden="true">↗</span>
          </a>
          <button
            ref={menuButton}
            className="menu-toggle"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="main-navigation"
            onClick={() => setOpen(!open)}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <path d={open ? "M6 6l12 12M6 18L18 6" : "M4 8h16M4 16h16"} />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-main">
          <div className="footer-brand">
            <Link to="/" className="wordmark">
              <OwlMark />
              MemIndex<span aria-hidden="true">.</span>
            </Link>
            <p>
              A little memory.
              <br />A lot of forward motion.
            </p>
            <a className="footer-contact" href="mailto:hello@memindex.ai">
              Say hello <span aria-hidden="true">↗</span>
            </a>
          </div>
          <nav className="footer-col" aria-label="Product">
            <h2>Make yourself at home</h2>
            <Link to="/how-it-works">How it works</Link>
            <Link to="/hosting">Hosting</Link>
            <Link to="/pricing">Pricing</Link>
            <Link to="/integrations">Integrations</Link>
            <Link to="/self-host">Self-host</Link>
            <a href="https://wiki.memindex.ai">Docs</a>
          </nav>
          <nav className="footer-col" aria-label="Company and policies">
            <h2>A little more context</h2>
            <Link to="/about">About us</Link>
            <Link to="/privacy">Privacy</Link>
            <Link to="/terms">Terms</Link>
            <a href="mailto:hello@memindex.ai">hello@memindex.ai</a>
          </nav>
        </div>
        <div className="footer-bottom">
          <p>© 2026 MemIndex</p>
          <p>
            Built by{" "}
            <a href="https://github.com/smashingtags" rel="noopener">
              @smashingtags
            </a>{" "}
            and the open-source community.
          </p>
        </div>
        <div className="footer-word" aria-hidden="true">
          MemIndex.
        </div>
      </div>
    </footer>
  );
}

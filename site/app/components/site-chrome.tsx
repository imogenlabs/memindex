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

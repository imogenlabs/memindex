import { useEffect, useRef, useState } from "react";
import { Link, NavLink } from "react-router";
import { CHECKOUT } from "@/lib/checkout";

const NAV = [
  { to: "/pricing", label: "Pricing" },
  { to: "/hosting", label: "Hosting" },
  { to: "/self-host", label: "Self-host" },
  { to: "/about", label: "About" },
];

function ThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark" | null>(null);
  function toggle() {
    const current =
      document.documentElement.dataset.theme ||
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    setTheme(next);
  }
  return (
    <button
      className="theme-toggle"
      onClick={toggle}
      aria-label={
        theme ? "Switch to " + (theme === "dark" ? "light" : "dark") + " theme" : "Switch color theme"
      }
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
      </svg>
    </button>
  );
}

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const navigation = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) navigation.current?.querySelector("a")?.focus();
  }, [open]);

  return (
    <header className="site-header" onKeyDown={(event) => {
      if (open && event.key === "Escape") {
        setOpen(false);
        menuButton.current?.focus();
      }
    }}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="container header-inner">
        <Link to="/" className="wordmark" aria-label="MemIndex home" onClick={() => setOpen(false)}>
          MemIndex
        </Link>
        <nav ref={navigation} id="main-navigation" aria-label="Main" className={"header-nav" + (open ? " is-open" : "")}>
          <a href={CHECKOUT.lite} className="button button-primary menu-trial" onClick={() => setOpen(false)}>
            Start free trial
          </a>
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} onClick={() => setOpen(false)}>
              {item.label}
            </NavLink>
          ))}
          <div className="menu-theme"><span>Color theme</span><ThemeToggle /></div>
        </nav>
        <div className="header-controls">
          <ThemeToggle />
          <a href={CHECKOUT.lite} className="button button-primary">
            Start free trial
          </a>
          <button
            ref={menuButton}
            className="menu-toggle"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="main-navigation"
            onClick={() => setOpen(!open)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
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
              MemIndex
            </Link>
            <p>Memory for Claude Code and Codex.</p>
          </div>
          <nav className="footer-col" aria-label="Product">
            <h2>The product</h2>
            <Link to="/#how-it-works">How it works</Link>
            <Link to="/pricing">Pricing</Link>
            <Link to="/hosting">Hosting</Link>
            <Link to="/self-host">Self-host</Link>
          </nav>
          <nav className="footer-col" aria-label="Company and policies">
            <h2>Behind MemIndex</h2>
            <Link to="/about">About</Link>
            <Link to="/privacy">Privacy policy</Link>
            <Link to="/terms">Terms of use</Link>
          </nav>
        </div>
        <div className="footer-bottom">
          <p>Made by Imogen Labs. Built on claude-mem.</p>
          <a className="text-link" href="mailto:hello@memindex.ai">hello@memindex.ai</a>
          <p>Free software. Apache 2.0.</p>
        </div>
      </div>
    </footer>
  );
}

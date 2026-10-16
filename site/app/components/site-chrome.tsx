import { Link, NavLink } from "react-router";

import { cn } from "@/lib/utils";

const NAV = [
  { to: "/pricing", label: "Pricing" },
  { to: "/hosting", label: "Hosting" },
  { to: "/self-host", label: "Self-host" },
  { to: "/about", label: "About" },
];

export function SiteHeader() {
  return (
    <header className="border-b">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 sm:px-6">
        <Link to="/" className="text-lg font-semibold tracking-tight" aria-label="MemIndex home">
          MemIndex
        </Link>
        <nav aria-label="Main" className="-mx-2 flex items-center">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                cn(
                  "rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground",
                  isActive && "bg-secondary font-medium text-foreground",
                )
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </header>
  );
}

const FOOTER = [
  { to: "/", label: "Home" },
  { to: "/pricing", label: "Pricing" },
  { to: "/hosting", label: "Hosting" },
  { to: "/self-host", label: "Self-host" },
  { to: "/about", label: "About" },
  { to: "/privacy", label: "Privacy" },
  { to: "/terms", label: "Terms" },
];

export function SiteFooter() {
  return (
    <footer className="border-t">
      <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-10 text-sm text-muted-foreground sm:px-6 md:flex-row md:items-start md:justify-between">
        <div className="max-w-sm space-y-2">
          <p className="font-semibold text-foreground">MemIndex</p>
          <p>Memory for AI coding agents. Free to run yourself, under the Apache 2.0 license.</p>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-x-10 gap-y-2 sm:grid-cols-3">
          {FOOTER.map((item) => (
            <Link key={item.to} to={item.to} className="hover:text-foreground">
              {item.label}
            </Link>
          ))}
        </nav>
      </div>
    </footer>
  );
}

import type * as React from "react";
import { cn } from "@/lib/utils";

export function PageHeader({
  eyebrow,
  title,
  children,
}: {
  eyebrow?: string;
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <section className="container page-hero">
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h1 className="display">{title}</h1>
      {children && <div className="lead">{children}</div>}
    </section>
  );
}

export function Section({
  title,
  intro,
  children,
  className,
  id,
}: {
  title?: string;
  intro?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={cn("container standard-section", className)}>
      {title && <h2 className="section-heading">{title}</h2>}
      {intro && <div className="standard-section-intro">{intro}</div>}
      {children && <div className="standard-section-body">{children}</div>}
    </section>
  );
}

export function Prose({ children }: { children: React.ReactNode }) {
  return (
    <div className="container legal-prose">
      <aside className="legal-aside">
        <nav aria-label="Policy navigation">
          <a href="/privacy">Privacy policy</a>
          <a href="/terms">Terms of use</a>
          <a href="/hosting">About hosting</a>
        </nav>
      </aside>
      <article className="legal-body">{children}</article>
    </div>
  );
}

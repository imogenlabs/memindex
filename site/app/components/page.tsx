import type * as React from "react";

import { cn } from "@/lib/utils";

export function PageHeader({ eyebrow, title, children }: { eyebrow?: string; title: string; children?: React.ReactNode }) {
  return (
    <section className="mx-auto max-w-5xl px-4 pt-16 pb-12 sm:px-6 sm:pt-24">
      {eyebrow ? <p className="mb-4 font-mono text-xs tracking-wide text-muted-foreground uppercase">{eyebrow}</p> : null}
      <h1 className="max-w-3xl text-4xl font-semibold sm:text-5xl">{title}</h1>
      {children ? <div className="mt-6 max-w-2xl text-lg leading-relaxed text-muted-foreground">{children}</div> : null}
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
    <section id={id} className={cn("mx-auto max-w-5xl border-t px-4 py-14 sm:px-6", className)}>
      {title ? <h2 className="max-w-2xl text-2xl font-semibold sm:text-3xl">{title}</h2> : null}
      {intro ? <div className="mt-4 max-w-2xl leading-relaxed text-muted-foreground">{intro}</div> : null}
      {children ? <div className={cn(intro ? "mt-10" : title ? "mt-6" : undefined)}>{children}</div> : null}
    </section>
  );
}

// Long-form pages (privacy, terms) read as one column of plain text.
export function Prose({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-5xl px-4 pb-20 sm:px-6">
      <div className="max-w-2xl space-y-10 leading-relaxed text-muted-foreground [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-foreground [&_li]:ml-5 [&_li]:list-disc [&_p+p]:mt-3 [&_ul]:mt-3 [&_ul+p]:mt-4 [&_ul]:space-y-1.5">
        {children}
      </div>
    </div>
  );
}

export function DraftNotice({ children }: { children: React.ReactNode }) {
  return (
    <div role="note" className="mx-auto max-w-5xl px-4 pb-10 sm:px-6">
      <p className="card-surface max-w-2xl rounded-lg border bg-card px-4 py-3 text-sm">{children}</p>
    </div>
  );
}

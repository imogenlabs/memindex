import type { MetaDescriptor } from "react-router";

export const SITE_URL = "https://memindex.ai";
export const SITE_NAME = "MemIndex";

// One spelling of every page's address, shared by the meta tags and the
// sitemap: the root is "https://memindex.ai/", every other page has no
// trailing slash.
export function canonicalFor(path: string): string {
  return path === "/" ? `${SITE_URL}/` : `${SITE_URL}${path.replace(/\/+$/, "")}`;
}

type PageMeta = {
  path: string;
  title: string;
  description: string;
  jsonLd?: Record<string, unknown>[];
};

export function pageMeta({ path, title, description, jsonLd = [] }: PageMeta): MetaDescriptor[] {
  const url = canonicalFor(path);
  const image = new URL("/brand/social-card.png", SITE_URL).href;
  return [
    { title },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    { property: "og:type", content: "website" },
    { property: "og:site_name", content: SITE_NAME },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:url", content: url },
    { property: "og:locale", content: "en_US" },
    { property: "og:image", content: image },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:image", content: image },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
    ...[
      {
        "@context": "https://schema.org",
        "@type": "WebPage",
        name: title,
        description,
        url,
        isPartOf: { "@type": "WebSite", name: SITE_NAME, url: `${SITE_URL}/` },
      },
      ...jsonLd,
    ].map((data) => ({ "script:ld+json": data })),
  ];
}

# MemIndex brand assets

The approved owl is the face of Nib, the little owl on the site. Its original silhouette is preserved.

| File | Purpose |
| --- | --- |
| `memindex-owl.svg` | Single-colour owl, `24×24` viewBox, `fill="currentColor"`; inherits its surrounding text colour when used inline. |
| `favicon.svg` | White owl on an ink rounded square; `32×32` viewBox, checked at 16px. |
| `favicon-32.png` | 32×32 favicon, rendered from `favicon.svg`. |
| `favicon-180.png` | 180×180 Apple touch icon, rendered from `favicon.svg`. |
| `favicon-512.png` | 512×512 icon, rendered from `favicon.svg`. |
| `social-card.png` | 1200×630 social card: owl, MemIndex and “Never start from zero again.” |

Colours: ink **#14213d**, light background **#f7f9ff**, white **#ffffff**. The favicon's corners are transparent outside the rounded square. The social card uses Arial Black for the name and Arial for the tagline.

PNGs were rendered with headless Chrome at a device scale factor of 1, using small local HTML files. The icon renders all use the same favicon SVG; the social card uses the same owl paths as the standalone SVG.

The approved owl is inline in the header and footer wordmarks in `app/components/site-chrome.tsx`. Tune both with `--owl-size` in `app/app.css` (26px desktop, 24px phone). Root head links use the SVG favicon, 32px PNG fallback and 180px touch icon. The shared `app/lib/seo.ts` helper sets the social card's absolute URL for Open Graph and Twitter large-image previews on every prerendered page.

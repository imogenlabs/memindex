# memindex.ai: static pages built ahead of time, served by nginx.
# One image for every environment. Nothing in the HTML changes per
# environment; a preview host adds its own X-Robots-Tag in its proxy, never here.
#
# Build context is site/. It has no git history, so sitemap lastmod falls back
# to the build date here; CI's build (full history) carries the real dates.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build && node scripts/check-indexable.mjs

FROM nginx:1.30.0-alpine3.23-slim
COPY --from=build /app/build/client /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.inc /etc/nginx/conf.d/security-headers.inc
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
CMD ["nginx", "-g", "daemon off;"]

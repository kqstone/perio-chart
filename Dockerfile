# Single-image deployment: frontend + backend + PostgreSQL in one
# container, one exposed HTTP port. Data lives on the /data volume
# (Postgres cluster in /data/pg, backups in /data/backups).

# ---- build frontend (and the npm package it bundles) ----
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile \
 && VITE_BASE=/app/ pnpm --filter @kqstone/perio-chart-web run build \
 && pnpm --filter @kqstone/perio-chart-website run build

# ---- runtime: postgres + node ----
FROM postgres:17-alpine
RUN apk add --no-cache nodejs npm tini su-exec wget

WORKDIR /app
COPY --from=build /repo/apps/web/dist ./dist
COPY --from=build /repo/apps/website/dist ./website
COPY apps/web/server ./server
# Only the pg driver is needed at runtime; take its version range from
# apps/web/package.json so it cannot drift from the workspace lockfile.
COPY apps/web/package.json /tmp/web-package.json
RUN PG_RANGE="$(node -e "console.log(require('/tmp/web-package.json').dependencies.pg)")" \
 && npm install --prefix /app --no-save --omit=dev "pg@${PG_RANGE}" \
 && rm -rf /root/.npm /tmp/web-package.json && apk del npm

COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY docker/perio-backup /usr/local/bin/perio-backup
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/perio-backup

ENV PORT=8080 \
    HOST=0.0.0.0 \
    PERIO_DB_DRIVER=postgres \
    PERIO_AUTH_MODE=local \
    PERIO_STATIC_DIR=/app/dist \
    PERIO_WEBSITE_DIR=/app/website

EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/entrypoint.sh"]

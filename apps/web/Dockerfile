# Web image: website (/) + workbench (/app/) behind nginx, /api/ proxied
# to the api service. Build context is the repo root.
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/perio-chart/package.json packages/perio-chart/
COPY packages/perio-voice/package.json packages/perio-voice/
COPY packages/dsl-ext-runtime/package.json packages/dsl-ext-runtime/
COPY apps/web/package.json apps/web/
COPY apps/website/package.json apps/website/
COPY apps/playground/package.json apps/playground/
COPY apps/mobile/package.json apps/mobile/
RUN pnpm install --frozen-lockfile --filter @kqstone/perio-chart-web... --filter @kqstone/perio-chart-website
COPY packages/perio-chart packages/perio-chart
COPY packages/perio-voice packages/perio-voice
COPY packages/dsl-ext-runtime packages/dsl-ext-runtime
COPY apps/web apps/web
COPY apps/website apps/website
RUN pnpm --filter @kqstone/perio-chart-website run build \
    && VITE_BASE=/app/ pnpm --filter @kqstone/perio-chart-web run build

FROM nginx:1.27-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/website/dist /usr/share/nginx/html/website
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html/app
EXPOSE 80

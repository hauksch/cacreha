# casecreationharness — production app image (builds with podman).
#
#   podman build -t cch-app .
#
# Multi-stage: builder compiles TypeScript + web bundle with dev deps,
# runtime installs production dependencies only and runs the server via tsx
# (same entrypoint as `npm start`). Data lives in /data (volume).

FROM docker.io/library/node:22-alpine AS build
WORKDIR /app

# Dependency manifests first for layer caching; --ignore-scripts is the
# supply-chain gate (see docs/dependencies.md — the tree has none anyway).
COPY package.json package-lock.json ./
COPY packages/domain/package.json packages/domain/
COPY packages/ingest/package.json packages/ingest/
COPY packages/agent/package.json packages/agent/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build

FROM docker.io/library/node:22-alpine AS runtime
ENV NODE_ENV=production
ENV CCH_DATA_DIR=/data
ENV CCH_PORT=8080
ENV CCH_WEB_DIST=/app/packages/web/dist
ENV CCH_LOG_LEVEL=info
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/domain/package.json packages/domain/
COPY packages/ingest/package.json packages/ingest/
COPY packages/agent/package.json packages/agent/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# Server + workspace sources run through tsx; the web bundle is prebuilt.
COPY packages/domain/src packages/domain/src
COPY packages/ingest/src packages/ingest/src
COPY packages/agent/src packages/agent/src
COPY packages/server/src packages/server/src
COPY --from=build /app/packages/web/dist packages/web/dist

RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "node_modules/tsx/dist/cli.mjs", "packages/server/src/index.ts"]

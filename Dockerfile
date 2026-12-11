FROM node:25-bookworm-slim AS node

FROM --platform=$BUILDPLATFORM golang:1.27-bookworm AS node-builder
ARG TARGETOS=linux
ARG TARGETARCH
ARG LARES_VERSION=0.1.0
ARG BUILD_FLEET_DIST=0
WORKDIR /src/node
COPY node/ ./
RUN mkdir -p /out/node-dist \
    && target_arch="${TARGETARCH:-$(go env GOARCH)}" \
    && CGO_ENABLED=0 GOOS="${TARGETOS}" GOARCH="${target_arch}" go build -trimpath -ldflags "-s -w -X main.version=${LARES_VERSION}" -o /out/lares-node ./cmd/lares-node \
    && if [ "${BUILD_FLEET_DIST}" = "1" ]; then \
         VERSION="${LARES_VERSION}" ./build.sh && cp -R dist/. /out/node-dist/; \
       else \
         cp /out/lares-node "/out/node-dist/lares-node-${TARGETOS}-${target_arch}" \
         && printf '%s\n' "${LARES_VERSION}" > /out/node-dist/VERSION; \
       fi

FROM oven/bun:1.4.2 AS workspace
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json ./server/
COPY apps/mobile/package.json ./apps/mobile/
COPY apps/web/package.json ./apps/web/
COPY packages/api-client/package.json ./packages/api-client/
COPY packages/api-mocks/package.json ./packages/api-mocks/
COPY packages/client-core/package.json ./packages/client-core/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/dsh-plugin/package.json ./packages/dsh-plugin/
COPY packages/tokens/package.json ./packages/tokens/
COPY packages/ui-kit/package.json ./packages/ui-kit/

FROM workspace AS web
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY apps/web ./apps/web
COPY packages ./packages
RUN bun run build:web

FROM workspace AS server-deps
RUN bun install --frozen-lockfile --production --filter @yeisme/lares-server

# Target 1: Gateway-agnostic static Web frontend (Caddy v2)
FROM caddy:2-alpine AS lares-web
ARG LARES_VERSION=0.1.0
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Lares Web Gateway" \
      org.opencontainers.image.source="https://github.com/yeisme/lares" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${LARES_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}"
ENV LARES_API_UPSTREAM=api:8787
COPY --from=web /app/apps/web/dist /srv
COPY deploy/gateway/Caddyfile /etc/caddy/Caddyfile
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/gateway-healthz >/dev/null || exit 1

# Target 2: Headless API control plane + lares-node (no static web assets)
FROM oven/bun:1.4.2 AS lares-api
ARG LARES_VERSION=0.1.0
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Lares API" \
      org.opencontainers.image.source="https://github.com/yeisme/lares" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${LARES_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}"
WORKDIR /app/server
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    LARES_SERVE_STATIC=false \
    PA_BLOB_DIR=/data/blobs \
    PA_DATA_DIR=/data/state \
    LARES_STATE_DIR=/data/state \
    LARES_NODE_BIN=/usr/local/bin/lares-node \
    LARES_NODE_DIST=/app/node-dist
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*
COPY --from=server-deps /app /app
COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY server/src ./src
COPY server/fixtures ./fixtures
COPY --from=node-builder /out/lares-node /usr/local/bin/lares-node
COPY --from=node-builder /out/node-dist /app/node-dist
RUN install -d -o bun -g bun /data/blobs /data/state
USER bun
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS --max-time 4 http://127.0.0.1:8787/readyz >/dev/null
CMD ["bun", "run", "src/main.ts"]

# Target 3 (default): Single-container All-in-One (API + embedded Web + PGlite + lares-node)
FROM oven/bun:1.4.2 AS lares-aio
ARG LARES_VERSION=0.1.0
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Lares" \
      org.opencontainers.image.source="https://github.com/yeisme/lares" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${LARES_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}"
WORKDIR /app/server
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    LARES_SERVE_STATIC=true \
    WEB_DIST_DIR=/app/web-dist \
    PA_PERSISTENCE=pglite \
    PA_BLOB_DIR=/data/blobs \
    PA_DATA_DIR=/data/state \
    LARES_STATE_DIR=/data/state \
    LARES_NODE_BIN=/usr/local/bin/lares-node \
    LARES_NODE_DIST=/app/node-dist
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*
COPY --from=server-deps /app /app
COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY server/src ./src
COPY server/fixtures ./fixtures
COPY --from=web /app/apps/web/dist /app/web-dist
COPY --from=node-builder /out/lares-node /usr/local/bin/lares-node
COPY --from=node-builder /out/node-dist /app/node-dist
RUN install -d -o bun -g bun /data/blobs /data/state
USER bun
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS --max-time 4 http://127.0.0.1:8787/healthz >/dev/null
CMD ["bun", "run", "src/main.ts"]

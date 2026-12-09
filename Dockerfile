# syntax=docker/dockerfile:1

# ── Build ────────────────────────────────────────────────────────────────────
FROM node:24-bookworm-slim AS builder

WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/gateway/package.json packages/gateway/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/desktop/package.json packages/desktop/package.json

# Install only the server-side workspaces; desktop/electron is not needed.
RUN npm ci --workspace @nero/core --workspace @nero/gateway --workspace @nero/cli --include-workspace-root

COPY packages/core packages/core
COPY packages/gateway packages/gateway

RUN npm run build -w @nero/core && npm run build -w @nero/gateway

# ── Runtime ──────────────────────────────────────────────────────────────────
FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production \
    NERO_HOME=/data \
    NERO_WORKSPACE=/workspace \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/gateway/package.json packages/gateway/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/desktop/package.json packages/desktop/package.json

RUN npm ci --omit=dev --workspace @nero/core --workspace @nero/gateway \
    && npm cache clean --force

COPY --from=builder /app/packages/core/dist packages/core/dist
COPY --from=builder /app/packages/gateway/dist packages/gateway/dist

RUN mkdir -p /data /workspace && chown -R node:node /data /workspace /app

USER node

VOLUME ["/data", "/workspace"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "if(process.env.NERO_API_ENABLED!=='true')process.exit(0);fetch('http://127.0.0.1:'+(process.env.NERO_API_PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "packages/gateway/dist/index.js"]

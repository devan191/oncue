# One file, three images: docker build --target api|agent|web .
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
# The agent's media library checks TLS certificates against the system store.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@10.28.0
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm fetch
COPY . .
ENV STANDALONE=1
RUN pnpm install --offline --frozen-lockfile && pnpm build \
  && pnpm --filter @interject/api deploy --prod --legacy /out/api \
  && pnpm --filter @interject/agent deploy --prod --legacy /out/agent

FROM base AS api
ENV NODE_ENV=production MIGRATIONS_DIR=/app/migrations
WORKDIR /app
COPY --from=build /out/api/node_modules ./node_modules
COPY --from=build /out/api/package.json ./
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/packages/db/migrations ./migrations
COPY --from=build /repo/apps/api/assets ./assets
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s CMD ["node", "-e", "fetch('http://localhost:4000/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

FROM base AS agent
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/agent/node_modules ./node_modules
COPY --from=build /out/agent/package.json ./
COPY --from=build /repo/apps/agent/dist ./dist
COPY --from=build /repo/apps/agent/models ./models
COPY --from=build /repo/apps/agent/scripts ./scripts
# Filled by scripts/voice-setup.mjs, and kept in a volume.
RUN mkdir -p models/voice && chown node:node models/voice
USER node
EXPOSE 4100
HEALTHCHECK --interval=10s --timeout=3s CMD ["node", "-e", "fetch('http://localhost:4100/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

FROM base AS web
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s CMD ["node", "-e", "fetch('http://localhost:3000/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]

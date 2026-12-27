# syntax=docker/dockerfile:1
# Production image (deploy/compose.yaml, docs/deploy.md). CI takes its Bun version from here.
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS base
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./

# The page is plain files, so it is built on the builder's own processor.
FROM --platform=$BUILDPLATFORM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS page
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile
COPY index.html vite.config.ts tsconfig.json ./
COPY public public
COPY src src
RUN bunx --bun vite build

FROM base AS deps
RUN bun install --frozen-lockfile --production

FROM base
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production BIND_HOST=0.0.0.0 PORT=8790 DATA_DIR=/data
COPY --from=deps /app/node_modules node_modules
COPY --from=page /app/dist dist
COPY tsconfig.json ./
COPY public/house-brains.json public/
COPY src/core src/core
COPY src/store src/store
# The server packs the agent kit from its source.
COPY src/workers src/workers
COPY kit kit
COPY server server
COPY scripts/backup-db.ts scripts/
# The deploy script reads the Compose file from the image it deploys.
COPY deploy/compose.yaml deploy/
USER bun
EXPOSE 8790
CMD ["bun", "server/main.ts"]

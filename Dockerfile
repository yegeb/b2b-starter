# syntax=docker/dockerfile:1.7
#
# Release images for the Medusa backend and the Next.js storefront.
#
#   backend     Medusa production build (.medusa/server) with its production
#               dependencies. The API, the worker and the release migration
#               job use this one image:
#                 API:       MEDUSA_WORKER_MODE=server, command `medusa start`
#                 worker:    MEDUSA_WORKER_MODE=worker, command `medusa start`
#                 migration: command `medusa db:migrate`
#   storefront  Next.js standalone production server with the dependencies
#               that the build traced, started with `node start-standalone.js`
#               on port 8000.
#
# The build stages use the full Node image; the runtime stages use the slim
# image and run as the unprivileged `node` user. No stage reads a .env file or
# a secret. The storefront build embeds only public NEXT_PUBLIC_* values.
# Use scripts/build-release-images.mjs to build both for linux/amd64.
#
# Node.js 24 LTS (#312): a newer V8, and an AsyncLocalStorage that no longer
# runs an async hook for each promise. Medusa and MikroORM use
# AsyncLocalStorage in every request. The build and runtime
# stages use the same major version, because the build compiles the native
# addon msgpackr-extract for the Node.js that runs it.

ARG NODE_BUILD_IMAGE=node:24.23.0-bookworm@sha256:9a870218441ce75f25e49dff2ab2a8eefd47004b77da810b4b51986adf4cffcc
ARG NODE_RUNTIME_IMAGE=node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

FROM ${NODE_BUILD_IMAGE} AS dependencies
WORKDIR /workspace
RUN corepack enable
COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/storefront/package.json apps/storefront/package.json
RUN --mount=type=cache,id=b2b-pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
    && pnpm install --frozen-lockfile --filter @b2b-starter/backend --filter @b2b-starter/storefront

FROM dependencies AS backend-build
ENV MEDUSA_DISABLE_TELEMETRY=true
COPY apps/backend apps/backend
# `medusa build` writes the server and the Admin assets to .medusa/server.
# `pnpm deploy --prod` resolves the production dependencies from the lockfile
# into a self-contained node_modules directory for that build.
# prune-runtime-dependencies.mjs then removes the Admin build tools and the
# Admin extension libraries, which the build bundled into the Admin assets.
# It stops the build when a kept file of node_modules or .medusa/server
# imports a removed package.
# The image serves only those built assets: it cannot run the Admin
# development server (NODE_ENV=development). The last command checks that the
# Admin server of `medusa start`, the copy that @medusajs/medusa resolves,
# still loads and finds the assets.
RUN --mount=type=cache,id=b2b-pnpm-store,target=/pnpm/store \
    pnpm --filter @b2b-starter/backend build \
    && test -f apps/backend/.medusa/server/public/admin/index.html \
    && pnpm --filter @b2b-starter/backend deploy --prod /deploy/backend \
    && node apps/backend/scripts/prune-runtime-dependencies.mjs /deploy/backend apps/backend/.medusa/server \
    && cd /deploy/backend \
    && node -e 'const medusa = require.resolve("@medusajs/medusa/package.json"); require(require.resolve("@medusajs/admin-bundler", { paths: [medusa] })).serve({ outDir: process.argv[1] })' \
      /workspace/apps/backend/.medusa/server/public/admin

FROM ${NODE_RUNTIME_IMAGE} AS backend
ENV NODE_ENV=production \
    MEDUSA_DISABLE_TELEMETRY=true \
    PATH=/app/node_modules/.bin:$PATH
WORKDIR /app
# The runtime needs only node. Remove the package managers of the base image.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    /usr/local/bin/corepack
COPY --from=backend-build /deploy/backend/node_modules ./node_modules
COPY --from=backend-build /workspace/apps/backend/.medusa/server ./
USER node
EXPOSE 9000
CMD ["medusa", "start"]

FROM dependencies AS storefront-build
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_OUTPUT_STANDALONE=1
COPY apps/storefront apps/storefront
# Public values only. Next.js embeds them in the client bundle.
ARG NEXT_PUBLIC_MEDUSA_BACKEND_URL
ARG NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_DEFAULT_REGION=gb
ARG NEXT_PUBLIC_BASE_URL
# The build does not read the API, so it needs no API address or network path
# to the API. MEDUSA_BACKEND_URL is a runtime setting of each deployment.
ENV NEXT_PUBLIC_MEDUSA_BACKEND_URL=$NEXT_PUBLIC_MEDUSA_BACKEND_URL \
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=$NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY \
    NEXT_PUBLIC_DEFAULT_REGION=$NEXT_PUBLIC_DEFAULT_REGION \
    NEXT_PUBLIC_BASE_URL=$NEXT_PUBLIC_BASE_URL
# `next build` writes a standalone server with the traced dependencies to
# .next/standalone. Add the static assets, the public files and the start
# script with its environment check, as the standalone server does not load
# next.config.js. Move .next, with an empty cache directory, out of the
# standalone tree, so the runtime stage copies it once with its own owner.
RUN pnpm --filter @b2b-starter/storefront build \
    && app=apps/storefront/.next/standalone/apps/storefront \
    && test -f "$app/server.js" \
    && cp -R apps/storefront/.next/static "$app/.next/static" \
    && cp -R apps/storefront/public "$app/public" \
    && cp apps/storefront/start-standalone.js apps/storefront/check-env-variables.js "$app/" \
    && mkdir -p "$app/node_modules" \
    && cp -RL apps/storefront/node_modules/ansi-colors "$app/node_modules/ansi-colors" \
    && mkdir -p "$app/.next/cache" \
    && mv "$app/.next" /workspace/storefront-next

FROM ${NODE_RUNTIME_IMAGE} AS storefront
ARG NEXT_PUBLIC_MEDUSA_BACKEND_URL
ARG NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_DEFAULT_REGION=gb
ARG NEXT_PUBLIC_BASE_URL
# The start script checks the public values again when the server starts.
# MEDUSA_BACKEND_URL is a runtime setting of each deployment.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=8000 \
    HOSTNAME=0.0.0.0 \
    NEXT_PUBLIC_MEDUSA_BACKEND_URL=$NEXT_PUBLIC_MEDUSA_BACKEND_URL \
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=$NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY \
    NEXT_PUBLIC_DEFAULT_REGION=$NEXT_PUBLIC_DEFAULT_REGION \
    NEXT_PUBLIC_BASE_URL=$NEXT_PUBLIC_BASE_URL
# The runtime needs only node. Remove the package managers of the base image.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    /usr/local/bin/corepack
COPY --from=storefront-build /workspace/apps/storefront/.next/standalone /app
# Next.js writes regenerated pages and its data cache (.next/cache) under .next
# at run time, so the node user owns that directory only. The build stage
# moved .next out of the standalone tree, so it is copied once.
COPY --from=storefront-build --chown=node:node /workspace/storefront-next /app/apps/storefront/.next
WORKDIR /app/apps/storefront
USER node
EXPOSE 8000
CMD ["node", "start-standalone.js"]

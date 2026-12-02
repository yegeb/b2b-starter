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
#   storefront  Next.js production build with its production dependencies,
#               started with `next start -p 8000`.
#
# The build stages use the full Node image; the runtime stages use the slim
# image and run as the unprivileged `node` user. No stage reads a .env file or
# a secret. The storefront build embeds only public NEXT_PUBLIC_* values.
# Use scripts/build-release-images.mjs to build both for linux/amd64.

ARG NODE_BUILD_IMAGE=node:22.23.5-bookworm@sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e
ARG NODE_RUNTIME_IMAGE=node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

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
RUN --mount=type=cache,id=b2b-pnpm-store,target=/pnpm/store \
    pnpm --filter @b2b-starter/backend build \
    && test -f apps/backend/.medusa/server/public/admin/index.html \
    && pnpm --filter @b2b-starter/backend deploy --prod /deploy/backend

FROM ${NODE_RUNTIME_IMAGE} AS backend
ENV NODE_ENV=production \
    MEDUSA_DISABLE_TELEMETRY=true \
    PATH=/app/node_modules/.bin:$PATH
WORKDIR /app
COPY --from=backend-build /deploy/backend/node_modules ./node_modules
COPY --from=backend-build /workspace/apps/backend/.medusa/server ./
USER node
EXPOSE 9000
CMD ["medusa", "start"]

FROM dependencies AS storefront-build
ENV NEXT_TELEMETRY_DISABLED=1
COPY apps/storefront apps/storefront
# Public values only. Next.js embeds them in the client bundle.
ARG NEXT_PUBLIC_MEDUSA_BACKEND_URL
ARG NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_DEFAULT_REGION=gb
ARG NEXT_PUBLIC_BASE_URL
# The address that the build uses to reach the API. It can differ from the
# public URL when the build runs on another network.
ARG MEDUSA_BACKEND_URL
ENV MEDUSA_BACKEND_URL=$MEDUSA_BACKEND_URL \
    NEXT_PUBLIC_MEDUSA_BACKEND_URL=$NEXT_PUBLIC_MEDUSA_BACKEND_URL \
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=$NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY \
    NEXT_PUBLIC_DEFAULT_REGION=$NEXT_PUBLIC_DEFAULT_REGION \
    NEXT_PUBLIC_BASE_URL=$NEXT_PUBLIC_BASE_URL
RUN --mount=type=cache,id=b2b-pnpm-store,target=/pnpm/store \
    pnpm --filter @b2b-starter/storefront build \
    && rm -rf apps/storefront/.next/cache \
    && pnpm --filter @b2b-starter/storefront deploy --prod /deploy/storefront

FROM ${NODE_RUNTIME_IMAGE} AS storefront
ARG NEXT_PUBLIC_MEDUSA_BACKEND_URL
ARG NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_DEFAULT_REGION=gb
ARG NEXT_PUBLIC_BASE_URL
# next.config.js checks the public values again when the server starts.
# MEDUSA_BACKEND_URL is a runtime setting of each deployment.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PATH=/app/node_modules/.bin:$PATH \
    NEXT_PUBLIC_MEDUSA_BACKEND_URL=$NEXT_PUBLIC_MEDUSA_BACKEND_URL \
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=$NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY \
    NEXT_PUBLIC_DEFAULT_REGION=$NEXT_PUBLIC_DEFAULT_REGION \
    NEXT_PUBLIC_BASE_URL=$NEXT_PUBLIC_BASE_URL
WORKDIR /app
COPY --from=storefront-build /deploy/storefront/node_modules ./node_modules
COPY --from=storefront-build /workspace/apps/storefront/package.json /workspace/apps/storefront/next.config.js /workspace/apps/storefront/check-env-variables.js ./
COPY --from=storefront-build /workspace/apps/storefront/public ./public
# Next.js writes regenerated pages and its data cache under .next at run time.
COPY --from=storefront-build --chown=node:node /workspace/apps/storefront/.next ./.next
USER node
EXPOSE 8000
CMD ["next", "start", "-p", "8000"]

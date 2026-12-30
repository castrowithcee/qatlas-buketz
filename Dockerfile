# One image for app, worker, collab, reader and fetcher: all but the app override the command.
FROM node:22.24.0-alpine AS base
# Fixes of Alpine that are newer than the base image. Here, so that the notices name these versions.
RUN apk upgrade --no-cache
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# Development target for compose.override.example.yaml (source is mounted, not copied).
FROM deps AS dev
ENV NEXT_TELEMETRY_DISABLED=1
CMD ["npm", "run", "dev", "--", "--hostname", "0.0.0.0"]

FROM deps AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN npm run build && npm run build:worker && npm run build:collab && npm run build:converter && npm run build:cli && npm run build:reader && npm run build:fetcher \
    && node scripts/third-party-notices.mjs app THIRD-PARTY-NOTICES

FROM base AS runtime
# Nothing here runs a package manager.
RUN rm -r /usr/local/lib/node_modules /opt/yarn-* \
    && cd /usr/local/bin && rm npm npx corepack yarn yarnpkg
# Release version for /api/health; a build without the argument reports "dev". Not a secret.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# Bundled worker (pg included), independent of the standalone file tracing.
COPY --from=build --chown=node:node /app/dist/worker.js ./worker.js
# Bundled service for pages that are open.
COPY --from=build --chown=node:node /app/dist/collab.js ./collab.js
# Process for page conversions of all three, which look for it below their working directory.
COPY --from=build --chown=node:node /app/dist/page-converter.js ./dist/page-converter.js
# Bundled bootstrap command: docker compose exec app node create-admin.js --email <address>
COPY --from=build --chown=node:node /app/dist/create-admin.js ./create-admin.js
# Bundled reader service (pdfjs included); it runs without any secret, see compose.yaml.
COPY --from=build --chown=node:node /app/dist/reader.mjs ./reader.mjs
# Bundled fetcher for external link previews: the fetcher service runs node fetcher.js.
COPY --from=build --chown=node:node /app/dist/fetcher.js ./fetcher.js
COPY --from=build --chown=node:node /app/LICENSE /app/THIRD-PARTY-NOTICES ./
# A new volume mounted here takes over this owner, so that app and worker can write to it.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 3000
CMD ["node", "server.js"]

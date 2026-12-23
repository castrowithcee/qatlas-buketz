# One image for app, worker, collab and reader: all but the app override the command (node worker.js, node
# collab.js, node reader.mjs).
FROM node:22.23.4-alpine AS base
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
RUN npm run build && npm run build:worker && npm run build:collab && npm run build:converter && npm run build:cli && npm run build:reader

FROM base AS runtime
# Release version for /api/health; a build without the argument reports "dev". Not a secret.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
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
# A new volume mounted here takes over this owner, so that app and worker can write to it.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 3000
CMD ["node", "server.js"]

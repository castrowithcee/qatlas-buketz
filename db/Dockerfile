# Migration image: Flyway with the migrations baked in, run as the one-shot "migrate" service.
FROM redgate/flyway:13.2.0-alpine@sha256:606710589aa32b3e03402582b1c93a049f22f8b26a247893de8186703da1dd4a

COPY db/migrations /flyway/sql

# Commands of the services "backup" and "restore". The client has to match the major version of the
# db service; Alpine drops older minor versions, so the minor version cannot be pinned.
RUN apk add --no-cache postgresql18-client
COPY db/backup.sh db/restore.sh /usr/local/bin/

# Release version, part of the backup name and compared on restore; a build without the argument reports "dev".
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

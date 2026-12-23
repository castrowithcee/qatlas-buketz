# Migration image: Flyway with the migrations baked in, run as the one-shot "migrate" service.
FROM redgate/flyway:13.14.0-alpine@sha256:72c596e63ef00a9fa8620a4b40920745e15ce161521a37f3031e81460978c14d

COPY db/migrations /flyway/sql

# Commands of the services "backup" and "restore". The client has to match the major version of the
# db service; Alpine drops older minor versions, so the minor version cannot be pinned. curl checks
# the files in an S3 bucket on restore.
RUN apk add --no-cache postgresql18-client curl
COPY db/backup.sh db/restore.sh db/files.sh /usr/local/bin/

# A new volume mounted here takes over this owner, also when restore mounts it before the app does.
RUN mkdir -p /data/files && chown 1000:1000 /data/files

# Release version, part of the backup name and compared on restore; a build without the argument reports "dev".
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

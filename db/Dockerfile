# Migration image: Flyway with the migrations baked in, run as the one-shot "migrate" service.
# Open Source Edition: the images of redgate/flyway are under an EULA that forbids passing them on.
FROM flyway/flyway:13.15.0-alpine@sha256:56ecd1448d433845255ef64c7f467bc549c6ede036dcdd25761e8b1f6598662d AS flyway
# Only what a migration of PostgreSQL needs. The image brings many drivers and libraries under other
# licenses, so the rest is left behind in this stage. flyway-reports looks optional but is not: without
# it Flyway ends with 0 after a failed migration and hides the error.
RUN mkdir -p /out/lib/flyway /out/drivers /out/licenses \
    && cd /flyway \
    && cp -p flyway README.txt /out/ \
    && cp licenses/LICENSE.md /out/licenses/ \
    && cp drivers/postgresql-*.jar /out/drivers/ \
    && cp lib/jackson-annotations-*.jar lib/jackson-core-3.*.jar lib/jackson-databind-3.*.jar \
      lib/jackson-dataformat-toml-3.*.jar /out/lib/ \
    && cp lib/flyway/flyway-commandline-*.jar lib/flyway/flyway-command-mcp-*.jar \
      lib/flyway/flyway-core-*.jar lib/flyway/flyway-database-postgresql-*.jar \
      lib/flyway/flyway-reports-*.jar lib/flyway/flyway-verb-*.jar /out/lib/flyway/

FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS system
# bash runs the launcher of Flyway and the scripts below, which rely on the GNU coreutils. The client
# has to match the major version of the db service; Alpine drops older minor versions, so the minor
# version cannot be pinned. curl checks the files in an S3 bucket on restore.
RUN apk upgrade --no-cache && apk add --no-cache bash coreutils postgresql18-client curl
COPY --from=flyway /opt/java/openjdk /opt/java/openjdk
COPY --from=flyway /out /flyway
ENV JAVA_HOME=/opt/java/openjdk \
    LANG=en_US.UTF-8 \
    LANGUAGE=en_US:en \
    LC_ALL=en_US.UTF-8 \
    PATH=/flyway:/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /flyway

# The notices are written with Node, which the image itself does not have.
FROM node:22.24.0-alpine AS notices
COPY scripts/third-party-notices.mjs scripts/fetch-checked.mjs /notices/
COPY scripts/licenses /notices/licenses
# Two texts that name private addresses of their authors, which do not belong into this repository.
# Not with ADD, which ends the build at the first disturbed delivery.
RUN set -e; get() { \
      node /notices/fetch-checked.mjs "$1" \
        "https://raw.githubusercontent.com/spdx/license-list-data/v3.29.0/text/$2" \
        "/notices/licenses/spdx/$2"; \
    }; \
    get 272d1239bdcef73bb98bac206168ca1040bd4a31296755fadfb7515bcea18df3 curl.txt; \
    get 0a56dbabe7d2ff65dea26e8b795fe42c6204a192b974d8e9304fe356ccda9fd1 bzip2-1.0.6.txt
COPY --from=system /flyway /flyway
COPY --from=flyway /flyway/licenses /flyway/licenses
COPY --from=flyway /opt/java/openjdk/release /opt/java/openjdk/NOTICE /opt/java/openjdk/
COPY --from=system /lib/apk/db/installed /notices/apk-installed
RUN node /notices/third-party-notices.mjs migrate /flyway /notices/apk-installed /notices/THIRD-PARTY-NOTICES

FROM system
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=notices /notices/THIRD-PARTY-NOTICES /flyway/
COPY --chown=1000:1000 LICENSE /flyway/
COPY --chown=1000:1000 db/migrations /flyway/sql

# Commands of the services "backup" and "restore".
COPY db/backup.sh db/restore.sh db/files.sh /usr/local/bin/

# A new volume mounted here takes over this owner, also when restore mounts it before the app does.
RUN mkdir -p /data/files && chown 1000:1000 /data/files

# Release version, part of the backup name and compared on restore; a build without the argument reports "dev".
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
# The services "backup" and "restore" run as root, see compose.yaml.
RUN adduser -D -u 1000 flyway
USER flyway
ENTRYPOINT ["flyway"]
CMD ["-?"]

# Migration image: Flyway with the migrations baked in, run as the one-shot "migrate" service.
# Open Source Edition: the images of redgate/flyway are under an EULA that forbids passing them on.
FROM flyway/flyway:13.2.0-alpine@sha256:f3b8f682e55a0cde89a13ad432e27f9df75902da50bc9a205344475756936ae0 AS flyway
# Only what a migration of PostgreSQL needs. The image brings many drivers and libraries under other
# licenses, so the rest is left behind in this stage.
RUN mkdir -p /out/lib/flyway /out/drivers /out/licenses \
    && cd /flyway \
    && cp -p flyway README.txt /out/ \
    && cp licenses/LICENSE.md /out/licenses/ \
    && cp drivers/postgresql-*.jar /out/drivers/ \
    && cp lib/jackson-annotations-*.jar lib/jackson-core-3.*.jar lib/jackson-databind-3.*.jar \
      lib/jackson-dataformat-toml-3.*.jar /out/lib/ \
    && cp lib/flyway/flyway-commandline-*.jar lib/flyway/flyway-command-mcp-*.jar \
      lib/flyway/flyway-core-*.jar lib/flyway/flyway-database-postgresql-*.jar \
      lib/flyway/flyway-verb-*.jar /out/lib/flyway/

FROM alpine:3.23.5@sha256:fd791d74b68913cbb027c6546007b3f0d3bc45125f797758156952bc2d6daf40 AS system
# bash runs the launcher of Flyway and the scripts below, which rely on the GNU coreutils. The client
# has to match the major version of the db service; Alpine drops older minor versions, so the minor
# version cannot be pinned. curl checks the files in an S3 bucket on restore.
RUN apk add --no-cache bash coreutils postgresql18-client curl
COPY --from=flyway /opt/java/openjdk /opt/java/openjdk
COPY --from=flyway /out /flyway
ENV JAVA_HOME=/opt/java/openjdk \
    LANG=en_US.UTF-8 \
    LANGUAGE=en_US:en \
    LC_ALL=en_US.UTF-8 \
    PATH=/flyway:/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /flyway

FROM system
COPY db/migrations /flyway/sql

# Commands of the services "backup" and "restore".
COPY db/backup.sh db/restore.sh db/files.sh /usr/local/bin/

# A new volume mounted here takes over this owner, also when restore mounts it before the app does.
RUN mkdir -p /data/files && chown 1000:1000 /data/files

# Release version, part of the backup name and compared on restore; a build without the argument reports "dev".
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
ENTRYPOINT ["flyway"]
CMD ["-?"]

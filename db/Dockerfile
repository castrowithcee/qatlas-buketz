# Migration image: Flyway with the migrations baked in, run as the one-shot "migrate" service.
FROM redgate/flyway:13.2.0-alpine@sha256:606710589aa32b3e03402582b1c93a049f22f8b26a247893de8186703da1dd4a

COPY db/migrations /flyway/sql

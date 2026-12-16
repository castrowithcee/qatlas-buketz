#!/bin/bash
# Writes a consistent dump of the whole database, Flyway history included, to /backups.
set -euo pipefail
umask 077

file="buketz-$APP_VERSION-$(date -u +%Y%m%dT%H%M%SZ).dump"
partial="/backups/.$file.partial"
trap 'rm -f "$partial"' EXIT

pg_dump --format=custom --file="$partial"
mv "$partial" "/backups/$file"
echo "backup written: $file ($(stat -c %s "/backups/$file") bytes)"

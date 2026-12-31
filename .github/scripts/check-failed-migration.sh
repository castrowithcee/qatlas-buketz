#!/usr/bin/env bash
# Starts a stack of its own on an empty database, with one broken migration after all others.
set -euo pipefail

dir="$(mktemp -d)"
broken=V999999999999__broken.sql
echo 'SELECT 1/0;' > "$dir/$broken"
cat > "$dir/compose.yaml" <<YAML
services:
  migrate:
    volumes:
      - $dir/$broken:/flyway/sql/$broken:ro
YAML
chmod -R a+rX "$dir"

stack() { docker compose -p qatlas-one-failed-migration -f compose.yaml "$@"; }
fail() { echo "::error::$1"; exit 1; }
trap 'stack down -v --timeout 1 > /dev/null 2>&1; rm -r "$dir"' EXIT

if stack -f "$dir/compose.yaml" up -d --wait app worker collab; then
  fail "the stack started after a failed migration"
fi
code="$(docker inspect -f '{{.State.ExitCode}}' "$(stack ps -aq migrate)")"
[ "$code" != 0 ] || fail "the failed migration ended with 0"
log="$(stack logs --no-color migrate)"
for text in "division by zero" "$broken"; do
  grep -qF "$text" <<< "$log" || { echo "$log"; fail "the log of the migration does not name: $text"; }
done
running="$(stack ps --services --status running)"
[ "$running" = db ] || fail "running after a failed migration: $running"

echo "Failed migration: exit code $code, nothing but the database runs."
# The database is up to date now, except for the broken migration.
stack run --rm migrate

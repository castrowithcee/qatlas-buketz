#!/usr/bin/env bash
# Starts the stack of one build, measures its clicks with the script of this checkout and stops it again.
# Usage: measure-click-times.sh <build> few|large   (the builds lie in builds/<build>, their images are built)
set -euo pipefail

build="$1"
size="$2"
root="$GITHUB_WORKSPACE"
cd "$root/builds/$build"
set -a
# Written by prepare-stack.sh of the build.
. "$RUNNER_TEMP/$build.env"
set +a
export QONE_VERSION="click-$build"
export COMPOSE_PROJECT_NAME="click-$size-$build"
# One filled database serves both builds if their migrations are the same.
shared=false
if [ "$size" = large ] && [ -d "$root/builds/compare" ] &&
  diff -rq "$root/builds/base/db/migrations" "$root/builds/compare/db/migrations" > /dev/null; then
  shared=true
  export COMPOSE_PROJECT_NAME="click-large"
fi

stop() {
  status=$?
  if [ "$status" -ne 0 ]; then
    docker compose ps -a || true
    docker compose logs --no-color --tail 80 || true
    df -h / || true
  fi
  # The first of two builds keeps a shared database for the second, unless the filling broke off.
  if [ "$status" -eq 0 ] && [ "$shared" = true ] && [ "$build" = base ] && [ "$size" = large ]; then
    docker compose down > /dev/null 2>&1 || true
  else
    docker compose down -v > /dev/null 2>&1 || true
  fi
  exit "$status"
}
trap stop EXIT

docker compose up -d --wait

if [ "$size" = large ]; then
  filled="$(docker compose exec -T db sh -c \
    'psql -h 127.0.0.1 -U postgres -d "$POSTGRES_DB" -tAc "SELECT count(*) FROM app.workspace WHERE name = '\''qatlas-one load measurement'\''"')"
  if [ "$filled" = 0 ]; then
    echo "Filling the database of $build ..."
    # Nothing else writes while the search index is built anew.
    docker compose stop app worker collab
    password="$(sed -n 's/^POSTGRES_PASSWORD=//p' secrets.env)"
    name="$(sed -n 's/^POSTGRES_DB=//p' .env)"
    url="postgres://postgres:$password@db:5432/$name"
    started=$SECONDS
    docker run --rm --network "${COMPOSE_PROJECT_NAME}_default" -v "$RUNNER_TEMP/fill:/fill:ro" \
      -e MEASURE_OBJECTS=100000 \
      -e MEASURE_ADMIN_URL="$url" -e MEASURE_APP_URL="$url" node:22.24.0-alpine node /fill/fill.js fill
    echo "Filled in $((SECONDS - started)) s"
    docker compose up -d --wait
  fi
  df -h /
fi

node "$root/tests/load/click-times.ts" "$build" "$size"

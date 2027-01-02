#!/usr/bin/env bash
# Loads the images that are not built here. A registry that does not answer once must not fail the check.
set -uo pipefail

for attempt in 1 2 3; do
  if docker compose pull -q --ignore-buildable; then exit 0; fi
  echo "Pulling the images failed ($attempt of 3)" >&2
  [ "$attempt" -eq 3 ] || sleep "${PULL_PAUSE:-10}"
done
exit 1

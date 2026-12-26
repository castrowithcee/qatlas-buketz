#!/usr/bin/env bash
# Starts the browsers in a container. Its image holds them with their system packages, whose mirror
# is sometimes slow. The tests themselves stay on the runner, because they call docker compose.
set -euo pipefail

version="$(node -p 'require("@playwright/test/package.json").version')"
image="mcr.microsoft.com/playwright:v$version-noble"
# A second attempt keeps the layers the first one completed.
timeout 85 docker pull -q "$image" || timeout 85 docker pull -q "$image"
docker run -d --name playwright --init --ipc=host --network=host --user pwuser \
  -v "$PWD/node_modules:/work/node_modules:ro" -w /work "$image" \
  node node_modules/playwright/cli.js run-server --host 127.0.0.1 --port 3010
if ! timeout 30 bash -c 'until (: < /dev/tcp/127.0.0.1/3010) 2> /dev/null; do sleep 0.5; done'; then
  docker logs playwright
  exit 1
fi
echo "PW_TEST_CONNECT_WS_ENDPOINT=ws://127.0.0.1:3010/" >> "$GITHUB_ENV"

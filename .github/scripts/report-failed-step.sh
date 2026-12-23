#!/usr/bin/env bash
# Repeats the name and the last output of the step that logged-step.sh saw failing.
set -euo pipefail

if [ ! -f "$RUNNER_TEMP/failed-step" ]; then
  echo "No script of this action failed, see the steps above."
  exit 0
fi

echo "::error::Failed step: $(cat "$RUNNER_TEMP/failed-step")"
# The output holds workflow commands, which would create every annotation a second time.
token="$(openssl rand -hex 16)"
echo "::stop-commands::$token"
# Small enough for a reader that gets only the last 64 KB of the job log.
tail -c 30000 "$RUNNER_TEMP/failed-step.log" | tail -n 300
echo
echo "::$token::"

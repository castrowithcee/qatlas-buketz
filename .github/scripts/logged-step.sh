#!/usr/bin/env bash
# Shell of a workflow step that keeps the output of a failed step for report-failed-step.sh.
# Usage: shell: bash .github/scripts/logged-step.sh <step name> {0}
set -uo pipefail

log="$RUNNER_TEMP/step.log"
bash --noprofile --norc -eo pipefail "$2" 2>&1 | tee "$log"
status="${PIPESTATUS[0]}"
if [ "$status" -ne 0 ]; then
  echo "$1 (exit code $status)" > "$RUNNER_TEMP/failed-step"
  mv "$log" "$RUNNER_TEMP/failed-step.log"
fi
exit "$status"

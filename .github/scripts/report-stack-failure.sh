#!/usr/bin/env bash
# Last step of a failed job with a compose stack.
set -uo pipefail

docker compose logs --no-color
# Last, because the container logs are longer than the part of the job log most readers get.
.github/scripts/report-failed-step.sh

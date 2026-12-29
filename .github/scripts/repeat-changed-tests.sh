#!/usr/bin/env bash
# Runs every test file added or changed since a commit several times, each run has to be green.
# Usage: repeat-changed-tests.sh <base> [--list]   (--list only names the files)
# In:    REPEAT_MAX_FILES, REPEAT_MAX_SECONDS (upper limits, what exceeds them is named in a warning)
set -euo pipefail

runs=5
max_files="${REPEAT_MAX_FILES:-15}"
deadline=$((SECONDS + ${REPEAT_MAX_SECONDS:-600}))

# A file, because a failing git inside a process substitution would look like "no changed tests".
list="$(mktemp)"
trap 'rm -f "$list"' EXIT
git diff -z --name-only --no-renames --diff-filter=AM "$1" HEAD -- \
  ':(glob)src/**/*.test.ts' ':(glob)src/**/*.test.tsx' \
  ':(glob)tests/**/*.test.ts' ':(glob)tests/**/*.test.tsx' \
  ':(glob)tests/browser/**/*.spec.ts' > "$list"
mapfile -d '' -t files < "$list"

if [ "${2:-}" = --list ]; then
  [ "${#files[@]}" -eq 0 ] || printf '%s\n' "${files[@]}"
  exit 0
fi

if [ "${#files[@]}" -eq 0 ]; then
  echo "No new or changed tests."
  exit 0
fi

for file in "${files[@]:max_files}"; do
  echo "::warning::$file was not repeated, the limit is $max_files files"
done
files=("${files[@]:0:max_files}")

declare -A green=() red=()

# Round by round, so the time limit takes the last repetitions of all files, not all of the last file.
for ((run = 1; run <= runs; run++)); do
  for file in "${files[@]}"; do
    [ -z "${red[$file]:-}" ] || continue
    left=$((deadline - SECONDS))
    [ "$left" -gt 0 ] || break 2

    if [[ "$file" == *.spec.ts ]]; then
      # Playwright reads a file argument as a regular expression. Each run covers every browser.
      command=(playwright test "$(sed 's/[][\.*^$+?(){}|]/\\&/g' <<< "$file")\$")
    else
      config=vitest.config.ts
      [[ "$file" != tests/integration/* ]] || config=vitest.integration.config.ts
      command=(vitest run --config "$config" "$file")
    fi

    echo "Run $run of $runs: $file"
    status=0
    timeout --kill-after=10 "$left" "node_modules/.bin/${command[0]}" "${command[@]:1}" || status=$?
    if [ "$status" -eq 0 ]; then
      green[$file]=$run
    elif [ "$SECONDS" -ge "$deadline" ] && [[ "$status" =~ ^(124|137)$ ]]; then
      break 2
    else
      red[$file]=$run
      echo "::error::$file failed in run $run of $runs"
    fi
  done
done

for file in "${files[@]}"; do
  if [ -z "${red[$file]:-}" ] && [ "${green[$file]:-0}" -lt "$runs" ]; then
    echo "::warning::$file ran only ${green[$file]:-0} of $runs times, the time limit was reached"
  fi
done

[ "${#red[@]}" -eq 0 ]

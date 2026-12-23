#!/usr/bin/env bash
# Succeeds only if every job of full-check.yml succeeded: a skipped or cancelled one fails as well.
# Repeats the errors of the failed jobs, so that this one check names them all.
# In: RESULT (of the call), RESULTS (JSON list, output of the call), GH_TOKEN, REPO, RUN_ID
set -uo pipefail

echo "Result: $RESULT, jobs: $(tr -d '\n' <<< "$RESULTS")"
if [ "$RESULT" = success ] &&
  jq -e 'type == "array" and length > 0 and all(.[]; . == "success")' <<< "$RESULTS" > /dev/null; then
  exit 0
fi

echo "::error::Not every job succeeded: $(tr -d ' \n' <<< "$RESULTS")"
escape='def escape: gsub("%"; "%25") | gsub("\r"; "%0D") | gsub("\n"; "%0A");
  def property: escape | gsub(":"; "%3A") | gsub(","; "%2C");'
gh api "repos/$REPO/actions/runs/$RUN_ID/jobs?per_page=100" --jq '.jobs[]
  | select(.status == "completed" and .conclusion != "success") | [.id, .conclusion, .name] | @tsv' |
  while IFS=$'\t' read -r id conclusion name; do
    echo "$name: $conclusion"
    NAME="$name" CONCLUSION="$conclusion" gh api "repos/$REPO/check-runs/$id/annotations?per_page=100" --jq "$escape"'
      (map(select(.annotation_level == "failure" and (.message | startswith("Process completed with") | not)))
        | sort_by(.message | startswith("Failed step") | not)) as $errors
      | if $errors == [] then "::error::\(env.NAME | escape): \(env.CONCLUSION)" else $errors[]
        | "::error title=\(env.NAME | property),file=\(.path | property),line=\(.start_line)::\(.message | escape)" end'
  done
exit 1

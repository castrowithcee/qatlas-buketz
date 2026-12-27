#!/usr/bin/env bash
# Refuses a release with a named reason before anything is tagged or published.
# In:  REPO, VERSION (v<semver>), COMMIT (empty: newest commit of main with a green final check), IMAGES, GH_TOKEN,
#      NOTES_EN and NOTES_DE (what is new, lines like "- Text")
# Out: commit=<sha> in GITHUB_OUTPUT
set -euo pipefail

refuse() {
  echo "::error::$1"
  exit 1
}

# missing, pending, success or the conclusion of the latest final check of a commit.
final_check() {
  gh api "repos/$REPO/commits/$1/check-runs?check_name=final-check&per_page=100" \
    --jq '.check_runs | sort_by(.started_at) | last
          | if . == null then "missing" elif .status != "completed" then "pending" else .conclusion end'
}

# No build metadata ("+"): it is not allowed in an image tag.
semver='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'
[[ "$VERSION" =~ $semver ]] || refuse "$VERSION is not a version like v1.4.0 or v1.4.0-rc.1"

check_notes() {
  local LC_ALL=C.UTF-8 line
  [ -n "$2" ] || refuse "$1 is empty, a release names what is new"
  [ "${#2}" -le 2000 ] || refuse "$1 has ${#2} characters, at most 2000 are allowed"
  while IFS= read -r line; do
    [[ "$line" =~ ^-\ [^[:space:][:cntrl:]][^[:cntrl:]]*$ ]] || refuse "$1 may only have lines like \"- Text\""
  done <<< "$2"
}
check_notes notes_en "$NOTES_EN"
check_notes notes_de "$NOTES_DE"

# matching-refs answers with an empty list instead of an error when the tag does not exist.
tags="$(gh api "repos/$REPO/git/matching-refs/tags/$VERSION" --jq '.[].ref')"
if grep -qxF "refs/tags/$VERSION" <<< "$tags"; then
  refuse "tag $VERSION exists already, a version number is never reused"
fi

if [ -z "$COMMIT" ]; then
  candidates="$(gh api "repos/$REPO/commits?sha=main&per_page=50" --jq '.[].sha')"
  for sha in $candidates; do
    state="$(final_check "$sha")"
    if [ "$state" = success ]; then
      COMMIT="$sha"
      break
    fi
  done
  [ -n "$COMMIT" ] || refuse "none of the last 50 commits of main has a green final-check"
fi
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || refuse "commit must be a full SHA"

relation="$(gh api "repos/$REPO/compare/$COMMIT...main" --jq .status)" || refuse "commit $COMMIT not found"
case "$relation" in
  ahead | identical) ;;
  *) refuse "commit $COMMIT is not on main" ;;
esac

state="$(final_check "$COMMIT")"
[ "$state" = success ] || refuse "final-check of $COMMIT is $state, a release needs it green"

package="$(gh api -H "Accept: application/vnd.github.raw+json" "repos/$REPO/contents/package.json?ref=$COMMIT" --jq .version)"
[ "$VERSION" = "v$package" ] || refuse "$VERSION does not match version $package in package.json of $COMMIT"

for image in $IMAGES; do
  if answer="$(docker buildx imagetools inspect "$image:$package" 2>&1)"; then
    refuse "$image:$package exists already, a version is never overwritten"
  fi
  # Anything but a clear "not found" could hide an existing version.
  [[ "$answer" == *": not found"* ]] || refuse "cannot tell whether $image:$package exists: $answer"
done

echo "commit=$COMMIT" >> "$GITHUB_OUTPUT"
echo "$VERSION goes on $COMMIT"

#!/bin/bash
# Restores a backup of backup.sh into an empty database and file storage. Never drops or overwrites
# anything. Every file is checked first, so that a refused restore leaves the system empty.
set -euo pipefail
umask 077
. /usr/local/bin/files.sh

refuse() {
  echo "restore refused: $1" >&2
  exit 1
}

# Sets failed to what of the list is not in the bucket with its size.
check_bucket() {
  local region="${STORAGE_S3_REGION:-us-east-1}" endpoint="${STORAGE_S3_ENDPOINT:-}"
  local style="${STORAGE_S3_FORCE_PATH_STYLE:-}" bucket="${STORAGE_S3_BUCKET:-}" base
  [[ -n "$bucket" && -n "${STORAGE_S3_ACCESS_KEY_ID:-}" && -n "${STORAGE_S3_SECRET_ACCESS_KEY:-}" ]] ||
    refuse "STORAGE_S3_BUCKET and the S3 keys are needed to check the files"
  # Defaults as in the app (src/lib/storage/config.ts).
  [ -n "$style" ] || { [ -n "$endpoint" ] && style=true || style=false; }
  endpoint="${endpoint:-https://s3.$region.amazonaws.com}"
  endpoint="${endpoint%/}"
  if [ "$style" = true ]; then
    base="$endpoint/$bucket"
  else
    base="${endpoint%%://*}://$bucket.${endpoint#*://}"
  fi
  quoted() { local value="${1//\\/\\\\}"; printf '%s' "${value//\"/\\\"}"; }
  # The keys reach curl through its input, not through the process list.
  failed="$({
    printf 'user = "%s:%s"\n' "$(quoted "$STORAGE_S3_ACCESS_KEY_ID")" "$(quoted "$STORAGE_S3_SECRET_ACCESS_KEY")"
    while IFS=$'\t' read -r key _; do
      printf 'url = "%s/%s"\noutput = "/dev/null"\n' "$base" "$key"
    done <<< "$1"
  } | { curl --config - --head --silent --connect-timeout 10 --aws-sigv4 "aws:amz:$region:s3" \
    --header "x-amz-content-sha256: $(sha256sum < /dev/null | cut -c 1-64)" \
    --write-out '%{http_code} %header{content-length}\n' || true; } |
    paste <(printf '%s\n' "$1") - |
    awk -F '\t' '{ split($4, got, " ") } got[1] != 200 || got[2] != $2 { print $1 " (HTTP " got[1] ")" }')"
}

# Every file version of the dump has to be there. The contents of an import go when it is over, which
# may have been after the backup.
check_files_in_bucket() {
  local failed="" contents
  if [ -n "$versions" ]; then check_bucket "$versions"; fi
  [ -z "$failed" ] || refuse "$(wc -l <<< "$failed") files of the backup are not reachable in the bucket with their size, for example:
$(head -n 10 <<< "$failed")
Check STORAGE_S3_* in .env and secrets.env and the bucket. Nothing was written, run the restore again."
  contents="$(import_contents "$path")"
  if [ -n "$contents" ]; then check_bucket "$contents"; fi
  [ -z "$failed" ] ||
    echo "$(wc -l <<< "$failed") contents of unfinished imports are no longer in the bucket. Discard these imports and upload them again."
}

file="${1:-}"
[ -n "$file" ] || refuse "name the file, for example: docker compose run --rm restore qatlas-one-1.4.0-20270101T020000Z.dump"
# Up to version 0.4.0 the name of a backup starts with buketz.
[[ "$file" =~ ^(qatlas-one|buketz)-(.+)-[0-9]{8}T[0-9]{6}Z\.dump$ && "$file" != */* ]] ||
  refuse "$file is not a file name written by the backup command"
version="${BASH_REMATCH[2]}"
path="/backups/$file"
[ -f "$path" ] || refuse "$file not found in the backup directory"

# Development builds report "dev" and have no order, for them only the migrations below decide.
if [[ "$version" =~ ^[0-9] && "$APP_VERSION" =~ ^[0-9] ]]; then
  # A final version sorts after its pre-releases.
  key() { [[ "$1" == *-* ]] && echo "$1" || echo "$1-zz"; }
  newest="$(printf '%s\n' "$(key "$version")" "$(key "$APP_VERSION")" | sort -V | tail -n 1)"
  [ "$newest" = "$(key "$APP_VERSION")" ] ||
    refuse "the backup comes from version $version, this image is $APP_VERSION"
fi

# Column 5 of the history is the script name.
scripts="$(pg_restore --data-only --table=flyway_schema_history --file=- "$path" |
  awk -F '\t' '$5 ~ /\.sql$/ { print $5 }')"
[ -n "$scripts" ] || refuse "$file contains no migration history"
while IFS= read -r script; do
  [ -f "/flyway/sql/$script" ] || refuse "the backup contains migration $script, which this image does not know"
done <<< "$scripts"

objects="$(psql -XtAc "SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\_%')
  + (SELECT count(*) FROM pg_namespace WHERE nspname = 'app')")"
[ "$objects" = 0 ] || refuse "the database is not empty"

driver="${STORAGE_DRIVER:-filesystem}"
versions="$(file_versions "$path")"
staging=
if [ "$driver" = s3 ]; then
  check_files_in_bucket
elif [ "$driver" = filesystem ]; then
  versions="$(printf '%s\n' "$versions" "$(import_contents "$path")" | sed '/^$/d')"
  [ -z "$(find /data/files ! -type d | head -n 1)" ] || refuse "the file storage is not empty"
  if [ -n "$versions" ]; then
    archive="${path%.dump}.files.tar"
    [ -f "$archive" ] || refuse "the backup has files, but ${archive##*/} is missing in the backup directory
If the files are in an S3 bucket, set STORAGE_DRIVER=s3. Nothing was written."
    staging="$(mktemp -d /data/files/.restore-XXXXXX)"
    # Only ever removes what this run unpacked.
    trap 'rm -rf -- "$staging"' EXIT
    tar -C "$staging" -xf "$archive" ||
      refuse "${archive##*/} could not be unpacked. Nothing was written, run the restore again with an intact backup."
    failed="$(while IFS=$'\t' read -r key size sha256; do
      content="$staging/$key"
      [[ -f "$content" && ! -L "$content" && "$(stat -c %s "$content")" = "$size" &&
        "$(sha256sum < "$content" | cut -c 1-64)" = "$sha256" ]] || echo "$key"
    done <<< "$versions")"
    [ -z "$failed" ] || refuse "$(wc -l <<< "$failed") files are missing or changed in ${archive##*/}, for example:
$(head -n 10 <<< "$failed")
Nothing was written, run the restore again with an intact backup."
  fi
else
  refuse "STORAGE_DRIVER must be filesystem or s3"
fi

# DETAIL and CONTEXT of a failed COPY quote row contents, which must not reach the logs.
pg_restore --single-transaction --dbname="$PGDATABASE" "$path" 2>&1 | sed -E '/^(DETAIL|CONTEXT):/d' >&2

if [ -n "$staging" ]; then
  # From here on the database refers to the files, they must not be removed any more.
  trap - EXIT
  while IFS=$'\t' read -r key _; do
    mkdir -p "/data/files/${key%/*}"
    mv -n "$staging/$key" "/data/files/$key"
  done <<< "$versions"
  rm -rf -- "$staging"
  # The app runs as node.
  chown -R 1000:1000 /data/files
  echo "files restored and verified: $(wc -l <<< "$versions")"
elif [ -n "$versions" ]; then
  echo "files found in the bucket: $(wc -l <<< "$versions")"
fi
echo "restored: $file ($(stat -c %s "$path") bytes)"

#!/bin/bash
# Restores a dump of backup.sh into an empty database, all or nothing. Never drops or overwrites anything.
set -euo pipefail

refuse() {
  echo "restore refused: $1" >&2
  exit 1
}

file="${1:-}"
[ -n "$file" ] || refuse "name the file, for example: docker compose run --rm restore buketz-1.4.0-20270101T020000Z.dump"
[[ "$file" =~ ^buketz-(.+)-[0-9]{8}T[0-9]{6}Z\.dump$ && "$file" != */* ]] ||
  refuse "$file is not a file name written by the backup command"
version="${BASH_REMATCH[1]}"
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

# DETAIL and CONTEXT of a failed COPY quote row contents, which must not reach the logs.
pg_restore --single-transaction --dbname="$PGDATABASE" "$path" 2>&1 | sed -E '/^(DETAIL|CONTEXT):/d' >&2
echo "restored: $file ($(stat -c %s "$path") bytes)"

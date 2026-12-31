#!/bin/bash
# Writes a consistent dump of the whole database, Flyway history included, to /backups. With the
# filesystem driver the contents of the file versions of that dump go into an archive next to it.
set -euo pipefail
umask 077
. /usr/local/bin/files.sh

driver="${STORAGE_DRIVER:-filesystem}"
[[ "$driver" = filesystem || "$driver" = s3 ]] || {
  echo "backup failed: STORAGE_DRIVER must be filesystem or s3" >&2
  exit 1
}
name="qatlas-one-$APP_VERSION-$(date -u +%Y%m%dT%H%M%SZ)"
dump="/backups/.$name.dump.partial"
archive="/backups/.$name.files.tar.partial"
list="$(mktemp)"
trap 'rm -f "$dump" "$archive" "$list"' EXIT

# The worker may delete contents of a project removed after the dump was taken. A fresh dump no
# longer names them, so only contents that are really lost are still missing on the last attempt.
for attempt in 1 2 3; do
  pg_dump --format=custom --file="$dump"
  versions="$(file_versions "$dump"; import_contents "$dump")"
  [[ -n "$versions" && "$driver" = filesystem ]] || break
  cut -f 1 <<< "$versions" > "$list"
  missing="$(while read -r key; do [ -f "/data/files/$key" ] || echo "$key"; done < "$list")"
  if [ -z "$missing" ] && tar -C /data/files -cf "$archive" -T "$list"; then
    break
  fi
  if [ "$attempt" = 3 ]; then
    echo "backup failed, nothing was written." >&2
    if [ -n "$missing" ]; then
      echo "$(wc -l <<< "$missing") files of the database are missing in the file storage, for example:" >&2
      head -n 10 <<< "$missing" >&2
      echo "Copy them back into the volume \"files\", for example from an earlier files.tar, then run the backup again." >&2
    else
      echo "The files could not be copied, see the message of tar above." >&2
    fi
    exit 1
  fi
  sleep 2
done

# The dump comes last: once it is there, its files are there too.
if [ -f "$archive" ]; then
  mv "$archive" "/backups/$name.files.tar"
  echo "files written: $name.files.tar ($(wc -l < "$list") files), keep it together with the dump"
elif [ "$driver" = s3 ]; then
  echo "files NOT included: they stay in the S3 bucket, back them up at the storage provider"
fi
mv "$dump" "/backups/$name.dump"
echo "backup written: $name.dump ($(stat -c %s "/backups/$name.dump") bytes)"
# Tells the app when, and is no part of the backup: a schema from before knows nothing of it.
PGCONNECT_TIMEOUT=10 psql -XqAt -c "SELECT app.record_backup()" > /dev/null ||
  echo "The backup is complete, but the overview of the instance does not show it, see the message above." >&2

# Sourced by backup.sh and restore.sh.

# One line "storage_key<TAB>size<TAB>sha256" per file version in a dump; nothing for a dump from before
# files existed. COPY escapes tabs inside values, so the column positions hold.
file_versions() {
  pg_restore --data-only --schema=app --table=file_version --file=- "$1" |
    awk -F '\t' -v OFS='\t' '/^\\\.$/ { rows = 0 } rows { print $8, $6, $7 } /^COPY app\.file_version / { rows = 1 }'
}

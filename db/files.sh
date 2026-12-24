# Sourced by backup.sh and restore.sh.

# One line "storage_key<TAB>size<TAB>sha256" per content in a dump: every file version, and the
# pictures of link previews. Nothing for a table the dump does not have. COPY escapes tabs inside
# values, so the column positions hold.
file_versions() {
  pg_restore --data-only --schema=app --table=file_version --file=- "$1" |
    awk -F '\t' -v OFS='\t' '/^\\\.$/ { rows = 0 } rows { print $8, $6, $7 } /^COPY app\.file_version / { rows = 1 }'
  # Columns by name: the first line of COPY lists them.
  pg_restore --data-only --schema=app --table=link_preview --file=- "$1" |
    awk -F '\t' -v OFS='\t' '
      /^\\\.$/ { rows = 0 }
      rows { for (i = 1; i <= 2; i++) if ($key[i] != "\\N") print $key[i], $size[i], $sum[i] }
      /^COPY app\.link_preview / {
        rows = 1
        line = $0; sub(/^[^(]*\(/, "", line); sub(/\).*$/, "", line)
        count = split(line, names, ", ")
        for (i = 1; i <= count; i++) column[names[i]] = i
        for (i = 1; i <= 2; i++) {
          asset = i == 1 ? "image" : "icon"
          key[i] = column[asset "_key"]; size[i] = column[asset "_size"]; sum[i] = column[asset "_sha256"]
        }
      }'
}

# The same for what was uploaded for imports of pages and into bases that are not over.
import_contents() {
  pg_restore --data-only --schema=app --table=page_import_content --table=base_import_content --file=- "$1" |
    awk -F '\t' -v OFS='\t' '
      /^\\\.$/ { rows = 0 }
      rows { print $column["storage_key"], $column["size"], $column["sha256"] }
      /^COPY app\.(page|base)_import_content / {
        rows = 1
        line = $0; sub(/^[^(]*\(/, "", line); sub(/\).*$/, "", line)
        count = split(line, names, ", ")
        for (i = 1; i <= count; i++) column[names[i]] = i
      }'
}

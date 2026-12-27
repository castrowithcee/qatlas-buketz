import { expect } from "vitest";
import { compose, psql, psqlSession } from "./stack";

// What shows that nothing is left of places that were deleted for good.

const sql = (text: string) => psql("postgres", text);
function admin(text: string): string {
  const out = psqlSession("postgres", text);
  expect(out, text).not.toMatch(/ERROR|FATAL/);
  return out;
}

/** The ids of all that goes with the places, by the foreign keys, and the keys of their contents. */
export const heldBy = (...places: string[]) => {
  const ids = places.map((id) => `'${id}'`).join(",");
  return admin(`CREATE TEMP TABLE held (id text PRIMARY KEY);
INSERT INTO held SELECT unnest(ARRAY[${ids}]) UNION
  SELECT tp.task_id::text FROM app.task_project tp WHERE tp.project_id IN (${ids}) AND NOT EXISTS (
    SELECT 1 FROM app.task_project o WHERE o.task_id = tp.task_id AND o.project_id NOT IN (${ids}));
DO $$
DECLARE
  r record;
  n bigint := 0;
BEGIN
  WHILE n < (SELECT count(*) FROM held) LOOP
    n := (SELECT count(*) FROM held);
    FOR r IN
      SELECT c.conrelid::regclass AS child, a.attname AS via
        FROM pg_constraint c
       CROSS JOIN LATERAL unnest(c.conkey, c.confkey) k(own, other)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.own
        JOIN pg_attribute o ON o.attrelid = c.confrelid AND o.attnum = k.other AND o.attname = 'id'
       WHERE c.contype = 'f' AND c.confdeltype = 'c' AND c.connamespace = 'app'::regnamespace
         AND EXISTS (SELECT 1 FROM pg_attribute i
                      WHERE i.attrelid = c.conrelid AND i.attname = 'id' AND NOT i.attisdropped
                        -- A short number would be found in every table.
                        AND i.atttypid <> 'bigint'::regtype)
    LOOP
      EXECUTE format('INSERT INTO held SELECT id::text FROM %s WHERE %I::text IN (SELECT id FROM held)
                      ON CONFLICT DO NOTHING', r.child, r.via);
    END LOOP;
  END LOOP;
END $$;
INSERT INTO held SELECT v.storage_key FROM app.file_version v WHERE v.file_id::text IN (SELECT id FROM held)
  UNION SELECT u.storage_key FROM app.file_upload u WHERE COALESCE(u.project_id, u.teamspace_id, u.base_id, u.personal_id) IN (${ids})
  UNION SELECT c.storage_key FROM app.page_import_content c WHERE c.import_id::text IN (SELECT id FROM held)
  UNION SELECT c.storage_key FROM app.base_import_content c WHERE c.import_id::text IN (SELECT id FROM held);
SELECT string_agg(id, ' ') FROM held;`).split(" ");
};

/**
 * How many rows of every table name one of these anywhere. Of the history only its own: that of
 * another task or entry goes on naming what it was linked with, as after the deletion of a single one.
 */
export const rowsNaming = (held: string[]): Record<string, number> =>
  JSON.parse(
    admin(`CREATE TEMP TABLE found (name text, n bigint);
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r' LOOP
    EXECUTE format('INSERT INTO found SELECT %L, count(*) FROM app.%I x WHERE %s ~ %L', r.relname, r.relname,
                   CASE r.relname WHEN 'task_history' THEN 'concat(x.task_id, x.project_id)'
                                   WHEN 'base_history_change' THEN 'concat(x.entry_id, x.line_id, x.table_id)' ELSE 'x::text' END,
                   '${held.join("|")}');
  END LOOP;
END $$;
SELECT json_object_agg(name, n) FROM found WHERE n > 0;`),
  );
/**
 * What may still name them: the id of what is gone, the log of changes, the audit log and what else
 * the server forgets by itself after some time.
 */
export const MAY_NAME = [
  "purged",
  "change",
  "audit_entry",
  "audit_item",
  "idempotency_key",
  "job",
];
export const isStored = (key: string) =>
  compose([
    "exec",
    "-T",
    "app",
    "sh",
    "-c",
    `test -e '/data/files/${key}' && echo yes || echo no`,
  ]).trim() === "yes";
export const keysIn = (id: string) =>
  sql(
    `SELECT v.storage_key FROM app.file_version v JOIN app.file f ON f.id = v.file_id WHERE f.place_id = '${id}'`,
  )
    .split("\n")
    .filter(Boolean);

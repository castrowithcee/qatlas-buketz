-- Deleted tables, fields and entries of bases in the trash of the workspace, see app.search_trash. They are
-- kinds of their own without anything to be found outside of the trash.

-- The entries of a base are many, those in the trash are few. Only they have a place in the index.
CREATE VIEW app.trashed_base_entry WITH (security_invoker = true) AS
  SELECT e.id FROM app.base_entry_with_trash e WHERE e.deleted_at IS NOT NULL;

INSERT INTO app.search_kind (kind, object_table) VALUES
  ('base_table', 'base_table_with_trash'), ('base_field', 'base_field_with_trash'), ('base_entry', 'trashed_base_entry');

CREATE FUNCTION app.search_source_base_table(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT s.* FROM app.search_source_base(ids) s WHERE false $$;
CREATE FUNCTION app.search_source_base_field(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT s.* FROM app.search_source_base(ids) s WHERE false $$;
CREATE FUNCTION app.search_source_base_entry(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT s.* FROM app.search_source_base(ids) s WHERE false $$;

-- What is in a deleted table is only found again with that table, and nothing once it is being ended.
CREATE FUNCTION app.search_trash_source_base_table(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id, t.workspace_id, ARRAY[t.base_id], t.name, t.description, NULL::uuid, '{}'::uuid[],
         NULL::uuid, t.deleted_at, t.deleted_by, t.deleted_token_name, NULL::uuid, t.version
    FROM app.base_table_with_trash t
   WHERE t.deleted_at IS NOT NULL AND t.purge_started_at IS NULL AND (ids IS NULL OR t.id = ANY (ids))
$$;
CREATE FUNCTION app.search_trash_source_base_field(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.workspace_id, ARRAY[f.base_id], f.name, f.description, NULL::uuid, '{}'::uuid[],
         NULL::uuid, f.deleted_at, f.deleted_by, f.deleted_token_name, NULL::uuid, f.version
    FROM app.base_field_with_trash f JOIN app.base_table t ON t.id = f.table_id
   WHERE f.deleted_at IS NOT NULL AND f.purge_started_at IS NULL AND (ids IS NULL OR f.id = ANY (ids))
$$;
-- Under the name that links show of it.
CREATE FUNCTION app.search_trash_source_base_entry(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  tab uuid;
BEGIN
  FOR tab IN
    SELECT t.id FROM app.base_table t WHERE t.id IN (
      SELECT e.table_id FROM app.base_entry_with_trash e
       WHERE e.deleted_at IS NOT NULL AND (ids IS NULL OR e.id = ANY (ids)))
  LOOP
    RETURN QUERY EXECUTE format(
      'SELECT x.id, x.workspace_id, ARRAY[x.base_id], COALESCE(%s, ''''), x.description, NULL::uuid, ''{}''::uuid[],
              NULL::uuid, x.deleted_at, x.deleted_by, x.deleted_token_name, NULL::uuid, x.version
         FROM app.base_entry_with_trash x
        WHERE x.table_id = $1 AND x.deleted_at IS NOT NULL AND ($2 IS NULL OR x.id = ANY ($2))',
      app.base_link_name_sql(tab)) USING tab, ids;
  END LOOP;
END;
$$;

UPDATE app.search_kind SET has_trash = true WHERE kind IN ('base_table', 'base_field', 'base_entry');

-- What puts them into the trash and takes them out indexes them itself. This is for the end, whatever
-- brings it.
CREATE TRIGGER base_table_trash_search_removed AFTER DELETE ON app.base_table_with_trash
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base_table', 'id');
CREATE TRIGGER base_field_trash_search_removed AFTER DELETE ON app.base_field_with_trash
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base_field', 'id');
CREATE TRIGGER base_entry_trash_search_removed AFTER DELETE ON app.base_entry_with_trash
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base_entry', 'id');

-- As before, also for a deleted table.
CREATE OR REPLACE FUNCTION app.count_deleted_below(of_kind text, root uuid) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE of_kind
    WHEN 'task' THEN (
      WITH RECURSIVE below (id, deletion) AS (
        SELECT t.id, t.deleted_with FROM app.task t WHERE t.id = root
        UNION ALL
        SELECT c.id, c.deleted_with
          FROM below
          JOIN app.task_parent h ON h.parent_id = below.id
          JOIN app.task c ON c.id = h.task_id AND c.deleted_with = below.deletion
                         AND NOT app.is_concealed_task(c.id)
                         AND NOT app.is_task_away(c.id))
      SELECT count(*)::integer - 1 FROM below)
    WHEN 'page' THEN (
      WITH RECURSIVE below (id, deletion) AS (
        SELECT p.id, p.deleted_with FROM app.page p WHERE p.id = root
        UNION ALL
        SELECT c.id, c.deleted_with
          FROM below JOIN app.page c ON c.parent_id = below.id AND c.deleted_with = below.deletion)
      SELECT count(*)::integer - 1 FROM below)
    -- What comes back with a table. The other side of a field is not counted, it is the same link.
    WHEN 'base_table' THEN (SELECT count(*)::integer FROM app.base_entry e WHERE e.table_id = root)
    ELSE 0 END
$$;

-- As before, also for what is deleted in a base.
CREATE OR REPLACE FUNCTION app.unconfirmed_trash_loss(
  ws uuid, own integer, most jsonb, shorter boolean, confirmed integer
) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lost.entries
    FROM (SELECT count(*)::integer AS entries
            FROM (SELECT t.workspace_id, t.deleted_at FROM app.task t
                   WHERE t.deleted_at IS NOT NULL AND NOT app.is_private_task(t.id)
                  UNION ALL
                  SELECT p.workspace_id, p.deleted_at FROM app.page p
                   WHERE p.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(p.place_id)
                  UNION ALL
                  SELECT f.workspace_id, f.deleted_at FROM app.file f
                   WHERE f.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(f.place_id)
                  UNION ALL
                  SELECT b.workspace_id, b.deleted_at FROM app.board b
                   WHERE b.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(b.place_id)
                  UNION ALL
                  SELECT x.workspace_id, x.deleted_at FROM app.trashed_place x
                   WHERE x.purge_started_at IS NULL AND NOT app.is_private_place(x.place_id)
                  UNION ALL
                  SELECT bt.workspace_id, bt.deleted_at FROM app.base_table_with_trash bt
                   WHERE bt.deleted_at IS NOT NULL AND bt.purge_started_at IS NULL
                  UNION ALL
                  SELECT bf.workspace_id, bf.deleted_at FROM app.base_field_with_trash bf
                   WHERE bf.deleted_at IS NOT NULL AND bf.purge_started_at IS NULL
                  UNION ALL
                  SELECT be.workspace_id, be.deleted_at FROM app.base_entry_with_trash be
                   WHERE be.deleted_at IS NOT NULL) e
            JOIN app.workspace_setting s ON s.workspace_id = e.workspace_id
           WHERE (ws IS NULL OR e.workspace_id = ws)
             AND app.trash_end(e.deleted_at, app.effective_trash_days(
                   CASE WHEN ws IS NULL THEN s.trash_days ELSE own END, most)) <= now()
             AND app.trash_until(e.workspace_id, e.deleted_at) > now()) lost
   WHERE (shorter OR lost.entries > 0) AND confirmed IS DISTINCT FROM lost.entries
$$;

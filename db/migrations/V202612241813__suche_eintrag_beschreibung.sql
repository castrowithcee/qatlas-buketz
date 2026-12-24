-- The search reads the descriptions of entries where they are now. The functions are as before otherwise.

CREATE OR REPLACE FUNCTION app.search_source_base_entry(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  SELECT e.id, e.workspace_id, ARRAY[e.base_id], 'base_table', e.table_id, coalesce(t.title, ''), coalesce(t.body, ''),
         e.created_by, NULL, false, e.updated_at, NULL::uuid, '{}'::uuid[], false, t.starts, t.headings
    FROM app.base_entry e
   -- Entry by entry, because the planner knows nothing of how many there are.
   CROSS JOIN LATERAL (
     SELECT max(p.text) FILTER (WHERE p.n = 1) AS title,
            string_agg(p.text, E'\n' ORDER BY p.n) FILTER (WHERE p.n > 1) AS body,
            array_agg(p.start::integer ORDER BY p.n) FILTER (WHERE p.n > 1) AS starts,
            array_agg(p.key ORDER BY p.n) FILTER (WHERE p.n > 1) AS headings
       FROM (
         SELECT l.*, 1 + coalesce(sum(length(l.text) + 1) FILTER (WHERE l.n > 1) OVER (
                           ORDER BY l.n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS start
           FROM (
             SELECT f.n, f.key, normalize(CASE f.type
                      WHEN 'single_select' THEN (
                        SELECT o.name FROM app.base_field_option o
                         WHERE o.id = (e.doc ->> f.key)::uuid AND o.field_id = f.id)
                      WHEN 'multi_select' THEN (
                        SELECT string_agg(o.name, ', ' ORDER BY v.n)
                          FROM jsonb_array_elements_text(e.doc -> f.key) WITH ORDINALITY v (id, n)
                          JOIN app.base_field_option o ON o.id = v.id::uuid AND o.field_id = f.id)
                      -- The search takes both signs for the end of a word, so 1234.5 is found as well.
                      WHEN 'number' THEN replace(e.doc ->> f.key, '.', ',')
                      -- Only as the name.
                      WHEN 'date' THEN to_char((e.doc ->> f.key)::date, 'DD.MM.YYYY')
                      ELSE e.doc ->> f.key END, NFC) AS text
               FROM (
                 -- Those of a deleted table count, only app.base_field is without them.
                 SELECT x.id, x.id::text AS key, x.type, row_number() OVER (ORDER BY x.position, x.id) AS n
                   FROM app.base_field_with_trash x
                  WHERE x.table_id = e.table_id AND x.deleted_at IS NULL AND x.deleted_with IS NULL) f
              WHERE e.doc ? f.key
                AND (f.n = 1 OR f.type IN ('text', 'long_text', 'url', 'email', 'single_select', 'multi_select', 'number'))
             UNION ALL
             SELECT 1000000, 'description', normalize(d.text, NFC)
               FROM app.base_entry_description d WHERE d.entry_id = e.id) l
          WHERE l.text <> '') p) t
   WHERE ids IS NULL OR e.id = ANY (ids)
$$;

CREATE OR REPLACE FUNCTION app.index_waiting_entries() RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  SET lock_timeout = '200ms'
AS $$
DECLARE
  max_entries CONSTANT integer := 40;
  max_size    CONSTANT integer := 100000; -- of their values together, but at least one entry
  batch       uuid[];
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker indexes many entries' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT array_agg(x.id ORDER BY x.id) INTO batch
    FROM (SELECT n.id, row_number() OVER (ORDER BY n.id) AS n,
                 sum(coalesce(pg_column_size(e.doc), 0) + coalesce(pg_column_size(d.text), 0)) OVER (ORDER BY n.id) AS total
            FROM (SELECT DISTINCT w.entry_id AS id FROM app.search_waiting_entry w
                   ORDER BY w.entry_id LIMIT max_entries) n
            LEFT JOIN app.base_entry_with_trash e ON e.id = n.id
            LEFT JOIN app.base_entry_description d ON d.entry_id = n.id) x
   WHERE x.n = 1 OR x.total <= max_size;
  IF batch IS NULL THEN
    RETURN false;
  END IF;
  -- As in app.search_index. Neighbours are nearly always in the same share.
  IF EXISTS (
    SELECT 1 FROM (SELECT DISTINCT get_byte(uuid_send(x), 0) / 4 AS n FROM unnest(batch) x) s
     WHERE NOT pg_try_advisory_xact_lock(hashtext('search base_entry'), s.n)) THEN
    RETURN false;
  END IF;
  -- Whoever changes one of them from here on adds it again.
  DELETE FROM app.search_waiting_entry w WHERE w.entry_id = ANY (batch);
  PERFORM app.search_entry_index('base_entry', batch, false);
  PERFORM app.search_trash_index('base_entry', batch);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION app.search_base_entries_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[];
BEGIN
  -- Planned anew each time: a plan that is kept from a change of no entry compares every one with every other.
  EXECUTE $sql$
    WITH differing AS MATERIALIZED (
      SELECT n.id, n.table_id, n.doc AS new_doc, o.doc AS old_doc
        FROM changed n JOIN before o ON o.id = n.id
       WHERE n.deleted_at IS NULL AND o.deleted_at IS NULL AND n.doc <> o.doc
    ), ignored AS MATERIALIZED (
      SELECT t.id AS table_id, ARRAY(
               SELECT f.id::text FROM app.base_field_with_trash f
                WHERE f.table_id = t.id AND (f.type = 'formula' OR f.deleted_at IS NOT NULL)) AS keys
        FROM (SELECT DISTINCT d.table_id AS id FROM differing d) t
    )
    SELECT array_agg(d.id)
      FROM differing d JOIN ignored i ON i.table_id = d.table_id
     WHERE d.new_doc - i.keys <> d.old_doc - i.keys
  $sql$ INTO ids;
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('base_entry', ids);
  END IF;
  RETURN NULL;
END;
$$;

-- Gone with its entry, which leaves the search itself.
CREATE TRIGGER base_entry_description_search_added AFTER INSERT ON app.base_entry_description
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base_entry', 'entry_id');
CREATE TRIGGER base_entry_description_search_changed AFTER UPDATE ON app.base_entry_description
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base_entry', 'entry_id');

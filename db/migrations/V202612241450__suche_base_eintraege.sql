-- The entries of bases in the search, each with the name of its field above what is found.
--
-- An entry is found by its name, by its texts, addresses, options and numbers and by its description. What
-- its links lead to is never a part of it, nor what is calculated from that: not everybody who sees the
-- entry sees the target. Its place is its base, its parent the table.
--
-- The change of a few entries counts at once. Taking many apart takes longer than writing them, so they wait in
-- app.search_waiting_entry for the worker, as does what concerns the entries of a whole table: another name of
-- an option, a field that is deleted or comes back, another field in front. What is deleted is never
-- found from then on. While a table is in the trash its entries stay in the index, like those of a
-- deleted place, and app.search leaves them out.

UPDATE app.search_kind SET object_table = 'base_entry_with_trash' WHERE kind = 'base_entry';
DROP VIEW app.trashed_base_entry;

-- ------------------------------------------------------------------------------------- the source

-- A part of the text for each field that has a value, with the id of the field as its heading, and one for the
-- description. The name of the field is read with the hit, so that a new one counts at once.
DROP FUNCTION app.search_source_base_entry(uuid[]);
CREATE FUNCTION app.search_source_base_entry(ids uuid[]) RETURNS TABLE (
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
             SELECT 1000000, 'description', normalize(e.description, NFC)) l
          WHERE l.text <> '') p) t
   WHERE ids IS NULL OR e.id = ANY (ids)
$$;

-- As before, with the sections of an entry of a base.
CREATE OR REPLACE FUNCTION app.search_entry_index(of_kind text, ids uuid[], anew boolean) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- What the source of the kind does not have.
  more CONSTANT text := CASE of_kind
    WHEN 'page' THEN ', NULL::text AS meta'
    WHEN 'file' THEN ', NULL::uuid AS type_id'
    WHEN 'base_entry' THEN ', NULL::uuid AS type_id, NULL::text AS meta'
    ELSE ', NULL::uuid AS type_id, NULL::integer[] AS starts, NULL::text[] AS headings, NULL::text AS meta' END;
BEGIN
  -- Whoever changes the same object at the same time through another table is done after this, and
  -- the next statement sees what it did.
  -- Planned anew each time: a plan for any ids would read all entries of the kind.
  EXECUTE 'SELECT 1 FROM app.search_entry e
    WHERE e.kind = $1 AND ($2 IS NULL OR e.object_id = ANY ($2))
    ORDER BY e.object_id FOR UPDATE' USING of_kind, ids;
  EXECUTE format($sql$
    WITH source AS MATERIALIZED (
      SELECT s.*, normalize(s.title, NFC) AS new_title, normalize(left(s.body, 100000), NFC) AS new_body%s
        FROM app.%I($2) s
       WHERE cardinality(s.place_ids) > 0
         -- While a workspace is being deleted, the rows of its tables go one after the other.
         AND EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = s.workspace_id)
    ), made AS MATERIALIZED (
      SELECT s.*, same.kept, n.*
        FROM source s
        -- One by one through the index: as long as the statistics do not know the kind, the planner expects
        -- none of it and would read all of them for every call.
        LEFT JOIN LATERAL (
          SELECT x.title, x.body, x.place_id, x.more_place_ids, x.title_words, x.words FROM app.search_entry x
           WHERE x.kind = $1 AND x.object_id = s.object_id OFFSET 0) o ON true
       CROSS JOIN LATERAL (
         SELECT (NOT $3 AND o.title = s.new_title AND o.body = s.new_body AND o.place_id = s.place_ids[1]
                 AND o.more_place_ids IS NOT DISTINCT FROM NULLIF(s.place_ids[2:], '{}')) IS TRUE AS kept
         OFFSET 0) same
       -- Taken apart only if something of it is new.
       CROSS JOIN LATERAL (
         SELECT o.title_words, o.words, NULL AS plain WHERE same.kept
         UNION ALL
         SELECT v.title_words,
                v.title_words
                  || CASE WHEN s.meta IS NULL THEN app.search_vector(c.body)
                       ELSE strip(app.search_vector(c.body))
                         || app.search_vector(app.search_clean(s.meta || ' ' || s.meta)) END
                  || array_to_tsvector(ARRAY(SELECT 'ꞌꞌ' || x FROM unnest(s.workspace_id || s.place_ids) x)),
                ' ' || c.title || ' | ' || c.body || ' '
           FROM (SELECT app.search_clean(s.new_title) AS title, app.search_clean(s.new_body) AS body
                 OFFSET 0) c
          CROSS JOIN LATERAL (SELECT app.search_vector(c.title) AS title_words OFFSET 0) v
          WHERE NOT same.kept
       ) n
    ), gone AS (
      DELETE FROM app.search_entry e
       WHERE e.kind = $1 AND ($2 IS NULL OR e.object_id = ANY ($2))
         AND NOT EXISTS (SELECT 1 FROM source s WHERE s.object_id = e.object_id)
    ), entries AS (
      INSERT INTO app.search_entry
        (kind, object_id, workspace_id, place_id, more_place_ids, parent_kind, parent_id, title, body,
         person_id, token_name, is_open, changed_at, status_id, label_ids, archived, title_words, words,
         type_id)
      SELECT $1, m.object_id, m.workspace_id, m.place_ids[1], NULLIF(m.place_ids[2:], '{}'),
             m.parent_kind, m.parent_id, m.new_title, m.new_body, m.person_id, m.token_name, m.is_open,
             m.changed_at, m.status_id, m.label_ids, m.archived, m.title_words, m.words,
             m.type_id
        FROM made m
      ON CONFLICT (kind, object_id) DO UPDATE SET
        place_id = EXCLUDED.place_id, more_place_ids = EXCLUDED.more_place_ids,
        parent_kind = EXCLUDED.parent_kind, parent_id = EXCLUDED.parent_id,
        title = EXCLUDED.title, body = EXCLUDED.body, person_id = EXCLUDED.person_id,
        token_name = EXCLUDED.token_name, is_open = EXCLUDED.is_open, changed_at = EXCLUDED.changed_at,
        status_id = EXCLUDED.status_id, label_ids = EXCLUDED.label_ids, archived = EXCLUDED.archived,
        title_words = EXCLUDED.title_words, words = EXCLUDED.words,
        type_id = EXCLUDED.type_id
    ), plains AS (
      INSERT INTO app.search_plain (kind, object_id, plain)
      SELECT $1, m.object_id, m.plain FROM made m WHERE NOT m.kept
      ON CONFLICT (kind, object_id) DO UPDATE SET plain = EXCLUDED.plain
    ), sections AS (
      INSERT INTO app.search_section (kind, object_id, starts, headings)
      SELECT $1, m.object_id, m.starts, m.headings FROM made m WHERE m.starts IS NOT NULL
      ON CONFLICT (kind, object_id) DO UPDATE SET starts = EXCLUDED.starts, headings = EXCLUDED.headings
    ), held AS (
      SELECT DISTINCT m.workspace_id, w.word
        FROM made m, unnest(string_to_array(m.plain, ' ')) w (word)
       WHERE NOT m.kept AND w.word NOT IN ('', '|')
    )
    INSERT INTO app.search_word (workspace_id, word)
    SELECT h.workspace_id, h.word FROM held h
     -- One by one through the index: the planner expects far more words and would read all of them.
     WHERE NOT EXISTS (SELECT 1 FROM app.search_word x
                        WHERE x.workspace_id = h.workspace_id AND x.word = h.word OFFSET 0)
  $sql$, more, 'search_source_' || of_kind) USING of_kind, ids, anew;
END;
$$;

-- ------------------------------------------------------------------------------------- many at once

-- Entries of bases that the worker has to index. One may be here several times. Without a unique index on
-- purpose, so that nobody who writes waits for the worker or for somebody else.
CREATE TABLE app.search_waiting_entry (
  entry_id uuid NOT NULL
);
CREATE INDEX search_waiting_entry_idx ON app.search_waiting_entry (entry_id);
ALTER TABLE app.search_waiting_entry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.search_waiting_entry FROM buketz_app;

-- As before, but many entries of bases wait for the worker. Only what is gone is looked at by the caller, and
-- what came back leaves the trash at once.
CREATE OR REPLACE FUNCTION app.search_index(of_kind text, ids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  max_entries CONSTANT integer := 50;
  waiting uuid[];
BEGIN
  IF of_kind = 'base_entry' AND cardinality(ids) > max_entries THEN
    waiting := ARRAY(SELECT e.id FROM app.base_entry e WHERE e.id = ANY (ids));
    INSERT INTO app.search_waiting_entry (entry_id) SELECT unnest(waiting);
    DELETE FROM app.search_trash_entry e WHERE e.kind = of_kind AND e.object_id = ANY (waiting);
    ids := ARRAY(SELECT unnest(ids) EXCEPT SELECT unnest(waiting));
    IF cardinality(ids) = 0 THEN
      RETURN;
    END IF;
  END IF;
  -- The ids of a kind are in 64 shares, by their first six bits.
  PERFORM pg_advisory_xact_lock_shared(hashtext('search ' || of_kind), n)
     FROM generate_series(0, 63) n
    WHERE ids IS NULL OR n = ANY (ARRAY(SELECT get_byte(uuid_send(x), 0) / 4 FROM unnest(ids) x));
  PERFORM app.search_entry_index(of_kind, ids, false);
  PERFORM app.search_trash_index(of_kind, ids);
END;
$$;

-- Indexes the next few entries that wait. Returns whether to go on at once, false if there is nothing to do or
-- it is not possible now. For the worker, like app.rebuild_search_step and with the same limits.
CREATE FUNCTION app.index_waiting_entries() RETURNS boolean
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
                 sum(coalesce(pg_column_size(e.doc) + pg_column_size(e.description), 0)) OVER (ORDER BY n.id) AS total
            FROM (SELECT DISTINCT w.entry_id AS id FROM app.search_waiting_entry w
                   ORDER BY w.entry_id LIMIT max_entries) n
            LEFT JOIN app.base_entry_with_trash e ON e.id = n.id) x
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
REVOKE EXECUTE ON FUNCTION app.index_waiting_entries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.index_waiting_entries() TO buketz_app;

-- As before, but the worker looks at these entries alone.
CREATE OR REPLACE FUNCTION app.index_base_table_trash(t uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  fields uuid[] := ARRAY(SELECT f.id FROM app.base_field_with_trash f WHERE f.table_id = t AND f.deleted_at IS NOT NULL);
  entries uuid[] := ARRAY(SELECT e.id FROM app.base_entry_with_trash e WHERE e.deleted_at IS NOT NULL AND e.table_id = t);
BEGIN
  PERFORM app.search_index('base_table', ARRAY[t]);
  IF cardinality(fields) > 0 THEN
    PERFORM app.search_index('base_field', fields);
  END IF;
  IF cardinality(entries) > 1000 AND EXISTS (SELECT 1 FROM app.base_table bt WHERE bt.id = t) THEN
    -- Nobody waits for that many, the worker finds them.
    INSERT INTO app.search_waiting_entry (entry_id) SELECT unnest(entries);
  ELSIF cardinality(entries) > 0 THEN
    PERFORM app.search_index('base_entry', entries);
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------------- the changes

-- Links, results of formulas and versions change nothing that is found, and neither does taking the values of a
-- field away that is being deleted for good. What goes into the trash or comes back from there is
-- indexed by whoever does that.
CREATE FUNCTION app.search_base_entries_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[];
BEGIN
  -- Planned anew each time: a plan that is kept from a change of no entry compares every one with every other.
  EXECUTE $sql$
    WITH differing AS MATERIALIZED (
      SELECT n.id, n.table_id, n.doc AS new_doc, o.doc AS old_doc, n.description <> o.description AS is_told
        FROM changed n JOIN before o ON o.id = n.id
       WHERE n.deleted_at IS NULL AND o.deleted_at IS NULL AND (n.doc <> o.doc OR n.description <> o.description)
    ), ignored AS MATERIALIZED (
      SELECT t.id AS table_id, ARRAY(
               SELECT f.id::text FROM app.base_field_with_trash f
                WHERE f.table_id = t.id AND (f.type = 'formula' OR f.deleted_at IS NOT NULL)) AS keys
        FROM (SELECT DISTINCT d.table_id AS id FROM differing d) t
    )
    SELECT array_agg(d.id)
      FROM differing d JOIN ignored i ON i.table_id = d.table_id
     WHERE d.is_told OR d.new_doc - i.keys <> d.old_doc - i.keys
  $sql$ INTO ids;
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('base_entry', ids);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_entry_search_added AFTER INSERT ON app.base_entry_with_trash REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('base_entry', 'id');
CREATE TRIGGER base_entry_search_changed AFTER UPDATE ON app.base_entry_with_trash
  REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_base_entries_changed();

-- The entries that have the option.
CREATE FUNCTION app.search_base_option_renamed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.search_waiting_entry (entry_id)
  SELECT e.id FROM app.base_entry_with_trash e
   WHERE e.doc @> jsonb_build_object(NEW.field_id, NEW.id)
      OR e.doc @> jsonb_build_object(NEW.field_id, jsonb_build_array(NEW.id));
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_field_option_search_name AFTER UPDATE ON app.base_field_option
  FOR EACH ROW WHEN (OLD.name <> NEW.name) EXECUTE FUNCTION app.search_base_option_renamed();

-- All entries of the table, when a field is deleted or comes back, or when another one is in front now.
CREATE FUNCTION app.search_base_field_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL) OR least(OLD.position, NEW.position) <= (
       SELECT min(f.position) FROM app.base_field f WHERE f.table_id = NEW.table_id AND f.id <> NEW.id) THEN
    INSERT INTO app.search_waiting_entry (entry_id)
    SELECT e.id FROM app.base_entry_with_trash e WHERE e.table_id = NEW.table_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_field_search_changed AFTER UPDATE ON app.base_field_with_trash
  FOR EACH ROW WHEN (NEW.type IN ('text', 'long_text', 'url', 'email', 'single_select', 'multi_select', 'number', 'date')
                     AND ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)
                          OR OLD.position <> NEW.position AND NEW.deleted_at IS NULL))
  EXECUTE FUNCTION app.search_base_field_changed();

-- app.search leaves them out as well, this is the second limit.
CREATE POLICY search_entry_table_not_deleted ON app.search_entry AS RESTRICTIVE
  USING (kind <> 'base_entry' OR parent_id NOT IN (SELECT app.deleted_base_tables()));

SELECT app.request_search_rebuild('base_entry');

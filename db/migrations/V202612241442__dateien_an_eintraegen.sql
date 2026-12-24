-- Files of the entries of a base: attached to the entry itself, or as the value of a field of type file.
-- The place of a file decides who sees it, naming it here gives no access. What entries, fields and tables in
-- the trash name stays as it is: nobody is told of it, it is back with them, and until they end the file counts
-- as used.

ALTER TABLE app.base_field_with_trash
  DROP CONSTRAINT base_field_type_check,
  ADD CONSTRAINT base_field_type_check CHECK (type IN (
    'text', 'number', 'date', 'checkbox', 'single_select', 'multi_select', 'person',
    'long_text', 'url', 'email', 'created_at', 'updated_at', 'created_by', 'updated_by', 'link', 'lookup',
    'formula', 'file')),
  -- Whoever does not see the files could not keep to it.
  ADD CHECK (type <> 'file' OR (NOT required AND default_value IS NULL));

CREATE TABLE app.base_entry_file (
  -- Those of the entry.
  workspace_id uuid   NOT NULL,
  base_id      uuid   NOT NULL,
  entry_id     uuid   NOT NULL REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  -- Null for a file attached to the entry itself.
  field_id     uuid   REFERENCES app.base_field_with_trash (id) ON DELETE CASCADE,
  file_id      uuid   NOT NULL REFERENCES app.file (id) ON DELETE CASCADE,
  position     bigint NOT NULL,
  CONSTRAINT base_entry_file_once UNIQUE NULLS NOT DISTINCT (entry_id, field_id, file_id)
);
CREATE INDEX base_entry_file_file_idx ON app.base_entry_file (file_id, entry_id);
CREATE INDEX base_entry_file_field_idx ON app.base_entry_file (field_id) WHERE field_id IS NOT NULL;

REVOKE INSERT, UPDATE, DELETE ON app.base_entry_file FROM buketz_app;
ALTER TABLE app.base_entry_file ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_entry_file_select ON app.base_entry_file FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.file f WHERE f.id = file_id) AND app.sees_base_entry(entry_id)
         AND (field_id IS NULL OR EXISTS (SELECT 1 FROM app.base_field bf WHERE bf.id = field_id)));

-- What the acting account knows of files that entries name. shown: it sees the file. away: it would, but
-- the file or its place is in the trash. hidden: anything else, without a difference between the reasons.
-- Internal.
CREATE FUNCTION app.entry_file_states(ids uuid[]) RETURNS TABLE (id uuid, state text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  -- Whatever the reader of the entries sets for its own statement.
  SET enable_nestloop = on
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v(id))
  SELECT f.id, CASE
           WHEN f.only_for IS NOT NULL AND f.only_for IS DISTINCT FROM app.acting_account() THEN 'hidden'
           WHEN f.place_id IN (SELECT v.id FROM places v) THEN CASE WHEN f.deleted_at IS NULL THEN 'shown' ELSE 'away' END
           WHEN app.is_place_trashed(f.place_id) AND app.has_place_permission_with_trash(f.place_id, 'project.view')
             THEN 'away'
           ELSE 'hidden' END
    FROM app.file f WHERE f.id = ANY (ids)
$$;
REVOKE EXECUTE ON FUNCTION app.entry_file_states(uuid[]) FROM PUBLIC;

-- The files of these entries of a table in these fields, or without fields those attached to the entries.
-- Of others it tells the number alone. The version of each is the one that the account sees, see
-- FILE_WITH_VERSION in src/lib/files.
CREATE FUNCTION app.base_entry_files(t uuid, entries uuid[], fields uuid[])
  RETURNS TABLE (entry_id uuid, field_id uuid, files jsonb, hidden integer, unavailable integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  WITH named AS MATERIALIZED (
    SELECT r.entry_id, r.field_id, r.file_id, r.position
      FROM app.base_entry_file r
     WHERE r.entry_id = ANY (entries)
       AND CASE WHEN fields IS NULL THEN r.field_id IS NULL
                ELSE r.field_id IN (SELECT f.id FROM app.base_field f WHERE f.table_id = t AND f.id = ANY (fields)) END
  ), seen AS MATERIALIZED (
    SELECT e.id FROM app.base_entry e
     WHERE e.id IN (SELECT n.entry_id FROM named n) AND e.table_id = t AND app.sees_base_entry(e.id)
  )
  SELECT n.entry_id, n.field_id,
         COALESCE(jsonb_agg(jsonb_build_object(
           'id', n.file_id, 'name', v.name, 'contentType', v.content_type, 'size', v.size, 'version', v.number,
           'scanStatus', v.scan_state, 'position', n.position)
           ORDER BY n.position, n.file_id) FILTER (WHERE s.state = 'shown'), '[]'),
         count(*) FILTER (WHERE s.state = 'hidden')::integer, count(*) FILTER (WHERE s.state = 'away')::integer
    FROM named n
    JOIN seen e ON e.id = n.entry_id
    JOIN app.entry_file_states(ARRAY(SELECT DISTINCT i.file_id FROM named i)) s ON s.id = n.file_id
    LEFT JOIN LATERAL (
      SELECT x.name, x.content_type, x.size, x.number, x.scan_state
        FROM app.file f JOIN app.file_version x ON x.file_id = f.id
       WHERE s.state = 'shown' AND f.id = n.file_id
         AND (x.number = f.version OR (x.scan_state = 'pending' AND x.created_by = app.acting_account()))
       ORDER BY x.number DESC LIMIT 1) v ON true
   GROUP BY n.entry_id, n.field_id
$$;

-- --------------------------------------------------------------------------- writing

-- Files come after everything that app.hold_base_entries locks and before accounts and the sequence of
-- the changes. Nobody who holds a file waits for an entry.

-- Locks these entries of a table with all that their links name, and then the files that their fields get
-- or have. entries is an array of {id, version, links, files}, the last two lists of ids by field, version
-- only for an entry that is there already. Returns the entries whose files cannot be written: gone for one
-- that was deleted meanwhile, conflict when one of the fields has changed since the version, file_unknown for
-- a file that the account does not see, whether there is one or not, and file_limit.
CREATE FUNCTION app.hold_entry_files(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, outcome text, refused_field uuid, current_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id_form CONSTANT text := '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  ws CONSTANT uuid := (SELECT bt.workspace_id FROM app.base_table bt WHERE bt.id = t);
BEGIN
  PERFORM app.hold_base_entries(t, entries);
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'files') v(field, value)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field AND f.type = 'file'
     WHERE NOT CASE
       WHEN f.id IS NULL OR jsonb_typeof(v.value) <> 'array' THEN false
       ELSE (SELECT COALESCE(bool_and(jsonb_typeof(o.id) = 'string' AND (o.id #>> '{}') ~ id_form), true)
                    AND count(DISTINCT o.id) = count(*)
               FROM jsonb_array_elements(v.value) o(id)) END) THEN
    RAISE EXCEPTION 'a list of files does not fit the fields of the table' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.hold_files(ARRAY(
    SELECT w.id::uuid
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'files') v(field, value)
     CROSS JOIN LATERAL jsonb_array_elements_text(v.value) w(id)
    UNION
    SELECT r.file_id
      FROM jsonb_array_elements(entries) e(entry)
      JOIN app.base_entry_file r ON r.entry_id = (e.entry ->> 'id')::uuid AND e.entry -> 'files' ? r.field_id::text));
  RETURN QUERY
  WITH given AS MATERIALIZED (
    SELECT (e.entry ->> 'id')::uuid AS id, (e.entry ->> 'version')::integer AS version, e.entry -> 'files' AS files
      FROM jsonb_array_elements(entries) e(entry) WHERE e.entry -> 'files' <> '{}'
  ), refused AS (
    SELECT g.id, 'gone' AS reason, NULL::uuid AS field, 0 AS n, 0 AS current
      FROM given g WHERE g.version IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.base_entry b WHERE b.id = g.id)
    UNION ALL
    SELECT g.id, 'conflict', NULL, 1, b.version
      FROM given g JOIN app.base_entry b ON b.id = g.id
     WHERE g.version IS NOT NULL
       AND app.base_entry_conflicts(b.version, b.changed, jsonb_build_object('version', g.version, 'values', g.files))
    UNION ALL
    SELECT g.id, CASE WHEN jsonb_array_length(v.value) > u.sees THEN 'file_unknown' ELSE 'file_limit' END,
           v.field::uuid, 2, NULL
      FROM given g
     CROSS JOIN LATERAL jsonb_each(g.files) v(field, value)
     CROSS JOIN LATERAL (
       SELECT count(*) AS sees FROM jsonb_array_elements_text(v.value) w(id)
         JOIN app.file f ON f.id = w.id::uuid AND f.workspace_id = ws AND app.sees_file(f.id)) u
     CROSS JOIN LATERAL (
       SELECT count(*) AS stay
         FROM app.entry_file_states(ARRAY(SELECT r.file_id FROM app.base_entry_file r
                                           WHERE r.entry_id = g.id AND r.field_id = v.field::uuid)) s
        WHERE s.state <> 'shown') k
     WHERE jsonb_array_length(v.value) > u.sees OR jsonb_array_length(v.value) + k.stay > 100
  )
  SELECT DISTINCT ON (r.id) r.id, r.reason, r.field, r.current FROM refused r ORDER BY r.id, r.n, r.field;
END;
$$;

-- Sets the files in fields of entries as whole lists. What the account does not see and what is in the trash
-- stays behind them. entries is an array of {id, counted, files}, counted for an entry that has its new version
-- by the same call already. Returns the entries that changed.
CREATE FUNCTION app.set_entry_files(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, refused_field uuid, current_version integer, written boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids CONSTANT uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
BEGIN
  IF EXISTS (SELECT 1 FROM app.hold_entry_files(t, (
               SELECT jsonb_agg(e.entry - 'version' - 'links') FROM jsonb_array_elements(entries) e(entry))))
     OR cardinality(ids) <> (SELECT count(*) FROM app.base_entry b WHERE b.table_id = t AND b.id = ANY (ids)) THEN
    RAISE EXCEPTION 'nothing that the account can write' USING ERRCODE = 'check_violation';
  END IF;
  RETURN QUERY
  WITH given AS MATERIALIZED (
    SELECT (e.entry ->> 'id')::uuid AS id, COALESCE((e.entry ->> 'counted')::boolean, false) AS counted,
           v.field::uuid AS field,
           ARRAY(SELECT w.id::uuid FROM jsonb_array_elements_text(v.value) WITH ORDINALITY w(id, n) ORDER BY w.n) AS wanted
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'files') v(field, value)
  ), held AS MATERIALIZED (
    SELECT g.*, h.shown, h.others
      FROM given g
     CROSS JOIN LATERAL (
       SELECT COALESCE(array_agg(r.file_id ORDER BY r.position, r.file_id) FILTER (WHERE s.state = 'shown'), '{}') AS shown,
              COALESCE(array_agg(r.file_id ORDER BY r.position, r.file_id) FILTER (WHERE s.state <> 'shown'), '{}') AS others
         FROM app.base_entry_file r
         JOIN app.entry_file_states(ARRAY(SELECT i.file_id FROM app.base_entry_file i
                                           WHERE i.entry_id = g.id AND i.field_id = g.field)) s ON s.id = r.file_id
        WHERE r.entry_id = g.id AND r.field_id = g.field) h
     WHERE h.shown <> g.wanted
  ), removed AS (
    DELETE FROM app.base_entry_file r USING held h
     WHERE r.entry_id = h.id AND r.field_id = h.field AND r.file_id = ANY (h.shown) AND r.file_id <> ALL (h.wanted)
  ), added AS (
    INSERT INTO app.base_entry_file AS r (workspace_id, base_id, entry_id, field_id, file_id, position)
    SELECT b.workspace_id, b.base_id, b.id, h.field, w.id, w.n
      FROM held h JOIN app.base_entry b ON b.id = h.id
     CROSS JOIN LATERAL unnest(h.wanted || h.others) WITH ORDINALITY w(id, n)
    ON CONFLICT ON CONSTRAINT base_entry_file_once DO UPDATE SET position = excluded.position
     WHERE r.position <> excluded.position
  )
  UPDATE app.base_entry b
     SET version = b.version + c.step, updated_at = now(), updated_by = app.acting_account(),
         changed = b.changed || (SELECT jsonb_object_agg(k, b.version + c.step) FROM unnest(c.keys) k)
    FROM (SELECT h.id, CASE WHEN bool_or(h.counted) THEN 0 ELSE 1 END AS step, array_agg(h.field::text) AS keys
            FROM held h GROUP BY h.id) c
   WHERE b.id = c.id
  RETURNING b.id, b.base_id, 'changed', NULL::uuid, b.version, true;
END;
$$;

-- Locks an entry whose files are about to change, after its base and workspace, and keeps the base from being
-- archived until the end of the transaction. Null when the account may not edit there, false for an archived base.
CREATE FUNCTION app.hold_filed_entry(entry uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place CONSTANT uuid := (SELECT e.base_id FROM app.base_entry e WHERE e.id = entry);
BEGIN
  IF NOT (app.sees_base_entry(entry) AND app.has_place_permission(place, 'project.edit')) THEN
    RETURN NULL;
  END IF;
  PERFORM app.lock_places(ARRAY[place]);
  IF NOT app.hold_bases(ARRAY[place]) THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM app.base_entry e WHERE e.id = entry FOR NO KEY UPDATE;
  RETURN CASE WHEN app.sees_base_entry(entry) THEN true END;
END;
$$;

-- Attaches a file to the entry itself, behind all others. Neither the version of the entry nor who changed it
-- last follow. same: it is attached already. For file_unknown and file_limit see app.hold_entry_files.
CREATE FUNCTION app.attach_entry_file(entry uuid, target uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.hold_filed_entry(entry) IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write the entry' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.hold_files(ARRAY[target]);
  IF NOT app.sees_file(target) OR NOT EXISTS (
    SELECT 1 FROM app.file f JOIN app.base_entry e ON e.workspace_id = f.workspace_id WHERE f.id = target AND e.id = entry) THEN
    RETURN 'file_unknown';
  END IF;
  IF EXISTS (SELECT 1 FROM app.base_entry_file r WHERE r.entry_id = entry AND r.field_id IS NULL AND r.file_id = target) THEN
    RETURN 'same';
  END IF;
  IF (SELECT count(*) FROM app.base_entry_file r WHERE r.entry_id = entry AND r.field_id IS NULL) >= 100 THEN
    RETURN 'file_limit';
  END IF;
  INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, file_id, position)
  SELECT e.workspace_id, e.base_id, e.id, target,
         (SELECT COALESCE(max(r.position), 0) + 1 FROM app.base_entry_file r WHERE r.entry_id = e.id AND r.field_id IS NULL)
    FROM app.base_entry e WHERE e.id = entry;
  RETURN 'attached';
END;
$$;

-- Ends it, the file stays where it is. false without an attachment that the account sees.
CREATE FUNCTION app.detach_entry_file(entry uuid, target uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.hold_filed_entry(entry) IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write the entry' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.hold_files(ARRAY[target]);
  DELETE FROM app.base_entry_file r
   WHERE r.entry_id = entry AND r.field_id IS NULL AND r.file_id = target AND app.sees_file(target);
  RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------- reading and usages

-- As before, but the files of an entry are no more in its document than its links.
CREATE OR REPLACE FUNCTION app.check_base_values(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id_form CONSTANT text := '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  accounts uuid[];
BEGIN
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field
     WHERE NOT CASE
       WHEN f.id IS NULL OR f.type IN ('created_at', 'updated_at', 'created_by', 'updated_by', 'link', 'lookup', 'formula',
                                        'file')
         THEN false
       WHEN v.value = 'null'::jsonb THEN true
       WHEN f.type = 'number' THEN jsonb_typeof(v.value) = 'number'
       WHEN f.type = 'checkbox' THEN jsonb_typeof(v.value) = 'boolean'
       WHEN f.type = 'multi_select' THEN
         CASE WHEN jsonb_typeof(v.value) = 'array' THEN
           jsonb_array_length(v.value) > 0
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v.value) o(id)
                            WHERE jsonb_typeof(o.id) <> 'string' OR (o.id #>> '{}') !~ id_form)
         ELSE false END
       WHEN jsonb_typeof(v.value) <> 'string' THEN false
       WHEN f.type IN ('single_select', 'person') THEN (v.value #>> '{}') ~ id_form
       WHEN f.type = 'date' THEN (v.value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       ELSE (v.value #>> '{}') ~ '\S'
     END) THEN
    RAISE EXCEPTION 'a value does not fit the fields of the table' USING ERRCODE = 'check_violation';
  END IF;
  accounts := ARRAY(
    SELECT DISTINCT (v.value #>> '{}')::uuid
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field AND f.type = 'person'
     WHERE v.value <> 'null'::jsonb);
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (accounts) ORDER BY u.id FOR SHARE;
  IF EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = ANY (accounts) AND u.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the account is locked or deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_open';
  END IF;
END;
$$;

-- As before, with fields that hold files: a list, so that it has neither an order nor groups.
CREATE OR REPLACE FUNCTION app.base_linked_fields(t uuid, named text[]) RETURNS app.base_linked[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.base_field f
                  WHERE f.table_id = t AND f.type IN ('link', 'lookup', 'formula', 'file') AND f.id::text = ANY (named)) THEN
    RETURN '{}';
  END IF;
  RETURN ARRAY(
    SELECT ROW(f.id, f.workspace_id, e, k.aggregation, d.id, d.type, r.type,
               CASE WHEN r.type = 'hidden' THEN 'NULL::text'
                    WHEN k.aggregation = 'count' THEN format('COALESCE(%I.value, 0)', f.id)
                    WHEN r.type = 'date' THEN format('(%I.value COLLATE "C")', f.id)
                    ELSE format('%I.value', f.id) END)::app.base_linked
      FROM app.base_field f
      LEFT JOIN app.base_link_ends(t) e ON e.field_id = COALESCE(f.link_field_id, f.id)
      LEFT JOIN app.base_lookup k ON k.field_id = f.id
      LEFT JOIN (
        SELECT x.id, x.table_id, COALESCE(app.base_formula_type(m.result), x.type) AS type
          FROM app.base_field x LEFT JOIN app.base_formula m ON m.field_id = x.id AND m.stored) d
        ON d.id = k.target_field_id AND d.table_id = e.other_table_id AND e.visible
     CROSS JOIN LATERAL (
       SELECT CASE
         WHEN f.type = 'link' THEN 'link'
         WHEN k.aggregation = 'count' THEN 'number'
         WHEN k.aggregation = 'list' AND d.type NOT IN ('link', 'lookup', 'formula', 'file') THEN 'list'
         WHEN k.aggregation IN ('sum', 'average') AND d.type = 'number' THEN 'number'
         WHEN k.aggregation IN ('min', 'max') AND d.type IN ('number', 'date', 'created_at', 'updated_at') THEN d.type
         ELSE 'hidden' END AS type) r
     WHERE f.table_id = t AND f.type IN ('link', 'lookup') AND f.id::text = ANY (named)
    UNION ALL
    SELECT ROW(f.id, f.workspace_id, NULL::app.base_link_end, CASE WHEN m.stored THEN NULL ELSE 'formula' END, NULL, NULL,
               x.type, CASE WHEN x.type = 'hidden' THEN 'NULL::text'
                            WHEN m.stored THEN app.base_value_sql(f.id, x.type)
                            WHEN x.type = 'date' THEN format('(%I.value COLLATE "C")', f.id)
                            ELSE format('%I.value', f.id) END)::app.base_linked
      FROM app.base_field f LEFT JOIN app.base_formula m ON m.field_id = f.id
     CROSS JOIN LATERAL (
       SELECT COALESCE(CASE WHEN m.bases <@ ARRAY(SELECT app.places_with_permission('project.view'))
                            THEN app.base_formula_type(m.result) END, 'hidden') AS type) x
     WHERE f.table_id = t AND f.type = 'formula' AND f.id::text = ANY (named)
    UNION ALL
    SELECT ROW(f.id, f.workspace_id, NULL::app.base_link_end, 'file', NULL, NULL, 'list', NULL)::app.base_linked
      FROM app.base_field f WHERE f.table_id = t AND f.type = 'file' AND f.id::text = ANY (named));
END;
$$;

CREATE OR REPLACE FUNCTION app.base_linked_rows_sql(l app.base_linked, of_entries boolean, ids text DEFAULT NULL) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  e app.base_link_end := l.link;
  -- The columns of both ends, of which each has its own index.
  own text := CASE WHEN e.outgoing THEN 'entry_id' ELSE 'target_entry_id' END;
  other text := CASE WHEN NOT e.outgoing THEN 'entry_id' ELSE format('target_%s_id', e.other_kind) END;
  chosen text;
BEGIN
  IF l.aggregation = 'file' THEN
    chosen := format('r.field_id = %L', l.field_id) || CASE WHEN of_entries THEN ' AND r.entry_id = ANY ($2)' ELSE '' END;
    RETURN format(
      'SELECT r.entry_id, r.file_id AS target_id, r.position AS place, g.state = ''shown'' AS visible, NULL::text AS name
         FROM app.base_entry_file r
         JOIN app.entry_file_states(ARRAY(SELECT DISTINCT r.file_id FROM app.base_entry_file r WHERE %1$s)) g
           ON g.id = r.file_id AND g.state <> ''away''
        WHERE %1$s', chosen);
  END IF;
  IF e.link_id IS NULL THEN
    RETURN 'SELECT NULL::uuid AS entry_id, NULL::uuid AS target_id, 0::bigint AS place, false AS visible,
                   NULL::text AS name WHERE false';
  END IF;
  chosen := format('l.field_id = %L', e.link_id)
    || CASE WHEN of_entries THEN format(' AND l.%I = ANY ($2)', own) ELSE '' END
    || CASE WHEN ids IS NOT NULL THEN format(' AND l.%I = ANY (%s)', other, ids) ELSE '' END;
  IF e.other_kind = 'entry' THEN
    RETURN format(
      'SELECT l.%I AS entry_id, l.%I AS target_id, l.%I AS place, %L::boolean AS visible, NULL::text AS name
         FROM app.base_entry_link l WHERE %s',
      own, other, CASE WHEN e.outgoing THEN 'position' ELSE 'target_position' END, e.visible, chosen);
  END IF;
  RETURN format(
    'SELECT l.entry_id, l.%1$I AS target_id, l.position AS place, g.visible, g.name
       FROM app.base_entry_link l
       JOIN app.base_link_targets(%2$L, %3$L, %4$s) g ON g.id = l.%1$I
      WHERE %5$s',
    other, l.workspace_id, e.other_kind,
    COALESCE(ids, format('ARRAY(SELECT DISTINCT l.%I FROM app.base_entry_link l WHERE %s)', other, chosen)), chosen);
END;
$$;

CREATE OR REPLACE FUNCTION app.base_linked_filled_sql(l app.base_linked) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN l.type = 'link' OR l.aggregation = 'file'
    THEN format('SELECT r.entry_id, bool_or(r.visible) AS filled, count(*) FILTER (WHERE NOT r.visible) AS hidden
                   FROM (%s) r GROUP BY r.entry_id', app.base_linked_rows_sql(l, false))
    ELSE format('SELECT r.entry_id, bool_or(x.value IS NOT NULL) AS filled, 0 AS hidden
                   FROM (%s) r JOIN %s x ON x.id = r.target_id GROUP BY r.entry_id',
                app.base_linked_rows_sql(l, false),
                app.base_linked_targets_sql(l, app.base_value_sql(l.target_id, l.target_type, 'x'), false)) END
$$;

CREATE OR REPLACE FUNCTION app.base_filter_sql(
  t uuid, request jsonb, linked app.base_linked[], OUT source text, OUT conditions text, OUT docs jsonb[]
)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c record;
  matching text;
  -- The links of the entry to what has a value, and those that match.
  filled text;
  hits text;
  ids text;
  term text;
  -- The entries that a link or list under an "or" finds, each set read once and joined to e.
  sets text := '';
  n integer := 0;
BEGIN
  source := 'app.base_entry e';
  conditions := '';
  docs := '{}';
  FOR c IN
    SELECT f.id, COALESCE(l.type, f.type) AS type, COALESCE(l.value, app.base_value_sql(f.id, f.type)) AS value, l AS link,
           CASE WHEN l.field_id IS NULL THEN 'e' END AS entry, a.entry ->> 'op' AS op,
           a.entry -> 'values' AS given, a.path || ',values' AS path, a.joined, a.opening, a.closing
      FROM app.base_filter_conditions(request) a
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = a.entry ->> 'field'
      LEFT JOIN unnest(linked) l ON l.field_id = f.id
     ORDER BY a.n
  LOOP
    IF c.id IS NULL THEN
      RAISE EXCEPTION 'not a field of the table' USING ERRCODE = 'check_violation';
    END IF;
    IF (CASE WHEN jsonb_typeof(c.given) IS DISTINCT FROM 'array' THEN false
             WHEN (c.link).aggregation = 'file' THEN c.op IN ('eq', 'ne') AND c.given <@ '[null]'
             WHEN c.op IN ('eq', 'ne') THEN true
             WHEN c.op = 'contains' THEN c.type IN ('text', 'long_text', 'url', 'email', 'hidden')
             WHEN c.op IN ('lt', 'lte', 'gt', 'gte') THEN
               c.type IN ('number', 'date', 'created_at', 'updated_at', 'hidden') AND jsonb_array_length(c.given) = 1
        END) IS NOT TRUE THEN
      RAISE EXCEPTION 'the comparison does not fit the field' USING ERRCODE = 'check_violation';
    END IF;

    IF c.type IN ('link', 'list') THEN
      IF c.type = 'link' THEN
        ids := format(
          'ARRAY(SELECT v.id::uuid FROM jsonb_array_elements_text($1 #> ''{%s}'') v(id) WHERE v.id IS NOT NULL)', c.path);
        filled := format('(%s) r WHERE r.visible', app.base_linked_rows_sql(c.link, false));
        hits := format('(%s) r WHERE r.visible', app.base_linked_rows_sql(c.link, false, ids));
        matching := format('r.target_id = ANY (%s)', ids);
      ELSIF (c.link).aggregation = 'file' THEN
        filled := format('(%s) r WHERE r.visible', app.base_linked_rows_sql(c.link, false));
        hits := filled;
        matching := 'false';
      ELSE
        filled := app.base_value_sql((c.link).target_id, (c.link).target_type, 'x');
        SELECT m.docs, m.matching INTO docs, matching
          FROM app.base_matching_sql('x', (c.link).target_id, (c.link).target_type, filled, c.op, c.given, c.path, docs) m;
        filled := format('(%s) r JOIN app.base_entry x ON x.id = r.target_id WHERE r.visible AND %s IS NOT NULL',
                         app.base_linked_rows_sql(c.link, false), filled);
        hits := format('(%s) r JOIN app.base_entry x ON x.id = r.target_id WHERE r.visible AND (%s)',
                       app.base_linked_rows_sql(c.link, false), matching);
      END IF;
      -- An EXISTS under an OR would run once per entry, because PostgreSQL makes no join of it.
      IF c.joined THEN
        n := n + 1;
        IF c.given @> '[null]' THEN
          sets := sets || format(
            ' LEFT JOIN (SELECT r.entry_id, bool_or(%s) IS TRUE AS hit FROM %s GROUP BY r.entry_id) m%s ON m%3$s.entry_id = e.id',
            matching, filled, n);
          term := format(CASE c.op WHEN 'ne' THEN 'm%s.hit IS FALSE' ELSE 'm%1$s.entry_id IS NULL OR m%1$s.hit' END, n);
        ELSE
          sets := sets || format(
            ' LEFT JOIN (SELECT DISTINCT r.entry_id FROM %s) m%s ON m%2$s.entry_id = e.id', hits, n);
          term := format(CASE c.op WHEN 'ne' THEN 'm%s.entry_id IS NULL' ELSE 'm%s.entry_id IS NOT NULL' END, n);
        END IF;
        conditions := conditions || c.opening || format('(%s)', term) || c.closing;
      ELSIF c.op = 'ne' THEN
        IF NOT c.given <@ '[null]' THEN
          conditions := conditions || format(' AND NOT EXISTS (SELECT 1 FROM %s AND r.entry_id = e.id)', hits);
        END IF;
        IF c.given @> '[null]' THEN
          conditions := conditions || format(' AND EXISTS (SELECT 1 FROM %s AND r.entry_id = e.id)', filled);
        END IF;
      ELSIF c.given <@ '[null]' THEN
        conditions := conditions || CASE c.given WHEN '[]' THEN ' AND false'
          ELSE format(' AND NOT EXISTS (SELECT 1 FROM %s AND r.entry_id = e.id)', filled) END;
      ELSIF c.given @> '[null]' THEN
        conditions := conditions || format(
          ' AND NOT EXISTS (SELECT 1 FROM (SELECT r.entry_id FROM %s GROUP BY r.entry_id HAVING bool_or(%s) IS NOT TRUE) r
                             WHERE r.entry_id = e.id)', filled, matching);
      ELSIF c.type = 'link' AND source = 'app.base_entry e' THEN
        source := format('(SELECT DISTINCT r.entry_id FROM %s) s
          CROSS JOIN LATERAL (SELECT b.* FROM app.base_entry b WHERE b.id = s.entry_id OFFSET 0) e', hits);
      ELSE
        conditions := conditions || format(' AND EXISTS (SELECT 1 FROM %s AND r.entry_id = e.id)', hits);
      END IF;
      CONTINUE;
    END IF;

    SELECT m.docs, m.matching INTO docs, matching
      FROM app.base_matching_sql(c.entry, c.id, c.type, c.value, c.op, c.given, c.path, docs) m;
    IF c.op IN ('eq', 'ne') AND c.given @> '[null]' THEN
      matching := format('%s OR %s IS NULL', matching, c.value);
    END IF;
    conditions := conditions || c.opening
      || format(CASE c.op WHEN 'ne' THEN '(%s) IS NOT TRUE' ELSE '(%s)' END, matching) || c.closing;
  END LOOP;
  source := source || sets;
END;
$$;

-- As before, with the entries of bases. None of these is in a personal area. Those that are gone, or name the
-- file in a field that is, do not count.
CREATE OR REPLACE FUNCTION app.count_hidden_usages(files uuid[]) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH visible AS MATERIALIZED (
    SELECT app.places_with_permission('project.view') AS id
  ), seen AS MATERIALIZED (
    SELECT f.id FROM app.file f
     WHERE f.id = ANY (files) AND f.place_id IN (SELECT v.id FROM visible v)
       AND (f.only_for IS NULL OR f.only_for = app.acting_account())
       AND (f.deleted_at IS NULL OR app.may_restore_file(f))
  )
  SELECT (
    (SELECT count(DISTINCT u.page_id)
       FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
      WHERE u.file_id IN (SELECT s.id FROM seen s)
        AND p.place_id NOT IN (SELECT v.id FROM visible v)
        AND NOT app.is_private_place(p.place_id) AND NOT app.is_place_trashed(p.place_id))
    + (SELECT count(DISTINCT a.task_id)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id IN (SELECT s.id FROM seen s)
          AND a.project_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(a.project_id) AND NOT app.is_place_trashed(a.project_id))
    + (SELECT count(DISTINCT u.board_id)
         FROM app.board_file_usage u JOIN app.board b ON b.id = u.board_id AND b.deleted_at IS NULL
        WHERE u.file_id IN (SELECT s.id FROM seen s)
          AND b.place_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(b.place_id) AND NOT app.is_place_trashed(b.place_id))
    + (SELECT count(DISTINCT r.entry_id)
         FROM app.base_entry_file r
        WHERE r.file_id IN (SELECT s.id FROM seen s)
          AND r.base_id NOT IN (SELECT v.id FROM visible v) AND NOT app.is_base_entry_gone(r.entry_id)
          AND (r.field_id IS NULL OR EXISTS (SELECT 1 FROM app.base_field f WHERE f.id = r.field_id)))
  )::integer
$$;

-- As before, with the entries of bases, also in the trash like everything here.
CREATE OR REPLACE FUNCTION app.files_used_outside(files uuid[], pages uuid[])
  RETURNS TABLE (file_id uuid, used boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id,
         EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = f.id)
         OR EXISTS (SELECT 1 FROM app.base_entry_file r WHERE r.file_id = f.id)
         OR EXISTS (SELECT 1 FROM app.content_file u
                     WHERE u.file_id = f.id AND (u.content_id = ANY (pages)) IS NOT TRUE)
    FROM (SELECT DISTINCT x AS id FROM unnest(files) x) f
   WHERE app.sees_file(f.id)
$$;

CREATE OR REPLACE FUNCTION app.files_of_pages(pages uuid[], from_place uuid, read_now jsonb)
  RETURNS TABLE (file_id uuid, stays boolean)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  shown CONSTANT uuid[] := ARRAY(SELECT app.files_shown(pages, from_place, read_now));
  ws CONSTANT uuid := (SELECT p.workspace_id FROM app.place p WHERE p.id = from_place);
  hidden CONSTANT uuid[] := ARRAY(
    SELECT pl.id FROM app.place pl
     WHERE pl.workspace_id = ws AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)
       AND app.is_concealed(pl.id));
  named uuid[];
BEGIN
  IF cardinality(shown) = 0 THEN
    RETURN;
  END IF;
  named := ARRAY(
    SELECT i.id
      FROM app.content p
     CROSS JOIN LATERAL (
       SELECT encode(g.yjs_update, 'escape') AS body FROM app.content_change g
        WHERE g.content_id = p.id AND g.revision > COALESCE(p.followed, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.content_checkpoint s
        WHERE s.content_id = p.id AND s.revision > COALESCE(p.followed, -1)
       UNION ALL
       SELECT p.markdown
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE p.workspace_id = ws AND p.id <> ALL (pages) AND p.place_id <> ALL (hidden) AND i.id = ANY (shown)
       AND (p.followed IS NULL OR p.followed < p.revision)
    UNION
    SELECT i.id
      FROM (SELECT COALESCE(d.text, t.description) AS body
              FROM app.task t LEFT JOIN app.task_description_head d ON d.task_id = t.id
             WHERE t.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(t.id))
            UNION ALL
            SELECT c.body FROM app.task_comment c
             WHERE c.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(c.task_id))
            UNION ALL
            SELECT c.body FROM app.base_comment c WHERE c.workspace_id = ws) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE x.body LIKE '%file=%' AND i.id = ANY (shown));
  RETURN QUERY
    SELECT s.id,
           s.id = ANY (named)
           OR EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = s.id)
           OR EXISTS (SELECT 1 FROM app.base_entry_file r WHERE r.file_id = s.id)
           OR EXISTS (SELECT 1 FROM app.content_file u JOIN app.content p ON p.id = u.content_id
                       WHERE u.file_id = s.id AND u.content_id <> ALL (pages) AND p.place_id <> ALL (hidden))
           OR EXISTS (SELECT 1 FROM app.page_import_origin o
                        JOIN app.page_import m ON m.place_id = o.place_id AND m.source = o.source
                        JOIN app.page_import_item t ON t.import_id = m.id AND t.step = 'content'
                       WHERE o.file_id = s.id)
           -- The usages of older pages are not complete until this is done.
           OR EXISTS (SELECT 1 FROM app.job j
                       WHERE j.type = 'files.usage_backfill' AND j.status IN ('queued', 'running'))
      FROM unnest(shown) AS s (id);
END;
$$;

-- ----------------------------------------------------------------------------------- the trash

-- As before, with the number of comments that go along with the entries, and with the files in a field as its
-- values. That files stay needs no word.
CREATE OR REPLACE FUNCTION app.base_deletion_effect(t uuid, field uuid, entries uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  -- The fields that go themselves.
  going uuid[];
  linking uuid[];
  readers uuid[];
  found integer;
  links integer;
  comments integer := 0;
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t),
                              CASE WHEN entries IS NULL THEN 'project.manage' ELSE 'project.edit' END) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  IF entries IS NOT NULL THEN
    going := '{}';
    entries := ARRAY(SELECT b.id FROM app.base_entry b WHERE b.table_id = t AND b.id = ANY (entries));
    found := cardinality(entries);
    comments := (SELECT count(*) FROM app.base_comment c WHERE c.entry_id = ANY (entries) AND c.deleted_at IS NULL);
    SELECT count(DISTINCT (LEAST(l.entry_id, l.other_id), GREATEST(l.entry_id, l.other_id), k.field_id)),
           array_agg(DISTINCT l.other_field_id) FILTER (WHERE l.other_id <> ALL (entries) AND l.other_field_id IS NOT NULL)
      INTO links, linking
      FROM app.base_links_at(entries) l JOIN app.base_link k ON k.field_id = COALESCE(l.field_id, l.other_field_id)
                                                             OR k.target_field_id = l.field_id
     WHERE NOT l.other_gone;
  ELSE
    going := ARRAY(SELECT f.id FROM app.base_field f WHERE f.table_id = t AND (field IS NULL OR f.id = field)
                   UNION SELECT f.id FROM app.base_field f WHERE f.id = app.other_base_side(field));
    IF field IS NULL THEN
      found := (SELECT count(*) FROM app.base_entry b WHERE b.table_id = t);
      comments := (SELECT count(*) FROM app.base_entry b JOIN app.base_comment c ON c.entry_id = b.id
                    WHERE b.table_id = t AND c.deleted_at IS NULL);
    ELSE
      found := (SELECT count(*) FROM app.base_entry b
                 WHERE b.table_id = t AND b.doc ? field::text
                   AND NOT EXISTS (SELECT 1 FROM app.base_field f WHERE f.id = field AND f.type = 'formula'))
        + (SELECT count(DISTINCT CASE k.field_id WHEN field THEN l.entry_id ELSE l.target_entry_id END)
             FROM app.base_link k JOIN app.base_entry_link l ON l.field_id = k.field_id
            WHERE field IN (k.field_id, k.target_field_id))
        + (SELECT count(DISTINCT b.id) FROM app.base_entry_file r JOIN app.base_entry b ON b.id = r.entry_id
            WHERE r.field_id = field);
    END IF;
    links := (SELECT count(*) FROM app.base_link k JOIN app.base_entry_link l ON l.field_id = k.field_id
               WHERE l.target_entry_id IS NOT NULL
                 AND CASE WHEN field IS NULL THEN t IN (k.table_id, k.target_table_id)
                          ELSE field IN (k.field_id, k.target_field_id) END);
    linking := CASE WHEN field IS NULL THEN ARRAY(
      SELECT CASE k.table_id WHEN t THEN k.target_field_id ELSE k.field_id END FROM app.base_link k
       WHERE t IN (k.table_id, k.target_table_id) AND k.table_id IS DISTINCT FROM k.target_table_id
         AND (k.table_id <> t OR k.target_field_id IS NOT NULL)) ELSE '{}' END;
  END IF;
  linking := COALESCE(linking, '{}');
  readers := ARRAY(
    WITH RECURSIVE reader (id) AS (
      SELECT unnest(going || linking)
      UNION
      SELECT n.id FROM reader d CROSS JOIN LATERAL (
        SELECT u.field_id AS id FROM app.base_formula_use u WHERE u.used_field_id = d.id
        UNION ALL
        SELECT k.field_id FROM app.base_lookup k WHERE k.target_field_id = d.id
        UNION ALL
        SELECT f.id FROM app.base_field f WHERE f.link_field_id = d.id) n)
    SELECT f.id FROM reader r JOIN app.base_field f ON f.id = r.id
     WHERE NOT f.lacks AND f.id <> ALL (going || linking));
  RETURN jsonb_build_object(
    'entries', found, 'links', links, 'comments', comments, 'fields', to_jsonb(linking), 'readers', to_jsonb(readers),
    'going', to_jsonb(going),
    'views', (SELECT COALESCE(jsonb_agg(v.id), '[]') FROM app.base_view v
               WHERE entries IS NULL
                 AND (field IS NULL AND v.table_id = t
                   OR field IS NOT NULL AND v.table_id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (going))
                      AND EXISTS (SELECT 1 FROM unnest(going) g (id) WHERE strpos(v.options::text, g.id::text) > 0))));
END;
$$;

-- As before. The files in a field are rows of their own like its links, and only these rows go.
CREATE OR REPLACE FUNCTION app.purge_base_values(f uuid, after_revision integer, after_id uuid, most integer)
  RETURNS TABLE (cleared integer, last_revision integer, last_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.base_field_with_trash;
  batch uuid[];
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.* INTO target FROM app.base_field_with_trash s WHERE s.id = f AND s.purge_started_at IS NOT NULL;
  IF target.type = 'link' THEN
    DELETE FROM app.base_entry_link_with_trash l
     WHERE l.ctid = ANY (ARRAY(SELECT x.ctid FROM app.base_entry_link_with_trash x
                                WHERE x.field_id IN (SELECT k.field_id FROM app.base_link_with_trash k
                                                      WHERE f IN (k.field_id, k.target_field_id)) LIMIT most));
    GET DIAGNOSTICS cleared = ROW_COUNT;
    RETURN NEXT;
    RETURN;
  ELSIF target.type = 'file' THEN
    DELETE FROM app.base_entry_file r
     WHERE r.ctid = ANY (ARRAY(SELECT x.ctid FROM app.base_entry_file x WHERE x.field_id = f LIMIT most));
    GET DIAGNOSTICS cleared = ROW_COUNT;
    -- At last the entries themselves, which tell when it was changed.
    IF cleared > 0 THEN
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;
  SELECT array_agg(n.id), (array_agg(n.formula_revision ORDER BY n.formula_revision DESC, n.id DESC))[1],
         (array_agg(n.id ORDER BY n.formula_revision DESC, n.id DESC))[1]
    INTO batch, last_revision, last_id
    FROM (SELECT e.id, e.formula_revision FROM app.base_entry_with_trash e
           WHERE e.table_id = target.table_id AND (e.formula_revision, e.id) > (after_revision, after_id)
           ORDER BY e.formula_revision, e.id LIMIT most) n;
  PERFORM 1 FROM app.base_entry_with_trash e WHERE e.id = ANY (batch) ORDER BY e.id FOR NO KEY UPDATE;
  PERFORM set_config('buketz.base_purge', 'on', true);
  UPDATE app.base_entry_with_trash e
     SET doc = e.doc - f::text, changed = e.changed - f::text, formula_errors = NULLIF(e.formula_errors - f::text, '{}')
   WHERE e.id = ANY (batch) AND (e.doc ? f::text OR e.changed ? f::text OR e.formula_errors ? f::text);
  GET DIAGNOSTICS cleared = ROW_COUNT;
  PERFORM set_config('buketz.base_purge', '', true);
  RETURN NEXT;
END;
$$;

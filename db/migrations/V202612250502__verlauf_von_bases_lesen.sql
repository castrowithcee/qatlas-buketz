-- Reading the history of the entries of bases, and what it loses with a field that is deleted for good.

-- What an entry was created with. That is not kept with the creation, because it follows: the oldest value before of
-- a later change, or the present one where there was none.
CREATE FUNCTION app.base_values_at_creation(entry uuid, op uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
  WITH own AS MATERIALIZED (
    SELECT e.id, e.table_id, e.doc, e.converted FROM app.base_entry_with_trash e WHERE e.id = entry
  ), field AS MATERIALIZED (
    SELECT f.id, f.id::text AS key, f.type FROM app.base_field_with_trash f WHERE f.table_id = (SELECT o.table_id FROM own o)
  ), later AS MATERIALIZED (
    SELECT h.seq, k.key, h.before -> k.key AS before, h.after -> k.key AS after
      FROM app.base_history_change h CROSS JOIN LATERAL jsonb_object_keys(h.before || h.after) k (key)
     WHERE h.entry_id = entry AND h.operation_id <> op
  ), single AS (
    SELECT DISTINCT ON (l.key) l.key, l.before AS value FROM later l
     WHERE l.key <> 'files' AND l.key NOT IN (SELECT f.key FROM field f WHERE f.type IN ('link', 'file'))
     ORDER BY l.key, l.seq
  ), present AS (
    SELECT v.key, v.value FROM own o CROSS JOIN LATERAL jsonb_each(app.mark_base_values(
      o.doc - ARRAY(SELECT f.key FROM field f WHERE f.type = 'formula'), app.base_conversion_marks(ARRAY[o.table_id]),
      COALESCE(o.converted, '{}'))) v
    UNION ALL
    SELECT 'description', to_jsonb(d.text) FROM app.base_entry_description d WHERE d.entry_id = entry AND d.text <> ''
  ), listed AS (
    SELECT l.field_id::text AS key, to_jsonb(l.target_id) AS id, 1 AS step
      FROM app.base_entry_link_with_trash l
     WHERE l.entry_id = entry AND NOT app.is_private_elsewhere(l.target_base_id, l.base_id)
    UNION ALL
    SELECT k.target_field_id::text, to_jsonb(l.entry_id), 1
      FROM app.base_entry_link_with_trash l JOIN app.base_link_with_trash k ON k.field_id = l.field_id
     WHERE l.target_entry_id = entry AND k.target_field_id IS NOT NULL
       AND NOT app.is_private_elsewhere(l.base_id, l.target_base_id)
    UNION ALL
    SELECT COALESCE(r.field_id::text, 'files'), to_jsonb(r.file_id), 1 FROM app.base_entry_file r WHERE r.entry_id = entry
    UNION ALL
    SELECT l.key, i.id, i.step
      FROM (SELECT * FROM later x WHERE x.key = 'files' OR x.key IN (SELECT f.key FROM field f WHERE f.type IN ('link', 'file'))) l
     CROSS JOIN LATERAL (
       SELECT x.id, 1 AS step FROM jsonb_array_elements(COALESCE(l.before, '[]')) x (id)
       UNION ALL SELECT x.id, -1 FROM jsonb_array_elements(COALESCE(l.after, '[]')) x (id)) i
  )
  SELECT COALESCE(jsonb_object_agg(v.key, v.value), '{}') FROM (
    SELECT s.key, s.value FROM single s WHERE s.value IS NOT NULL
    UNION ALL
    SELECT p.key, p.value FROM present p WHERE p.key NOT IN (SELECT s.key FROM single s)
    UNION ALL
    SELECT i.key, jsonb_agg(i.id) FROM (SELECT l.key, l.id FROM listed l GROUP BY l.key, l.id HAVING sum(l.step) > 0) i GROUP BY i.key) v
$$;

-- The values with texts of at most so many characters. One that is longer is { value, since?, length }.
CREATE FUNCTION app.cut_base_values(vals jsonb, longest integer) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN longest IS NULL OR vals = '{}' THEN vals ELSE (
    SELECT jsonb_object_agg(v.key, CASE WHEN length(t.text) > longest
             THEN CASE jsonb_typeof(v.value) WHEN 'object' THEN v.value ELSE '{}' END
                  || jsonb_build_object('value', left(t.text, longest), 'length', length(t.text))
             ELSE v.value END)
      FROM jsonb_each(vals) v
     CROSS JOIN LATERAL (
       SELECT CASE jsonb_typeof(v.value) WHEN 'string' THEN v.value #>> '{}' WHEN 'object' THEN v.value ->> 'value' END AS text) t) END
$$;

-- What links and files are to the acting account. shown: it sees them. away: it would, but they are deleted. Every
-- other one it is not told apart: hidden, whether it is there or not. of_base: where the entries that a field leads to
-- are, null for everything else.
CREATE FUNCTION app.base_history_targets(ws uuid, of_kind text, of_base uuid, ids uuid[])
  RETURNS TABLE (id uuid, state text, name jsonb, is_deleted boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v (id)),
  known AS (
    SELECT e.id, 'shown' AS state, app.base_entry_name(f.id, f.type, e.doc, f.conversion_id, e.converted) AS name,
           e.deleted_at IS NOT NULL AS is_deleted
      FROM app.base_entry_with_trash e
      JOIN app.base_table t ON t.id = e.table_id
     CROSS JOIN LATERAL (
       SELECT x.id, x.type, x.conversion_id FROM app.base_field x WHERE x.table_id = t.id ORDER BY x.position, x.id LIMIT 1) f
     WHERE of_kind = 'entry' AND e.id = ANY (ids) AND of_base IN (SELECT p.id FROM places p)
    UNION ALL
    SELECT t.id, 'shown', to_jsonb(t.name), false FROM app.base_link_targets(ws, of_kind, ids) t
     WHERE of_kind IN ('task', 'project', 'page') AND t.visible
    UNION ALL
    SELECT t.id, 'away', NULL, true FROM app.task t
     WHERE of_kind = 'task' AND t.id = ANY (ids) AND t.deleted_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = t.id AND tp.grants
                                                       AND tp.project_id IN (SELECT p.id FROM places p))
    UNION ALL
    SELECT x.id, 'away', NULL, true FROM app.project x
     WHERE of_kind = 'project' AND x.id = ANY (ids) AND app.is_place_trashed(x.id)
       AND app.has_place_permission_with_trash(x.id, 'project.view')
    UNION ALL
    SELECT x.id, 'away', NULL, true FROM app.page x
     WHERE of_kind = 'page' AND x.id = ANY (ids) AND x.deleted_at IS NOT NULL AND x.place_id IN (SELECT p.id FROM places p)
    UNION ALL
    SELECT s.id, s.state, CASE s.state WHEN 'shown' THEN to_jsonb(f.name) END, s.state = 'away'
      FROM app.entry_file_states(ids) s JOIN app.file f ON f.id = s.id WHERE of_kind = 'file'
  )
  SELECT i.id, COALESCE(k.state, CASE WHEN of_base IN (SELECT p.id FROM places p) THEN 'away' ELSE 'hidden' END),
         k.name, COALESCE(k.is_deleted, false)
    FROM (SELECT DISTINCT x.id FROM unnest(ids) x (id)) i LEFT JOIN known k ON k.id = i.id
$$;

-- Changes of entries of a base, the newest first, behind before_seq if there is one: those of a line, of one operation,
-- or of an entry, any of them null. For who may see the history of the base, and without tables in the trash.
--   before, after  as app.base_history_change has them, but without links and files. Texts of at most longest
--                  characters, see app.cut_base_values
--   lists          of links and files by field { added, removed }, each { items, more, hidden, unavailable }: what the
--                  account sees as { id, name, deleted }, at most named of them, and otherwise only how many. unavailable
--                  ones are deleted
CREATE FUNCTION app.base_history_changes(
  b uuid, line uuid, op uuid, entry uuid, before_seq bigint, most integer, longest integer, named integer
) RETURNS TABLE (
    line_id uuid, operation_id uuid, entry_id uuid, table_id uuid, entry_name jsonb, is_trashed boolean, kind text,
    seq bigint, changed_at timestamptz, "before" jsonb, "after" jsonb, lists jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  ws     uuid;
  tables uuid[];
  found  jsonb;
  listed text[];
  items  jsonb;
BEGIN
  IF app.has_place_permission(b, 'project.history') IS NOT TRUE OR num_nonnulls(line, entry) = 0 THEN
    RETURN;
  END IF;
  ws := (SELECT x.workspace_id FROM app.base x WHERE x.id = b);
  tables := ARRAY(SELECT t.id FROM app.base_table t WHERE t.base_id = b);
  EXECUTE format(
    'SELECT COALESCE(jsonb_agg(to_jsonb(x)), ''[]'') FROM (
       SELECT h.entry_id, h.operation_id, h.line_id, h.table_id, h.seq, h.kind, h.changed_at, h.before,
              CASE WHEN h.kind IN (''created'', ''discarded'') THEN app.base_values_at_creation(h.entry_id, h.operation_id)
                   ELSE h.after END AS after
         FROM (SELECT * FROM app.base_history_change h
                WHERE %s AND h.table_id = ANY ($1) AND ($3 IS NULL OR h.operation_id = $3) AND ($5 IS NULL OR h.seq < $5)
                ORDER BY h.seq DESC LIMIT $6) h) x',
    CASE WHEN line IS NULL THEN 'h.entry_id = $4' WHEN entry IS NULL THEN 'h.line_id = $2'
         ELSE 'h.line_id = $2 AND h.entry_id = $4' END)
    INTO found USING tables, line, op, entry, before_seq, most;

  listed := 'files'::text || ARRAY(
    SELECT f.id::text FROM app.base_field_with_trash f WHERE f.table_id = ANY (tables) AND f.type IN ('link', 'file'));
  WITH given AS MATERIALIZED (
    SELECT (r.one ->> 'seq')::bigint AS seq, l.side, v.key, i.id::uuid AS id, i.n
      FROM jsonb_array_elements(found) r (one)
     CROSS JOIN LATERAL (VALUES ('removed', r.one -> 'before'), ('added', r.one -> 'after')) l (side, vals)
     CROSS JOIN LATERAL jsonb_each(l.vals) v
     CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN v.key = ANY (listed) THEN v.value ELSE '[]' END) WITH ORDINALITY i (id, n)
  ), leads AS MATERIALIZED (
    SELECT g.key, t.kind, t.base_id, array_agg(DISTINCT g.id) AS ids
      FROM given g
     CROSS JOIN LATERAL (
       SELECT 'file' AS kind, NULL::uuid AS base_id
        WHERE g.key = 'files' OR EXISTS (SELECT 1 FROM app.base_field_with_trash f WHERE f.id::text = g.key AND f.type = 'file')
       UNION ALL
       SELECT k.target_kind, k.target_base_id FROM app.base_link_with_trash k WHERE k.field_id::text = g.key
       UNION ALL
       SELECT 'entry', k.base_id FROM app.base_link_with_trash k WHERE k.target_field_id::text = g.key) t
     GROUP BY g.key, t.kind, t.base_id
  ), target AS MATERIALIZED (
    SELECT l.key, x.* FROM leads l CROSS JOIN LATERAL app.base_history_targets(ws, l.kind, l.base_id, l.ids) x
  ), side AS (
    SELECT o.seq, o.key, o.side, jsonb_build_object(
             'items', COALESCE(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'deleted', o.is_deleted) ORDER BY o.n)
                                 FILTER (WHERE o.place <= named), '[]'),
             'more', GREATEST(count(*) FILTER (WHERE o.state = 'shown') - named, 0),
             'hidden', count(*) FILTER (WHERE o.state = 'hidden'),
             'unavailable', count(*) FILTER (WHERE o.state = 'away')) AS list
      FROM (SELECT g.seq, g.key, g.side, g.n, t.id, t.state, t.name, t.is_deleted,
                   CASE t.state WHEN 'shown' THEN row_number() OVER (PARTITION BY g.seq, g.key, g.side, t.state ORDER BY g.n) END AS place
              FROM given g JOIN target t ON t.key = g.key AND t.id = g.id) o
     GROUP BY o.seq, o.key, o.side
  ), field AS (
    SELECT s.seq, s.key, jsonb_object_agg(s.side, s.list) AS sides FROM side s GROUP BY s.seq, s.key
  )
  SELECT COALESCE(jsonb_object_agg(x.seq, x.fields), '{}') INTO items
    FROM (SELECT f.seq, jsonb_object_agg(f.key, f.sides) AS fields FROM field f GROUP BY f.seq) x;

  RETURN QUERY
  SELECT (r.one ->> 'line_id')::uuid, (r.one ->> 'operation_id')::uuid, e.id, e.table_id,
         app.base_entry_name(f.id, f.type, e.doc, f.conversion_id, e.converted), e.deleted_at IS NOT NULL, r.one ->> 'kind',
         (r.one ->> 'seq')::bigint, (r.one ->> 'changed_at')::timestamptz,
         app.cut_base_values((r.one -> 'before') - listed, longest), app.cut_base_values((r.one -> 'after') - listed, longest),
         COALESCE(items -> (r.one ->> 'seq'), '{}')
    FROM jsonb_array_elements(found) WITH ORDINALITY r (one, n)
   CROSS JOIN LATERAL (SELECT * FROM app.base_entry_with_trash x WHERE x.id = (r.one ->> 'entry_id')::uuid OFFSET 0) e
   CROSS JOIN LATERAL (
     SELECT x.id, x.type, x.conversion_id FROM app.base_field x WHERE x.table_id = e.table_id ORDER BY x.position, x.id LIMIT 1) f
   ORDER BY r.n;
END;
$$;

-- What the history of a base needs to tell of fields, those in the trash too, whose changes stay in it. For who may see
-- the history.
--   options      { id, name } with their present names
--   conversions  { id, type, options } of what the field was before each, the oldest first
CREATE FUNCTION app.base_history_fields(b uuid, fields text[])
  RETURNS TABLE (id uuid, table_id uuid, name text, type text, is_trashed boolean, options jsonb, conversions jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.table_id, f.name, f.type, f.deleted_at IS NOT NULL OR f.deleted_with IS NOT NULL,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name)), '[]')
            FROM app.base_field_option o WHERE o.field_id = f.id),
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'type', c.from_type, 'options', COALESCE(c.options, '[]'))
                                    ORDER BY c.seq), '[]')
            FROM app.base_history_conversion c WHERE c.field_id = f.id)
    FROM app.base_field_with_trash f JOIN app.base_table t ON t.id = f.table_id
   WHERE f.base_id = b AND f.id::text = ANY (fields) AND app.has_place_permission(b, 'project.history')
   ORDER BY t.position, t.id, f.position, f.id
$$;

-- ------------------------------------------------------------------------------------- the end

-- Takes a field that is ending, and that of its other side, out of up to so many changes. Returns whether there may be
-- more. Before app.end_base_purge, because afterwards nobody knows the other side.
CREATE FUNCTION app.purge_base_field_history(f uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  going CONSTANT text[] := ARRAY(
    SELECT s.id::text FROM app.base_field_with_trash s
     WHERE s.id = f AND s.purge_started_at IS NOT NULL OR s.id = app.other_base_side(f));
  part  app.base_history_part;
  taken integer;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT p.* INTO part FROM app.base_history_part p
   WHERE p.table_id IN (SELECT s.table_id FROM app.base_field_with_trash s WHERE s.id::text = ANY (going)) AND p.fields && going
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  WITH batch AS MATERIALIZED (
    SELECT h.entry_id, h.operation_id FROM app.base_history_change h
     WHERE h.line_id = part.line_id AND h.table_id = part.table_id AND (h.before ?| going OR h.after ?| going)
     LIMIT most FOR UPDATE
  ), emptied AS (
    DELETE FROM app.base_history_change h USING batch b
     WHERE h.entry_id = b.entry_id AND h.operation_id = b.operation_id
       AND h.kind = 'changed' AND h.before - going = '{}' AND h.after - going = '{}'
  ), cleared AS (
    UPDATE app.base_history_change h SET before = h.before - going, after = h.after - going FROM batch b
     WHERE h.entry_id = b.entry_id AND h.operation_id = b.operation_id
       AND NOT (h.kind = 'changed' AND h.before - going = '{}' AND h.after - going = '{}')
  )
  SELECT count(*) INTO taken FROM batch;
  IF taken < most THEN
    UPDATE app.base_history_part p
       SET fields = ARRAY(SELECT x.key FROM unnest(p.fields) x (key) WHERE x.key <> ALL (going))
     WHERE p.line_id = part.line_id AND p.table_id = part.table_id AND p.fields && going;
  END IF;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION
  app.base_values_at_creation(uuid, uuid), app.base_history_targets(uuid, text, uuid, uuid[])
  FROM PUBLIC;

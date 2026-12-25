-- Links between bases of which one lies in a personal area. Whoever does not see that one learns of a link into
-- it that something is hidden, at each entry and in each summary, but not how much, and nothing of its trash.
-- Of a link that leads out of it without another side they learn nothing at all.

-- Internal helpers.

-- The bases in personal areas of a workspace that app.is_concealed is true for, as a set.
CREATE FUNCTION app.concealed_bases(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE AS $$
  SELECT pl.id FROM app.place pl
   WHERE pl.workspace_id = ws AND pl.kind = 'base' AND pl.area_id IS NOT NULL
     AND pl.id <> ALL (ARRAY(
       SELECT a.place_id FROM app.account_places_with_trash(app.acting_account(), 'project.view') a
        WHERE (SELECT app.acting_token()) IS NULL
           OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id))))
$$;
-- Whether a base in a personal area is asked about from another one.
CREATE FUNCTION app.is_private_elsewhere(base uuid, seen_from uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT COALESCE(base <> seen_from AND app.is_private_place(base), false) $$;
CREATE FUNCTION app.is_concealed_end(e app.base_link_end) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT NOT e.visible AND e.other_kind = 'entry' AND app.is_concealed(e.other_base_id) $$;
-- How many links an entry has at this end, also with what is in the trash.
CREATE FUNCTION app.count_links_with_trash(entry uuid, link uuid, outgoing boolean) RETURNS integer
  LANGUAGE sql STABLE AS $$
  SELECT ((SELECT count(*) FROM app.base_entry_link_with_trash l
            WHERE outgoing AND l.entry_id = entry AND l.field_id = link AND NOT l.entry_gone)
        + (SELECT count(*) FROM app.base_entry_link_with_trash l
            WHERE NOT outgoing AND l.target_entry_id = entry AND l.field_id = link AND NOT l.target_gone))::integer
$$;
REVOKE EXECUTE ON FUNCTION app.concealed_bases(uuid), app.is_private_elsewhere(uuid, uuid),
  app.is_concealed_end(app.base_link_end), app.count_links_with_trash(uuid, uuid, boolean) FROM PUBLIC;

-- What follows from the trash.

-- As before, but what is deleted in a base of a personal area takes nothing in other bases along that everybody
-- there would notice: a field there does not lack it, and only the formulas that read it are away. Those come
-- back without a new version of their field, so theirs is null.
CREATE OR REPLACE FUNCTION app.settle_base_trash(ws uuid) RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone uuid[] := ARRAY(
    SELECT f.id FROM app.base_field_with_trash f JOIN app.base_table_with_trash t ON t.id = f.table_id
     WHERE f.workspace_id = ws
       AND (f.deleted_at IS NOT NULL OR f.deleted_with IS NOT NULL OR t.deleted_at IS NOT NULL));
  lacking uuid[];
  -- With the formulas that read what is gone in a personal area.
  unread uuid[];
  back uuid[];
BEGIN
  UPDATE app.base_link_with_trash l SET away = n.away
    FROM (SELECT k.field_id, k.field_id = ANY (gone) OR t.deleted_at IS NOT NULL AS away
            FROM app.base_link_with_trash k LEFT JOIN app.base_table_with_trash t ON t.id = k.target_table_id
           WHERE k.workspace_id = ws) n
   WHERE l.field_id = n.field_id AND l.away <> n.away;
  WITH RECURSIVE private (id) AS (
    SELECT pl.id FROM app.place pl WHERE pl.workspace_id = ws AND pl.kind = 'base' AND pl.area_id IS NOT NULL
  ), missing (id, base_id, known) AS (
      SELECT f.id, f.base_id, true FROM app.base_field_with_trash f WHERE f.id = ANY (gone)
      UNION
      SELECT f.id, f.base_id, true FROM app.base_field_with_trash f
       WHERE f.workspace_id = ws AND CASE f.type
         WHEN 'link' THEN NOT EXISTS (
                        SELECT 1 FROM app.base_link_with_trash l
                         WHERE l.field_id = f.id AND (NOT l.away
                            OR l.target_base_id <> f.base_id AND l.target_base_id IN (SELECT p.id FROM private p)))
                      AND NOT EXISTS (
                        SELECT 1 FROM app.base_link_with_trash l
                         WHERE l.target_field_id = f.id AND (NOT l.away
                            OR l.base_id <> f.base_id AND l.base_id IN (SELECT p.id FROM private p)))
         WHEN 'lookup' THEN NOT EXISTS (SELECT 1 FROM app.base_lookup_with_trash k WHERE k.field_id = f.id AND NOT k.broken)
                         OR NOT EXISTS (SELECT 1 FROM app.base_field_with_trash n WHERE n.id = f.link_field_id)
         WHEN 'formula' THEN EXISTS (SELECT 1 FROM app.base_formula_with_trash m WHERE m.field_id = f.id AND m.broken)
                          OR EXISTS (SELECT 1 FROM app.base_formula_use u
                                      WHERE u.field_id = f.id AND NOT EXISTS (
                                        SELECT 1 FROM app.base_field_with_trash n WHERE n.id = u.used_field_id))
         ELSE false END
      UNION
      SELECT n.id, n.base_id, d.known AND (n.base_id = d.base_id OR d.base_id NOT IN (SELECT p.id FROM private p))
        FROM missing d CROSS JOIN LATERAL (
        SELECT m.field_id AS id, m.base_id
          FROM app.base_formula_use u JOIN app.base_formula_with_trash m ON m.field_id = u.field_id
         WHERE u.used_field_id = d.id
        UNION ALL
        SELECT k.field_id, k.base_id FROM app.base_lookup_with_trash k WHERE k.target_field_id = d.id
        UNION ALL
        SELECT f.id, f.base_id FROM app.base_field_with_trash f WHERE f.link_field_id = d.id) n)
  SELECT COALESCE(array_agg(d.id) FILTER (WHERE d.known), '{}'), COALESCE(array_agg(d.id), '{}')
    INTO lacking, unread FROM missing d;
  UPDATE app.base_lookup_with_trash k SET away = NOT k.away
   WHERE k.workspace_id = ws AND k.away <> (k.field_id = ANY (lacking));
  WITH turned AS (
    UPDATE app.base_formula_with_trash m SET away = NOT m.away
     WHERE m.workspace_id = ws AND m.away <> (m.field_id = ANY (unread))
    RETURNING m.field_id, m.away)
  SELECT COALESCE(array_agg(t.field_id), '{}') INTO back FROM turned t WHERE NOT t.away;
  RETURN QUERY
  WITH settled AS (
    UPDATE app.base_field_with_trash f SET away = n.away, lacks = n.lacks
      FROM (SELECT x.id, x.id = ANY (gone) AS away, x.id = ANY (lacking) AND x.id <> ALL (gone) AS lacks
              FROM app.base_field_with_trash x WHERE x.workspace_id = ws) n
     WHERE f.id = n.id AND (f.away <> n.away OR f.lacks <> n.lacks)
    RETURNING f.id, f.base_id, f.version, f.away)
  SELECT s.id, s.base_id, s.version FROM settled s WHERE NOT s.away
  UNION ALL
  SELECT f.id, f.base_id, NULL FROM app.base_field_with_trash f
   WHERE f.id = ANY (back) AND NOT f.away AND f.id NOT IN (SELECT s.id FROM settled s);
END;
$$;

CREATE OR REPLACE FUNCTION app.settle_after_base() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Not when the whole workspace goes.
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('base_formula ' || OLD.workspace_id, 0));
    PERFORM app.append_changes(OLD.workspace_id, s.place_id, 'base_field', 'upsert',
                               array_agg(s.settled_id), array_agg(s.now_version))
       FROM app.settle_base_trash(OLD.workspace_id) s WHERE s.now_version IS NOT NULL GROUP BY s.place_id;
  END IF;
  RETURN NULL;
END;
$$;

-- As before. What a change in a personal area makes of fields of other bases gives these no new version, and none
-- is returned, so nobody is told.
CREATE OR REPLACE FUNCTION app.restore_base_field(f uuid) RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.base_field_with_trash;
  one app.base_field_with_trash;
  settled uuid[];
BEGIN
  SELECT s.* INTO target FROM app.base_field_with_trash s
   WHERE s.id = f AND s.purge_started_at IS NULL AND app.trash_until(s.workspace_id, s.deleted_at) > now();
  IF NOT FOUND OR app.may_manage_base_field(f) IS NOT TRUE THEN
    RAISE EXCEPTION 'may not restore the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.hold_base_links(target.table_id);
  FOR one IN SELECT s.* FROM app.base_field_with_trash s WHERE f IN (s.id, s.deleted_with) LOOP
    UPDATE app.base_field_with_trash s SET position = (
             SELECT COALESCE((n.position + b.position) * 0.5, b.position + 1)
               FROM (SELECT GREATEST(one.position, min(x.position)) AS position FROM app.base_field_with_trash x
                      WHERE x.table_id = one.table_id AND num_nonnulls(x.deleted_at, x.deleted_with) = 0) b
               LEFT JOIN LATERAL (
                 SELECT min(x.position) AS position FROM app.base_field_with_trash x
                  WHERE x.table_id = one.table_id AND num_nonnulls(x.deleted_at, x.deleted_with) = 0
                    AND x.position > b.position) n ON true)
     WHERE s.id = one.id AND EXISTS (
             SELECT 1 FROM app.base_field_with_trash x
              WHERE x.table_id = one.table_id AND num_nonnulls(x.deleted_at, x.deleted_with) = 0
             HAVING min(x.position) >= one.position OR bool_or(x.position = one.position));
  END LOOP;
  UPDATE app.base_field_with_trash s SET deleted_at = NULL, lost_links = 0 WHERE s.id = f;
  UPDATE app.base_field_with_trash s SET deleted_with = NULL WHERE s.deleted_with = f;
  UPDATE app.base_formula_with_trash m SET broken = false WHERE m.field_id = f AND m.broken;
  UPDATE app.base_lookup_with_trash k SET broken = false WHERE k.field_id = f AND k.broken;
  PERFORM app.search_index('base_field', ARRAY[f]);
  settled := ARRAY(SELECT x.settled_id FROM app.settle_base_trash(target.workspace_id) x);
  PERFORM app.outdate_settled(settled);
  RETURN QUERY
  SELECT x.id, x.base_id,
         -- The other side came back itself.
         CASE WHEN NOT app.is_private_elsewhere(target.base_id, x.base_id) OR x.id = app.other_base_side(f) THEN x.version END
    FROM app.base_field x WHERE x.id = ANY (settled);
END;
$$;

CREATE OR REPLACE FUNCTION app.restore_base_table(t uuid) RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.base_table_with_trash;
  settled uuid[];
BEGIN
  SELECT s.* INTO target FROM app.base_table_with_trash s
   WHERE s.id = t AND s.purge_started_at IS NULL AND app.trash_until(s.workspace_id, s.deleted_at) > now()
     AND app.has_place_permission(s.base_id, 'project.manage');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'may not restore the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.hold_base_links(t);
  UPDATE app.base_table_with_trash s
     SET deleted_at = NULL, lost_links = 0,
         position = CASE WHEN EXISTS (SELECT 1 FROM app.base_table x WHERE x.base_id = s.base_id AND x.position = s.position)
           THEN COALESCE((SELECT (min(x.position) + s.position) * 0.5 FROM app.base_table x
                           WHERE x.base_id = s.base_id AND x.position > s.position), s.position + 1)
           ELSE s.position END
   WHERE s.id = t;
  UPDATE app.base_formula_with_trash m SET broken = false WHERE m.table_id = t AND m.broken;
  UPDATE app.base_lookup_with_trash k SET broken = false WHERE k.table_id = t AND k.broken;
  PERFORM app.index_base_table_trash(t);
  settled := ARRAY(SELECT x.settled_id FROM app.settle_base_trash(target.workspace_id) x);
  PERFORM app.outdate_settled(settled);
  RETURN QUERY SELECT x.id, x.base_id, CASE WHEN NOT app.is_private_elsewhere(target.base_id, x.base_id) THEN x.version END
    FROM app.base_field x WHERE x.id = ANY (settled);
END;
$$;

CREATE OR REPLACE FUNCTION app.set_base_formulas(t uuid, formulas jsonb)
  RETURNS TABLE (written_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place CONSTANT uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  settled uuid[];
  ids uuid[] := ARRAY(SELECT (x.d ->> 'id')::uuid FROM jsonb_array_elements(formulas) x (d));
  own uuid[] := ARRAY(SELECT f.id FROM app.base_field f WHERE f.id = ANY (ids) AND f.table_id = t AND f.type = 'formula');
  others uuid[] := ARRAY(SELECT i.id FROM unnest(ids) i (id) WHERE i.id <> ALL (own));
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not manage the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF cardinality(others) > 0 AND EXISTS (
       SELECT 1 FROM unnest(others) o (id)
        WHERE NOT EXISTS (SELECT 1 FROM app.base_formula m WHERE m.field_id = o.id)
           OR o.id NOT IN (SELECT app.base_formula_dependents(ARRAY(SELECT f.id FROM app.base_field f WHERE f.table_id = t)))) THEN
    RAISE EXCEPTION 'not a formula that depends on the table' USING ERRCODE = 'check_violation';
  END IF;

  -- Values of another type count from the next revision on, which app.outdate_base_formulas begins.
  INSERT INTO app.base_formula_with_trash AS m (field_id, workspace_id, base_id, table_id, source, result, stored, bases, since)
  SELECT f.id, f.workspace_id, f.base_id, f.table_id, x.d ->> 'source', NULLIF(x.d -> 'result', 'null'),
         (x.d ->> 'stored')::boolean, ARRAY(SELECT b.id::uuid FROM jsonb_array_elements_text(x.d -> 'bases') b (id)),
         bt.formula_revision + 1
    FROM jsonb_array_elements(formulas) x (d)
    JOIN app.base_field f ON f.id = (x.d ->> 'id')::uuid
    JOIN app.base_table bt ON bt.id = f.table_id
   WHERE f.id = ANY (own)
  ON CONFLICT (field_id) DO UPDATE
    SET broken = false, source = excluded.source, result = excluded.result, stored = excluded.stored, bases = excluded.bases,
        since = CASE WHEN m.stored AND app.base_formula_kind(m.result) = app.base_formula_kind(excluded.result)
                     THEN m.since ELSE excluded.since END;
  DELETE FROM app.base_formula_use u WHERE u.field_id = ANY (own);
  INSERT INTO app.base_formula_use (field_id, used_field_id)
  SELECT DISTINCT f.id, n.id
    FROM jsonb_array_elements(formulas) x (d)
    JOIN app.base_field f ON f.id = (x.d ->> 'id')::uuid
   CROSS JOIN LATERAL jsonb_array_elements_text(x.d -> 'uses') u (id)
    JOIN app.base_field n ON n.id = u.id::uuid AND n.workspace_id = f.workspace_id
   WHERE f.id = ANY (own);

  UPDATE app.base_formula m SET result = NULLIF(x.d -> 'result', 'null')
    FROM jsonb_array_elements(formulas) x (d)
   WHERE m.field_id = (x.d ->> 'id')::uuid AND m.field_id = ANY (others);

  -- This only wakes the trigger, which sets the version.
  UPDATE app.base_field f SET version = f.version + 1
    FROM jsonb_array_elements(formulas) x (d)
   WHERE f.id = (x.d ->> 'id')::uuid AND (f.id = ANY (others) AND NOT app.is_private_elsewhere(place, f.base_id)
       OR f.id = ANY (own) AND f.version = (x.d ->> 'version')::integer);
  settled := ARRAY(SELECT s.settled_id
                     FROM app.settle_base_trash((SELECT bt.workspace_id FROM app.base_table bt WHERE bt.id = t)) s);
  RETURN QUERY SELECT x.id, x.base_id, CASE WHEN NOT app.is_private_elsewhere(place, x.base_id) THEN x.version END
    FROM app.base_field x WHERE x.id = ANY (ids || settled);
END;
$$;

CREATE OR REPLACE FUNCTION app.resettle_base_formulas(t uuid, formulas jsonb, unfit uuid[])
  RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
  place uuid;
  settled uuid[];
  outdated uuid[];
BEGIN
  SELECT bt.workspace_id, bt.base_id INTO ws, place
    FROM app.base_table bt WHERE bt.id = t AND app.has_place_permission(bt.base_id, 'project.manage');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the account may not manage the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  outdated := ARRAY(
    SELECT DISTINCT m.table_id FROM jsonb_array_elements(formulas) x (d)
      JOIN app.base_formula m ON m.field_id = (x.d ->> 'id')::uuid AND m.workspace_id = ws
     WHERE m.stored OR (x.d ->> 'stored')::boolean);
  -- As in app.set_base_formulas.
  UPDATE app.base_formula m
     SET result = NULLIF(x.d -> 'result', 'null'), stored = (x.d ->> 'stored')::boolean,
         bases = ARRAY(SELECT b.id::uuid FROM jsonb_array_elements_text(x.d -> 'bases') b (id)),
         since = CASE WHEN m.stored AND app.base_formula_kind(m.result) = app.base_formula_kind(NULLIF(x.d -> 'result', 'null'))
                      THEN m.since ELSE bt.formula_revision + 1 END
    FROM jsonb_array_elements(formulas) x (d), app.base_table bt
   WHERE m.field_id = (x.d ->> 'id')::uuid AND m.workspace_id = ws AND bt.id = m.table_id;
  settled := ARRAY(
    SELECT f.id FROM app.base_field f JOIN jsonb_array_elements(formulas) x (d) ON f.id = (x.d ->> 'id')::uuid
     WHERE f.workspace_id = ws);
  UPDATE app.base_field f SET version = f.version + 1
   WHERE f.id = ANY (settled) AND NOT app.is_private_elsewhere(place, f.base_id);
  PERFORM app.outdate_base_tables(outdated);
  UPDATE app.base_formula_with_trash m SET broken = true WHERE m.field_id = ANY (unfit) AND m.workspace_id = ws;
  UPDATE app.base_lookup_with_trash k SET broken = true WHERE k.field_id = ANY (unfit) AND k.workspace_id = ws;
  settled := settled || ARRAY(SELECT x.settled_id FROM app.settle_base_trash(ws) x);
  RETURN QUERY SELECT x.id, x.base_id, CASE WHEN NOT app.is_private_elsewhere(place, x.base_id) THEN x.version END
    FROM app.base_field x WHERE x.id = ANY (settled);
END;
$$;

-- As before, but a link that is set in a personal area gives the entry of another base at its other end neither a
-- new version nor a change: their number would tell of each such link, and who made it.
ALTER FUNCTION app.write_base_links(uuid, jsonb) RENAME TO set_links_of_entries;
CREATE FUNCTION app.write_base_links(
  t uuid, entries jsonb, OUT touched uuid[], OUT touched_fields uuid[], OUT refused jsonb
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place CONSTANT uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
BEGIN
  SELECT w.touched, w.touched_fields, w.refused INTO touched, touched_fields, refused
    FROM app.set_links_of_entries(t, entries) w;
  IF app.is_private_place(place) THEN
    SELECT COALESCE(array_agg(x.id ORDER BY x.n), '{}'), COALESCE(array_agg(x.field ORDER BY x.n), '{}')
      INTO touched, touched_fields
      FROM unnest(touched, touched_fields) WITH ORDINALITY x (id, field, n)
      JOIN app.base_field f ON f.id = x.field WHERE f.base_id = place;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.write_base_links(uuid, jsonb) FROM PUBLIC;

-- As before, but whoever follows the entries of another base is told of no link into a personal area: a rule there
-- would count them.
CREATE OR REPLACE FUNCTION app.tell_base_entry_lists() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  quiet    CONSTANT text := app.quiet_change();
  -- By table, entry and field what came or went there.
  listed   jsonb;
  followed uuid[];
  changes  app.base_change[];
BEGIN
  IF NOT app.is_base_change_told(quiet) THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'base_entry_file' THEN
    listed := (SELECT jsonb_agg(jsonb_build_array(e.table_id, c.entry_id, c.field_id, c.file_id))
                 FROM changed c JOIN app.base_entry e ON e.id = c.entry_id WHERE c.field_id IS NOT NULL);
  ELSE
    listed := (
      SELECT jsonb_agg(jsonb_build_array(e.table_id, e.entry_id, e.field_id, e.target_id))
        FROM changed c
        JOIN app.base_link_with_trash k ON k.field_id = c.field_id
       CROSS JOIN LATERAL (VALUES (k.table_id, c.entry_id, c.field_id, c.target_id, c.base_id, c.target_base_id),
                                  (k.target_table_id, c.target_entry_id, k.target_field_id, c.entry_id, c.target_base_id, c.base_id))
             e (table_id, entry_id, field_id, target_id, base_id, other_base_id)
       WHERE NOT c.entry_gone AND NOT c.target_gone AND e.field_id IS NOT NULL
         AND NOT app.is_private_elsewhere(e.other_base_id, e.base_id));
  END IF;
  followed := ARRAY(SELECT d.table_id FROM (SELECT DISTINCT (x.one ->> 0)::uuid AS table_id
                                              FROM jsonb_array_elements(listed) x (one)) d
                     WHERE app.is_base_followed(d.table_id, quiet));
  IF cardinality(followed) = 0 THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(ROW(gen_random_uuid(), 'changed', e.workspace_id, e.base_id, e.table_id, e.id,
                       CASE TG_OP WHEN 'DELETE' THEN l.ids ELSE '{}' END, CASE TG_OP WHEN 'DELETE' THEN '{}' ELSE l.ids END,
                       e.created_at = now(), quiet, clock_timestamp(), app.acting_account(), app.acting_token(),
                       NULLIF(current_setting('buketz.automation', true), '')::uuid, o.id)::app.base_change)
    INTO changes
    FROM (SELECT f.entry_id, jsonb_object_agg(f.field_id, f.ids) AS ids
            FROM (SELECT (x.one ->> 1)::uuid AS entry_id, x.one ->> 2 AS field_id, jsonb_agg(x.one -> 3) AS ids
                    FROM jsonb_array_elements(listed) x (one)
                   WHERE (x.one ->> 0)::uuid = ANY (followed) GROUP BY 1, 2) f
           GROUP BY f.entry_id) l
    JOIN app.base_entry e ON e.id = l.entry_id
   CROSS JOIN (SELECT app.current_operation() AS id) o;
  IF changes IS NOT NULL THEN
    PERFORM app.follow_base_changes(changes);
  END IF;
  RETURN NULL;
END;
$$;

-- As before, but not those of other bases when the entries are in a personal area.
CREATE OR REPLACE FUNCTION app.touch_linked_entries(entries uuid[])
  RETURNS TABLE (entry_id uuid, place_id uuid, current_version integer)
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.base_entry b
     SET version = b.version + 1,
         changed = b.changed || (SELECT jsonb_object_agg(k, b.version + 1) FROM unnest(n.keys) k)
    FROM (SELECT l.other_id, array_agg(DISTINCT l.other_field_id::text) AS keys
            FROM app.base_links_at(entries) l
            JOIN app.base_field f ON f.id = l.other_field_id
            JOIN app.base_entry_with_trash s ON s.id = l.entry_id
           -- Both sides show it.
           WHERE l.field_id IS NOT NULL AND l.other_id <> ALL (entries)
             AND NOT app.is_private_elsewhere(s.base_id, f.base_id) GROUP BY l.other_id) n
   WHERE b.id = n.other_id
  RETURNING b.id, b.base_id, b.version
$$;

-- As before, without the links into a personal area that ended: their number would tell of what was deleted there.
CREATE OR REPLACE FUNCTION app.count_lost_base_link() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.base_entry_with_trash e SET lost_links = e.lost_links + 1
   WHERE e.deleted_at IS NOT NULL
     AND (OLD.entry_gone AND e.id = OLD.entry_id
       -- The target shows a link only in a field of its own.
       OR OLD.target_gone AND e.id = OLD.target_entry_id AND EXISTS (
         SELECT 1 FROM app.base_link_with_trash l WHERE l.field_id = OLD.field_id AND l.target_field_id IS NOT NULL))
     AND NOT app.is_private_elsewhere(CASE e.id WHEN OLD.entry_id THEN OLD.target_base_id ELSE OLD.base_id END, e.base_id);
  UPDATE app.base_table_with_trash t SET lost_links = t.lost_links + 1
    FROM app.base_link_with_trash l
   WHERE l.field_id = OLD.field_id AND l.away AND t.deleted_at IS NOT NULL
     AND (OLD.target_gone AND t.id = l.table_id
       OR OLD.entry_gone AND t.id = l.target_table_id AND l.target_field_id IS NOT NULL)
     AND NOT app.is_private_elsewhere(CASE t.id WHEN l.table_id THEN l.target_base_id ELSE l.base_id END, t.base_id);
  UPDATE app.base_field_with_trash f SET lost_links = f.lost_links + 1
    FROM app.base_link_with_trash l
   WHERE l.field_id = OLD.field_id AND l.away AND f.deleted_at IS NOT NULL AND f.id IN (l.field_id, l.target_field_id)
     AND NOT app.is_private_elsewhere(CASE f.id WHEN l.field_id THEN l.target_base_id ELSE l.base_id END, f.base_id);
  RETURN NULL;
END;
$$;

-- As before. Of links to entries in a personal area that the account does not see it tells neither that these are
-- in the trash nor how many were taken.
CREATE OR REPLACE FUNCTION app.restore_base_entries(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, current_version integer, lost integer, waiting integer, taken jsonb)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  back uuid[];
  losses jsonb;
  link record;
  refused jsonb[] := '{}';
  -- What the entries are linked with in such a place.
  hiding uuid[];
BEGIN
  IF app.hold_base_table(t) IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write entries of the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.hold_base_links(t);
  PERFORM 1 FROM app.base_entry_with_trash b
    WHERE b.id = ANY (ids || ARRAY(SELECT l.other_id FROM app.base_links_at(ids) l)) ORDER BY b.id FOR NO KEY UPDATE;
  ids := ARRAY(SELECT i.id FROM unnest(ids) WITH ORDINALITY i (id, n)
                 JOIN app.base_entry_with_trash b ON b.id = i.id
                WHERE b.table_id = t AND b.deleted_at IS NOT NULL AND app.trash_until(b.workspace_id, b.deleted_at) > now()
                ORDER BY i.n);
  back := ARRAY(SELECT i.id FROM unnest(ids) WITH ORDINALITY i (id, n)
                  JOIN app.base_entry_with_trash b ON b.id = i.id
                 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(entries) e(entry)
                                WHERE (e.entry ->> 'id')::uuid = b.id AND (e.entry ->> 'version')::integer = b.version)
                 ORDER BY i.n);
  hiding := ARRAY(SELECT o.id FROM app.base_links_at(back) l JOIN app.base_entry_with_trash o ON o.id = l.other_id
                   WHERE app.is_private_elsewhere(o.base_id, (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t))
                     AND app.is_concealed(o.base_id));
  losses := (SELECT COALESCE(jsonb_object_agg(b.id, b.lost_links), '{}') FROM app.base_entry_with_trash b WHERE b.id = ANY (back));
  UPDATE app.base_entry_with_trash b SET deleted_at = NULL, lost_links = 0, version = b.version + 1 WHERE b.id = ANY (back);
  -- One after the other where an end takes one link: somebody may have set another one meanwhile, or
  -- limited the field to one.
  FOR link IN
    SELECT l.field_id, l.entry_id, l.target_id, l.target_entry_id, k.target_field_id,
           f.multiple AS from_many, COALESCE(o.multiple, true) AS to_many
      FROM app.base_entry_link_with_trash l
      JOIN app.base_link_with_trash k ON k.field_id = l.field_id
      JOIN app.base_field_with_trash f ON f.id = k.field_id
      LEFT JOIN app.base_field_with_trash o ON o.id = k.target_field_id
     WHERE (l.entry_id = ANY (back) OR l.target_entry_id = ANY (back))
       AND (NOT l.entry_gone OR l.entry_id = ANY (back))
       AND (NOT l.target_gone OR l.target_entry_id = ANY (back))
       AND NOT (f.multiple AND COALESCE(o.multiple, true))
     ORDER BY l.field_id, l.position, l.target_id
  LOOP
    IF NOT link.from_many AND EXISTS (
         SELECT 1 FROM app.base_entry_link x WHERE x.entry_id = link.entry_id AND x.field_id = link.field_id)
       OR NOT link.to_many AND EXISTS (
         SELECT 1 FROM app.base_entry_link x
          WHERE x.target_entry_id = link.target_entry_id AND x.field_id = link.field_id) THEN
      DELETE FROM app.base_entry_link_with_trash l
       WHERE l.entry_id = link.entry_id AND l.field_id = link.field_id AND l.target_id = link.target_id;
      refused := refused
        || jsonb_build_object('entry', link.entry_id, 'field', link.field_id, 'other', link.target_id)
        || jsonb_build_object('entry', link.target_entry_id, 'field', COALESCE(link.target_field_id, link.field_id),
                              'other', link.entry_id);
    ELSE
      UPDATE app.base_entry_link_with_trash l SET entry_gone = false, target_gone = false
       WHERE l.entry_id = link.entry_id AND l.field_id = link.field_id AND l.target_id = link.target_id;
    END IF;
  END LOOP;
  UPDATE app.base_entry_link_with_trash l SET entry_gone = false WHERE l.entry_id = ANY (back) AND l.entry_gone;
  UPDATE app.base_entry_link_with_trash l SET target_gone = false WHERE l.target_entry_id = ANY (back) AND l.target_gone;
  IF cardinality(back) > 0 THEN
    PERFORM app.search_index('base_entry', back);
  END IF;

  RETURN QUERY
  SELECT o.entry_id, o.place_id, NULL::text, o.current_version, 0, 0, '[]'::jsonb FROM app.touch_linked_entries(back) o;
  RETURN QUERY
  SELECT i.id, bt.base_id, CASE WHEN i.id = ANY (back) THEN 'restored' WHEN i.id = ANY (ids) THEN 'conflict' ELSE 'gone' END,
         COALESCE(b.version, 0), COALESCE((losses ->> i.id::text)::integer, 0),
         CASE WHEN i.id = ANY (back) THEN (SELECT count(*)::integer FROM app.base_links_at(ARRAY[i.id]) l
                                            WHERE l.field_id IS NOT NULL AND l.other_gone
                                              AND l.other_id <> ALL (hiding)) ELSE 0 END,
         (SELECT COALESCE(jsonb_agg(r.one), '[]')
            FROM (SELECT x.one - 'entry' AS one FROM unnest(refused) x (one)
                   WHERE x.one ->> 'entry' = i.id::text AND (x.one ->> 'other')::uuid <> ALL (hiding)
                  UNION ALL
                  -- Not how many, and none that only the hidden side shows.
                  SELECT DISTINCT jsonb_build_object('field', f.id, 'other', NULL)
                    FROM unnest(refused) x (one) JOIN app.base_field f ON f.id = (x.one ->> 'field')::uuid AND f.table_id = t
                   WHERE x.one ->> 'entry' = i.id::text AND (x.one ->> 'other')::uuid = ANY (hiding)) r)
    FROM (SELECT (e.entry ->> 'id')::uuid AS id FROM jsonb_array_elements(entries) e(entry)) i
    JOIN app.base_table bt ON bt.id = t
    LEFT JOIN app.base_entry_with_trash b ON b.id = i.id AND b.table_id = t;
END;
$$;

-- Reading.

-- As before, but a link into a personal area that the account does not see stays one while what it leads to is in
-- the trash.
CREATE OR REPLACE FUNCTION app.base_link_ends(t uuid) RETURNS SETOF app.base_link_end
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.multiple,
         CASE WHEN NOT (f.lacks OR e.away OR app.is_place_trashed(e.other_base_id)) OR app.is_concealed(e.other_base_id)
              THEN e.link_id END,
         COALESCE(e.outgoing, true), COALESCE(e.other_kind, 'entry'), e.other_base_id, e.other_table_id, o.id, o.multiple,
         COALESCE(e.other_kind <> 'entry' OR NOT (f.lacks OR e.away) AND app.has_place_permission(e.other_base_id, 'project.view'),
                  false), b.archived_at IS NULL
    FROM app.base_field f
    LEFT JOIN (SELECT l.field_id, l.field_id AS link_id, true AS outgoing, l.target_kind AS other_kind,
                      l.target_base_id AS other_base_id, l.target_table_id AS other_table_id,
                      l.target_field_id AS other_field_id, l.away
                 FROM app.base_link_with_trash l WHERE l.table_id = t
               UNION ALL
               SELECT l.target_field_id, l.field_id, false, 'entry', l.base_id, l.table_id, l.field_id, l.away
                 FROM app.base_link_with_trash l WHERE l.target_table_id = t AND l.target_field_id IS NOT NULL) e
      ON e.field_id = f.id
    LEFT JOIN app.base b ON b.id = e.other_base_id
    LEFT JOIN app.base_field o ON o.id = e.other_field_id
   WHERE f.table_id = t AND f.type = 'link'
   ORDER BY f.position, f.id
$$;

-- As before, but of links into such a base one row per entry, whatever is in its trash.
CREATE OR REPLACE FUNCTION app.base_linked_rows_sql(l app.base_linked, of_entries boolean, ids text DEFAULT NULL) RETURNS text
  LANGUAGE plpgsql STABLE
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
  IF app.is_concealed_end(e) THEN
    RETURN format(
      'SELECT DISTINCT l.%I AS entry_id, NULL::uuid AS target_id, 0::bigint AS place, false AS visible, NULL::text AS name
         FROM app.base_entry_link_with_trash l WHERE %s AND NOT l.%I',
      own, chosen, CASE WHEN e.outgoing THEN 'entry_gone' ELSE 'target_gone' END);
  END IF;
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

-- As before. hidden is 1 where a link leads into such a base, however many there are.
CREATE OR REPLACE FUNCTION app.base_entry_links(t uuid, entries uuid[], fields uuid[], names integer)
  RETURNS TABLE (entry_id uuid, field_id uuid, targets jsonb, named jsonb, hidden integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  WITH ends AS MATERIALIZED (
    SELECT bt.workspace_id, e.*, app.is_concealed_end(e) AS concealed
      FROM app.base_table bt CROSS JOIN LATERAL app.base_link_ends(bt.id) e
     WHERE bt.id = t AND app.has_place_permission(bt.base_id, 'project.view')
       AND (fields IS NULL OR e.field_id = ANY (fields))
  )
  SELECT b.id, e.field_id, COALESCE(o.targets, '[]'), COALESCE(n.named, '[]'),
         CASE WHEN e.visible THEN 0 ELSE o.total END
    FROM ends e
    LEFT JOIN LATERAL (
     SELECT f.id, f.type, f.conversion_id FROM app.base_field f
      WHERE f.table_id = e.other_table_id ORDER BY f.position, f.id LIMIT 1) first ON true
    JOIN app.base_entry b ON e.other_kind = 'entry' AND b.id = ANY (entries) AND b.table_id = t
   CROSS JOIN LATERAL (
     SELECT CASE WHEN e.concealed THEN LEAST(app.count_links_with_trash(b.id, e.link_id, e.outgoing), 1)
                 ELSE count(*)::integer END AS total,
            jsonb_agg(l.id ORDER BY l.place, l.id) FILTER (WHERE e.visible) AS targets
       FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) l) o
   CROSS JOIN LATERAL (
     SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', app.base_entry_name(
                        first.id, first.type, x.doc, first.conversion_id, x.converted)) ORDER BY l.place, l.id) AS named
       FROM (SELECT * FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) i
              WHERE e.visible ORDER BY i.place, i.id LIMIT names) l
       JOIN app.base_entry x ON x.id = l.id) n
   WHERE o.total > 0
  UNION ALL
  SELECT o.entry_id, e.field_id, COALESCE(o.targets, '[]'), COALESCE(o.named, '[]'), o.hidden
    FROM ends e
   CROSS JOIN LATERAL (
     SELECT x.entry_id, jsonb_agg(x.id ORDER BY x.n) FILTER (WHERE x.visible) AS targets,
            jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.n)
              FILTER (WHERE x.visible AND x.n <= names) AS named,
            count(*) FILTER (WHERE NOT x.visible)::integer AS hidden
       FROM (SELECT l.entry_id, g.id, g.name, g.visible,
                    row_number() OVER (PARTITION BY l.entry_id, g.visible ORDER BY l.position, g.id) AS n
               FROM app.base_entry_link l
               JOIN app.base_link_targets(e.workspace_id, e.other_kind, ARRAY(
                      SELECT i.target_id FROM app.base_entry_link i
                       WHERE i.entry_id = ANY (entries) AND i.field_id = e.link_id)) g ON g.id = l.target_id
              WHERE l.entry_id = ANY (entries) AND l.field_id = e.link_id) x
      GROUP BY x.entry_id) o
   WHERE e.other_kind <> 'entry'
$$;

-- The same for the whole table and for a group.
CREATE OR REPLACE FUNCTION app.base_entry_summary(t uuid, request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  results    CONSTANT jsonb := request -> 'results';
  source     text;
  conditions text;
  docs       jsonb[];
  linked     app.base_linked[];
  f          record;
  columns    text := '';
  told       text[] := '{}';
  grouped    record;
  key_length integer;
  key        text;
  joins      text := '';
  ranking    text;
  grouping_sql text;
  hidden     bigint;
  -- Which entries have a link or a value in a list.
  sets       text := '';
  result     jsonb;
  groups     jsonb;
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  linked := app.base_linked_fields(t, ARRAY(
    SELECT c.entry ->> 'field' FROM app.base_filter_conditions(request) c
    UNION ALL SELECT a.id FROM jsonb_array_elements_text(COALESCE(request -> 'fields', '[]')) a(id)
    UNION ALL SELECT request #>> '{group,field}'));
  request := request - 'results';
  IF EXISTS (SELECT 1 FROM unnest(linked) l WHERE l.aggregation = 'formula' AND l.type <> 'hidden'
                AND (results ? l.field_id::text) IS NOT TRUE) THEN
    RAISE EXCEPTION 'the results of a formula are missing' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, request, linked) b;
  FOR f IN
    SELECT bf.id, COALESCE(l.type, bf.type) AS type, COALESCE(l.value, app.base_value_sql(bf.id, bf.type)) AS value, a.n,
           CASE WHEN bf.type <> 'formula' OR l.aggregation = 'formula' THEN l END AS link
      FROM jsonb_array_elements_text(COALESCE(request -> 'fields', '[]')) WITH ORDINALITY a(id, n)
      LEFT JOIN app.base_field bf ON bf.table_id = t AND bf.id::text = a.id
      LEFT JOIN unnest(linked) l ON l.field_id = bf.id
     ORDER BY a.n
  LOOP
    IF f.id IS NULL THEN
      RAISE EXCEPTION 'not a field of the table that has a summary' USING ERRCODE = 'check_violation';
    END IF;
    IF f.type IN ('link', 'list') THEN
      sets := sets || format(' LEFT JOIN (%s) f%s ON f%2$s.entry_id = e.id', app.base_linked_filled_sql(f.link), f.n);
      columns := columns || format(', f%s.filled AS v%1$s, f%1$s.hidden AS h%1$s', f.n);
    ELSE
      columns := columns || format(
        CASE WHEN f.type IN ('number', 'date', 'created_at', 'updated_at', 'hidden') THEN ', %s AS v%s'
             ELSE ', (%s IS NOT NULL) AS v%s' END, f.value, f.n);
      IF (f.link).field_id IS NOT NULL THEN
        columns := columns || format(', %I.hidden AS h%s', f.id, f.n);
      END IF;
    END IF;
    told := told || format(
      CASE WHEN f.type = 'number'
        THEN '%1$L, jsonb_build_object(''filled'', count(e.v%2$s), ''sum'', sum(e.v%2$s), ''average'', avg(e.v%2$s),
                                       ''min'', min(e.v%2$s), ''max'', max(e.v%2$s))'
           WHEN f.type IN ('date', 'created_at', 'updated_at', 'hidden')
        THEN '%1$L, jsonb_build_object(''filled'', count(e.v%2$s), ''min'', min(e.v%2$s), ''max'', max(e.v%2$s))'
        ELSE '%1$L, jsonb_build_object(''filled'', count(*) FILTER (WHERE e.v%2$s))' END
      || CASE WHEN (f.link).field_id IS NULL THEN ''
              WHEN app.is_concealed_end((f.link).link) THEN ' || jsonb_build_object(''hidden'', COALESCE(max(e.h%2$s), 0))'
              ELSE ' || jsonb_build_object(''hidden'', COALESCE(sum(e.h%2$s), 0))' END, f.id, f.n);
  END LOOP;

  IF cardinality(linked) > 0 THEN
    PERFORM app.join_without_loops();
  END IF;

  -- OFFSET 0 has every value read once per entry.
  EXECUTE format($q$
    SELECT jsonb_build_object('count', count(*), 'summary', jsonb_build_object(%s), 'groups', '[]'::jsonb)
      FROM (SELECT 1%s FROM %s%s WHERE e.table_id = $2%s OFFSET 0) e$q$,
    array_to_string(told, ', '), columns, source, app.base_linked_joins(linked, conditions || columns) || sets,
    conditions)
    INTO result USING request, t, docs, NULL::jsonb, results;
  IF NOT request ? 'group' THEN
    RETURN result;
  END IF;

  SELECT bf.id, COALESCE(l.type, bf.type) AS type, COALESCE(l.value, app.base_value_sql(bf.id, bf.type)) AS value,
         CASE WHEN l.field_id IS NULL THEN format('e.%I', bf.type) ELSE l.value END AS moment,
         CASE WHEN bf.type <> 'formula' OR l.aggregation = 'formula' THEN l END AS link
    INTO grouped
    FROM app.base_field bf
    LEFT JOIN unnest(linked) l ON l.field_id = bf.id
   WHERE bf.table_id = t AND bf.id::text = request #>> '{group,field}';
  IF (grouped.type NOT IN ('long_text', 'list')) IS NOT TRUE THEN
    RAISE EXCEPTION 'not a field of the table that forms groups' USING ERRCODE = 'check_violation';
  END IF;
  IF (COALESCE(request #>> '{group,direction}', 'asc') IN ('asc', 'desc')) IS NOT TRUE THEN
    RAISE EXCEPTION 'the direction is asc or desc' USING ERRCODE = 'check_violation';
  END IF;
  key_length := CASE COALESCE(request #>> '{group,interval}', 'day')
    WHEN 'day' THEN 10 WHEN 'month' THEN 7 WHEN 'year' THEN 4 END;
  IF key_length IS NULL THEN
    RAISE EXCEPTION 'the interval is day, month or year' USING ERRCODE = 'check_violation';
  END IF;
  key := CASE
    WHEN grouped.type = 'date' THEN format('left(%s, %s)', grouped.value, key_length)
    WHEN grouped.type IN ('created_at', 'updated_at')
      THEN format('left(to_char(%s AT TIME ZONE ''UTC'', ''YYYY-MM-DD''), %s)', grouped.moment, key_length)
    WHEN grouped.type = 'person' THEN format('%s::uuid', grouped.value)
    WHEN grouped.type = 'multi_select' THEN 'o.id'
    WHEN grouped.type = 'link' THEN 'o.target_id'
    ELSE grouped.value
  END;
  IF grouped.type = 'multi_select' THEN
    joins := format(' LEFT JOIN LATERAL jsonb_array_elements_text(%s) o(id) ON true', grouped.value);
  ELSIF grouped.type = 'link' THEN
    joins := format(
      ' LEFT JOIN (SELECT r.entry_id, r.target_id, r.name FROM (%s) r WHERE r.visible) o ON o.entry_id = e.id',
      app.base_linked_rows_sql(grouped.link, false));
  END IF;
  ranking := CASE
    WHEN grouped.type IN ('single_select', 'multi_select') THEN '($4 ->> g.key)::numeric'
    WHEN grouped.type IN ('person', 'created_by', 'updated_by')
      THEN '(SELECT u.name FROM app.auth_user u WHERE u.id = g.key) COLLATE "und-x-icu"'
    WHEN grouped.type = 'link' THEN 'g.name COLLATE "und-x-icu"'
    WHEN grouped.type IN ('text', 'url', 'email') THEN 'g.key COLLATE "und-x-icu"'
    ELSE 'g.key'
  END;
  grouping_sql := format($q$SELECT e.key, count(*) AS count, jsonb_build_object(%s) AS summary%s
                          FROM (SELECT %s AS key%s FROM %s%s WHERE e.table_id = $2%s OFFSET 0) e
                         GROUP BY e.key$q$,
    array_to_string(told, ', '), CASE grouped.type WHEN 'link' THEN ', min(e.name) AS name' ELSE '' END,
    key, columns || CASE grouped.type WHEN 'link' THEN ', o.name' ELSE '' END, source,
    app.base_linked_joins(linked, conditions || columns || key) || sets || joins, conditions);
  IF grouped.type = 'link' AND ((grouped.link).link).other_kind = 'entry' THEN
    grouping_sql := format(
      'SELECT g.key, g.count, g.summary, n.value AS name FROM (%s) g LEFT JOIN %s n ON n.id = g.key', grouping_sql,
      app.base_linked_targets_sql(grouped.link, app.base_link_name_sql(((grouped.link).link).other_table_id), false));
  END IF;
  EXECUTE format($q$
    SELECT jsonb_agg(jsonb_build_object('value', r.key, 'count', r.count, 'summary', r.summary)%s ORDER BY r.rank)
      FROM (SELECT g.*, row_number() OVER (ORDER BY g.key IS NOT NULL, %s, g.key%s) AS rank
              FROM (%s) g
             ORDER BY rank LIMIT ($1 #>> '{group,limit}')::integer) r$q$,
    CASE grouped.type WHEN 'link' THEN ' || jsonb_build_object(''name'', r.name)' ELSE '' END,
    ranking || CASE request #>> '{group,direction}' WHEN 'desc' THEN ' DESC NULLS LAST' ELSE '' END,
    CASE request #>> '{group,direction}' WHEN 'desc' THEN ' DESC' ELSE '' END, grouping_sql)
    INTO groups USING request, t, docs, app.base_option_order(grouped.id), results;
  IF (grouped.link).field_id IS NOT NULL THEN
    EXECUTE format($q$
      SELECT count(*) FROM %s JOIN (%s) r ON r.entry_id = e.id%s
       WHERE NOT r.visible AND e.table_id = $2%s$q$,
      source, CASE (grouped.link).aggregation WHEN 'formula'
                THEN format('SELECT v.entry_id, v.hidden = 0 AS visible FROM (%s) v', app.base_linked_values_sql(grouped.link, false))
                ELSE app.base_linked_rows_sql(grouped.link, false) END, app.base_linked_joins(linked, conditions), conditions)
      INTO hidden USING request, t, docs, NULL::jsonb, results;
    IF app.is_concealed_end((grouped.link).link) THEN
      hidden := LEAST(hidden, 1);
    END IF;
    result := result || jsonb_build_object('hidden', hidden);
  END IF;
  RETURN result || jsonb_build_object('groups', COALESCE(groups, '[]'));
END;
$$;

-- The same: 1 where some entries have several links into such a base.
CREATE OR REPLACE FUNCTION app.base_entries_with_several_links(field uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((
    SELECT EXISTS (SELECT 1 FROM app.base_entry b
                    WHERE b.table_id = f.table_id AND app.count_links_with_trash(b.id, e.link_id, e.outgoing) > 1)::integer
      FROM app.base_link_ends(f.table_id) e WHERE e.field_id = f.id AND app.is_concealed_end(e)),
         (SELECT count(*)::integer
            FROM (SELECT l.field_id AS link_id, true AS outgoing FROM app.base_link_with_trash l WHERE l.field_id = f.id
                  UNION ALL
                  SELECT l.field_id, false FROM app.base_link_with_trash l WHERE l.target_field_id = f.id) e
            JOIN app.base_entry b ON b.table_id = f.table_id
           WHERE (SELECT count(*) FROM (SELECT 1 FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) LIMIT 2) l) > 1))
    FROM app.base_field f
   WHERE f.id = field AND app.has_place_permission(f.base_id, 'project.manage')
$$;

-- Whether an entry has a link in this field, also to something in the trash.
CREATE FUNCTION app.has_links_with_trash(field uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM app.base_entry_link_with_trash l WHERE l.field_id = field AND NOT l.entry_gone)
      OR EXISTS (SELECT 1 FROM app.base_link_with_trash k JOIN app.base_entry_link_with_trash l ON l.field_id = k.field_id
                  WHERE k.target_field_id = field AND NOT l.target_gone)
$$;
REVOKE EXECUTE ON FUNCTION app.has_links_with_trash(uuid) FROM PUBLIC;

-- As before, but of what is in a personal area that the account does not see it names nothing. A link into it that a
-- field here shows counts as one, however many there are.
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
  views uuid[];
  apps integer := 0;
  buttons text[]; -- the rules that no button sets off any more
  concealed CONSTANT uuid[] := ARRAY(
    SELECT app.concealed_bases((SELECT bt.workspace_id FROM app.base_table bt WHERE bt.id = t)));
  -- Whether the field links to such a base.
  leads_there CONSTANT boolean := EXISTS (
    SELECT 1 FROM app.base_link_with_trash k
     WHERE k.field_id = field AND k.target_base_id = ANY (concealed)
        OR k.target_field_id = field AND k.base_id = ANY (concealed));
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
    SELECT count(DISTINCT (LEAST(l.entry_id, l.other_id), GREATEST(l.entry_id, l.other_id), k.field_id))
             FILTER (WHERE NOT (l.other_gone OR k.away) AND o.base_id <> ALL (concealed))
           + COALESCE(max(1) FILTER (WHERE l.field_id IS NOT NULL AND o.base_id = ANY (concealed)), 0),
           array_agg(DISTINCT l.other_field_id) FILTER (WHERE l.other_id <> ALL (entries) AND l.other_field_id IS NOT NULL
                                                       AND NOT (l.other_gone OR k.away))
      INTO links, linking
      FROM app.base_links_at(entries) l
      JOIN app.base_link_with_trash k ON k.field_id = COALESCE(l.field_id, l.other_field_id) OR k.target_field_id = l.field_id
      JOIN app.base_entry_with_trash o ON o.id = l.other_id;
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
        + CASE WHEN leads_there THEN app.has_links_with_trash(field)::integer ELSE
            (SELECT count(DISTINCT CASE k.field_id WHEN field THEN l.entry_id ELSE l.target_entry_id END)
               FROM app.base_link k JOIN app.base_entry_link l ON l.field_id = k.field_id
              WHERE field IN (k.field_id, k.target_field_id)) END
        + (SELECT count(DISTINCT b.id) FROM app.base_entry_file r JOIN app.base_entry b ON b.id = r.entry_id
            WHERE r.field_id = field);
    END IF;
    links := (SELECT count(*) FROM app.base_link k JOIN app.base_entry_link l ON l.field_id = k.field_id
               WHERE l.target_entry_id IS NOT NULL
                 AND CASE WHEN field IS NULL THEN t IN (k.table_id, k.target_table_id)
                          ELSE field IN (k.field_id, k.target_field_id) END
                 AND k.base_id <> ALL (concealed) AND (k.target_base_id = ANY (concealed)) IS NOT TRUE)
      + (SELECT count(*) FROM (
           SELECT 1 FROM app.base_link_with_trash k
             JOIN app.base_field f ON f.table_id = t AND f.id IN (k.field_id, k.target_field_id)
            WHERE (field IS NULL OR f.id = field)
              AND CASE f.id WHEN k.field_id THEN k.target_base_id ELSE k.base_id END = ANY (concealed)
              AND app.has_links_with_trash(f.id) LIMIT 1) one);
    linking := CASE WHEN field IS NULL THEN ARRAY(
      SELECT CASE k.table_id WHEN t THEN k.target_field_id ELSE k.field_id END FROM app.base_link k
       WHERE t IN (k.table_id, k.target_table_id) AND k.table_id IS DISTINCT FROM k.target_table_id
         AND (k.table_id <> t OR k.target_field_id IS NOT NULL)) ELSE '{}' END;
  END IF;
  linking := ARRAY(SELECT f.id FROM app.base_field_with_trash f
                    WHERE f.id = ANY (linking) AND f.base_id <> ALL (concealed));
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
     WHERE NOT f.lacks AND f.id <> ALL (going || linking) AND f.base_id <> ALL (concealed));
  views := ARRAY(
    SELECT v.id FROM app.base_view v
     WHERE entries IS NULL
       AND (field IS NULL AND v.table_id = t
         OR field IS NOT NULL AND v.table_id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (going))
            AND EXISTS (SELECT 1 FROM unnest(going) g (id) WHERE strpos(v.options::text, g.id::text) > 0)));
  IF entries IS NULL THEN
    buttons := ARRAY(
      SELECT r.id::text FROM app.automation r
       WHERE r.trigger_type = 'entry.button_pressed' AND r.trigger_field = ANY (going::text[]));
    apps := (
      SELECT count(*) FROM app.base_app a
       WHERE a.deleted_at IS NULL
         AND a.base_id IN (SELECT f.base_id FROM app.base_field f WHERE f.id = ANY (going))
         AND a.base_id IN (SELECT app.places_with_permission('project.manage'))
         AND EXISTS (
           SELECT 1 FROM (
             SELECT d.document FROM app.base_app_draft d WHERE d.id = a.id
             UNION ALL
             (SELECT jsonb_build_array(x.document, x.views) FROM app.base_app_version x
               WHERE x.app_id = a.id ORDER BY x.number DESC LIMIT 1)) c (content),
             jsonb_path_query(c.content, 'strict $.** ? (@.type() == "string")') s (value)
            WHERE s.value #>> '{}' = ANY (going::text[] || views::text[] || buttons || CASE WHEN field IS NULL THEN t::text END)));
  END IF;
  RETURN jsonb_build_object(
    'entries', found, 'links', links, 'comments', comments, 'fields', to_jsonb(linking), 'readers', to_jsonb(readers),
    'going', to_jsonb(going),
    'rules', (SELECT count(*) FROM app.automation r
               WHERE entries IS NULL AND app.has_place_permission(r.place_id, 'project.manage')
                 AND CASE WHEN field IS NULL THEN r.table_id = t
                          ELSE r.table_id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (going || readers))
                           AND (r.trigger_field = ANY ((going || readers)::text[])
                             OR r.action ->> 'fieldId' = ANY ((going || readers)::text[])) END),
    'views', to_jsonb(views), 'apps', apps);
END;
$$;

-- As before, and each field tells whether it is in a personal area that the account does not see. A change must not
-- be refused because of these.
CREATE OR REPLACE FUNCTION app.all_base_formula_fields(t uuid, changed uuid) RETURNS SETOF jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.field || jsonb_build_object('concealed', (f.field ->> 'baseId')::uuid = ANY (ARRAY(
           SELECT app.concealed_bases((SELECT bt.workspace_id FROM app.base_table bt WHERE bt.id = t)))))
    FROM app.base_formula_fields(ARRAY(SELECT r.id FROM app.base_linked_tables(ARRAY(
           SELECT t
           UNION
           SELECT f.table_id
             FROM app.base_formula_dependents(ARRAY(
                    SELECT c.id FROM app.base_field c WHERE c.id = changed AND c.table_id = t)) d (id)
             JOIN app.base_field f ON f.id = d.id)) r (id))) f (field)
   WHERE app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.manage')
$$;

CREATE OR REPLACE FUNCTION app.settled_base_formula_fields(t uuid, settled uuid[]) RETURNS SETOF jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.field || jsonb_build_object('concealed', (f.field ->> 'baseId')::uuid = ANY (ARRAY(
           SELECT app.concealed_bases((SELECT bt.workspace_id FROM app.base_table bt WHERE bt.id = t)))))
    FROM app.base_formula_fields(ARRAY(SELECT app.base_linked_tables(ARRAY(
           SELECT DISTINCT n.table_id FROM app.base_field n
             JOIN app.base_table bt ON bt.id = t AND bt.workspace_id = n.workspace_id
            WHERE n.id = ANY (settled))))) f (field)
   WHERE app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.manage')
$$;

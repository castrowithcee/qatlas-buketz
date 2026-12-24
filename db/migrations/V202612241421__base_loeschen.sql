-- Deletes tables, fields and entries of bases, brings them back and ends them for good. The runtime role
-- cannot write any of the columns that tell of it, so these functions are the only way. They ask for the
-- right themselves. Tables and fields belong to who manages the base, entries to who edits in it.
--
-- The locks are taken in the order of all who write in bases: the formulas of the workspace, the bases, the
-- links, the entries of both ends. For tables and fields the caller takes the first two.

-- Keeps everybody from linking entries of the table until the end of the transaction, from either end.
CREATE FUNCTION app.hold_base_links(t uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT 1 FROM app.base_link_with_trash l
   WHERE l.table_id = t OR l.target_table_id = t ORDER BY l.field_id FOR UPDATE;
$$;
REVOKE EXECUTE ON FUNCTION app.hold_base_links(uuid) FROM PUBLIC;

-- The links between these entries and all others, whether an end is in the trash or not, each from the view
-- of the entry: the field that shows it there, null when only the other end does, the other end and the
-- field there.
CREATE FUNCTION app.base_links_at(entries uuid[])
  RETURNS TABLE (entry_id uuid, field_id uuid, other_id uuid, other_field_id uuid, entry_gone boolean, other_gone boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT l.entry_id, l.field_id, l.target_entry_id, k.target_field_id, l.entry_gone, l.target_gone
    FROM app.base_entry_link_with_trash l JOIN app.base_link_with_trash k ON k.field_id = l.field_id
   WHERE l.entry_id = ANY (entries) AND l.target_entry_id IS NOT NULL
  UNION ALL
  SELECT l.target_entry_id, k.target_field_id, l.entry_id, l.field_id, l.target_gone, l.entry_gone
    FROM app.base_entry_link_with_trash l JOIN app.base_link_with_trash k ON k.field_id = l.field_id
   WHERE l.target_entry_id = ANY (entries)
$$;
REVOKE EXECUTE ON FUNCTION app.base_links_at(uuid[]) FROM PUBLIC;

-- The entries at the other ends of the links that these just lost or got back count that as a change of the
-- field that shows it, like when somebody sets a list. Who changed them last stays, because nobody did.
CREATE FUNCTION app.touch_linked_entries(entries uuid[])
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
           -- Both sides show it.
           WHERE l.field_id IS NOT NULL AND l.other_id <> ALL (entries) GROUP BY l.other_id) n
   WHERE b.id = n.other_id
  RETURNING b.id, b.base_id, b.version
$$;
REVOKE EXECUTE ON FUNCTION app.touch_linked_entries(uuid[]) FROM PUBLIC;

-- Puts entries of the table into the trash: [{ id, version }]. Tells for each whether it is deleted, in
-- conflict or gone, and also names the entries of other sides, without an outcome.
CREATE FUNCTION app.trash_base_entries(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, current_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  doomed uuid[];
BEGIN
  IF app.hold_base_table(t) IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write entries of the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.hold_base_links(t);
  PERFORM 1 FROM app.base_entry b
    WHERE b.id = ANY (ids || ARRAY(SELECT l.other_id FROM app.base_links_at(ids) l WHERE l.field_id IS NOT NULL))
    ORDER BY b.id FOR NO KEY UPDATE;
  doomed := ARRAY(SELECT b.id FROM jsonb_array_elements(entries) e(entry)
                    JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid AND b.version = (e.entry ->> 'version')::integer
                   WHERE b.table_id = t);
  -- Before their links are gone, that is, as long as both ends still show them.
  RETURN QUERY SELECT o.entry_id, o.place_id, NULL::text, o.current_version FROM app.touch_linked_entries(doomed) o;
  UPDATE app.base_entry_link_with_trash l SET entry_gone = true WHERE l.entry_id = ANY (doomed);
  UPDATE app.base_entry_link_with_trash l SET target_gone = true WHERE l.target_entry_id = ANY (doomed);
  UPDATE app.base_entry_with_trash b SET deleted_at = clock_timestamp(), version = b.version + 1 WHERE b.id = ANY (doomed);
  IF cardinality(doomed) > 0 THEN
    PERFORM app.search_index('base_entry', doomed);
  END IF;
  RETURN QUERY
  SELECT i.id, bt.base_id, CASE WHEN i.id = ANY (doomed) THEN 'deleted'
                                WHEN b.id IS NULL OR b.deleted_at IS NOT NULL THEN 'gone' ELSE 'conflict' END,
         COALESCE(b.version, 0)
    FROM unnest(ids) i (id) JOIN app.base_table bt ON bt.id = t
    LEFT JOIN app.base_entry_with_trash b ON b.id = i.id AND b.table_id = t;
END;
$$;

-- Takes entries of the table out of the trash: [{ id, version }], with their values and the links that they
-- had. Tells for each whether it is restored, in conflict or gone, and names the entries of other sides as
-- app.trash_base_entries does. What of its links does not come back:
--   lost     ended with the other end, which was deleted for good
--   waiting  have the other end in the trash and come back with it
--   taken    [{ field, other }], whose field at one of the ends takes one link and has another one by now
CREATE FUNCTION app.restore_base_entries(t uuid, entries jsonb)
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
                                            WHERE l.field_id IS NOT NULL AND l.other_gone) ELSE 0 END,
         (SELECT COALESCE(jsonb_agg(r.one - 'entry'), '[]') FROM unnest(refused) r (one) WHERE r.one ->> 'entry' = i.id::text)
    FROM (SELECT (e.entry ->> 'id')::uuid AS id FROM jsonb_array_elements(entries) e(entry)) i
    JOIN app.base_table bt ON bt.id = t
    LEFT JOIN app.base_entry_with_trash b ON b.id = i.id AND b.table_id = t;
END;
$$;

-- Whether nobody sees the entry any more: it is in the trash itself, or its table or its base is, or it is gone
-- for good. The one place that decides it for whatever hangs on an entry.
CREATE FUNCTION app.is_base_entry_gone(entry uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.base_entry e JOIN app.base_table t ON t.id = e.table_id
                      WHERE e.id = entry AND NOT app.is_place_trashed(e.base_id))
$$;

-- ------------------------------------------------------------------------------- tables and fields

-- The field of the other side of a link, null without one.
CREATE FUNCTION app.other_base_side(f uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE l.field_id WHEN f THEN l.target_field_id ELSE l.field_id END
    FROM app.base_link_with_trash l WHERE l.field_id = f OR l.target_field_id = f
$$;
REVOKE EXECUTE ON FUNCTION app.other_base_side(uuid) FROM PUBLIC;

-- The field of the other side of a link field with its base, for who manages the base of the field, and whether
-- the account manages that as well and it is in use. Whether the field is in the trash or not makes no
-- difference, and neither whether the other base is.
CREATE FUNCTION app.base_other_side(f uuid)
  RETURNS TABLE (other_id uuid, other_version integer, place_id uuid, manages boolean, is_open boolean, is_trashed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT o.id, o.version, o.base_id, app.has_place_permission_with_trash(o.base_id, 'project.manage'),
         b.archived_at IS NULL, app.is_place_trashed(o.base_id)
    FROM app.base_field_with_trash s
    JOIN app.base_field_with_trash o ON o.id = app.other_base_side(s.id)
    JOIN app.base b ON b.id = o.base_id
   WHERE s.id = f AND app.has_place_permission(s.base_id, 'project.manage')
$$;

CREATE FUNCTION app.may_manage_base_field(f uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.base_field_with_trash s JOIN app.base_table t ON t.id = s.table_id
                  WHERE s.id = f AND app.has_place_permission(s.base_id, 'project.manage'))
     AND NOT EXISTS (SELECT 1 FROM app.base_other_side(f) o WHERE NOT o.manages)
$$;
REVOKE EXECUTE ON FUNCTION app.may_manage_base_field(uuid) FROM PUBLIC;

-- Puts a field into the trash, with the field of its other side, and returns what app.settle_base_trash
-- does. The field that names the entries stays.
CREATE FUNCTION app.trash_base_field(f uuid) RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.base_field_with_trash;
BEGIN
  IF app.may_manage_base_field(f) IS NOT TRUE THEN
    RAISE EXCEPTION 'may not delete the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.* INTO target FROM app.base_field_with_trash s WHERE s.id = f AND NOT s.away;
  IF NOT FOUND OR f = (SELECT n.id FROM app.base_field n WHERE n.table_id = target.table_id ORDER BY n.position, n.id LIMIT 1) THEN
    RAISE EXCEPTION 'not a field that can be deleted' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.hold_base_links(target.table_id);
  UPDATE app.base_field_with_trash s SET deleted_at = clock_timestamp() WHERE s.id = f;
  UPDATE app.base_field_with_trash s SET deleted_with = f WHERE s.id = app.other_base_side(f);
  PERFORM app.search_index('base_field', ARRAY[f]);
  RETURN QUERY SELECT * FROM app.settle_base_trash(target.workspace_id);
END;
$$;

-- What was kept of the results of formulas before these fields were away may be outdated, so they are
-- calculated again.
CREATE FUNCTION app.outdate_settled(fields uuid[]) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.outdate_base_tables(ARRAY(
    SELECT DISTINCT m.table_id FROM app.base_formula m WHERE m.field_id = ANY (fields) AND m.stored))
$$;
REVOKE EXECUTE ON FUNCTION app.outdate_settled(uuid[]) FROM PUBLIC;

-- Takes a field out of the trash, with the field of its other side. Another field may stand in its place by
-- now or name the entries: then it goes directly behind that one.
CREATE FUNCTION app.restore_base_field(f uuid) RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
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
  RETURN QUERY SELECT x.id, x.base_id, x.version FROM app.base_field x WHERE x.id = ANY (settled);
END;
$$;

-- What was deleted in a table on its own is only found in the trash while that table is not there itself.
CREATE FUNCTION app.index_base_table_trash(t uuid) RETURNS void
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
    PERFORM app.request_search_rebuild('base_entry');
  ELSIF cardinality(entries) > 0 THEN
    PERFORM app.search_index('base_entry', entries);
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.index_base_table_trash(uuid) FROM PUBLIC;

-- Puts a table into the trash, however many entries it has. Link fields of other tables stay and lack it.
CREATE FUNCTION app.trash_base_table(t uuid) RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
BEGIN
  SELECT bt.workspace_id INTO ws FROM app.base_table bt WHERE bt.id = t AND app.has_place_permission(bt.base_id, 'project.manage');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'may not delete the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.hold_base_links(t);
  UPDATE app.base_table_with_trash bt SET deleted_at = clock_timestamp() WHERE bt.id = t;
  PERFORM app.index_base_table_trash(t);
  RETURN QUERY SELECT * FROM app.settle_base_trash(ws);
END;
$$;

-- Takes a table out of the trash. What had been deleted in it before stays there. Another table may stand in
-- its place by now: then it goes directly behind that one.
CREATE FUNCTION app.restore_base_table(t uuid) RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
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
  RETURN QUERY SELECT x.id, x.base_id, x.version FROM app.base_field x WHERE x.id = ANY (settled);
END;
$$;

-- After that: writes what formulas result in now, [{ id, result, stored, bases }], and marks the formulas and
-- lookups that no longer fit what they read. Both may be in other bases of the workspace, whose fields
-- depend on the table that the account manages. Returns the fields that have a new version by it.
CREATE FUNCTION app.resettle_base_formulas(t uuid, formulas jsonb, unfit uuid[])
  RETURNS TABLE (settled_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
  settled uuid[];
  outdated uuid[];
BEGIN
  SELECT bt.workspace_id INTO ws FROM app.base_table bt WHERE bt.id = t AND app.has_place_permission(bt.base_id, 'project.manage');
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
  UPDATE app.base_field f SET version = f.version + 1 WHERE f.id = ANY (settled);
  PERFORM app.outdate_base_tables(outdated);
  UPDATE app.base_formula_with_trash m SET broken = true WHERE m.field_id = ANY (unfit) AND m.workspace_id = ws;
  UPDATE app.base_lookup_with_trash k SET broken = true WHERE k.field_id = ANY (unfit) AND k.workspace_id = ws;
  settled := settled || ARRAY(SELECT x.settled_id FROM app.settle_base_trash(ws) x);
  RETURN QUERY SELECT f.id, f.base_id, f.version FROM app.base_field f WHERE f.id = ANY (settled);
END;
$$;

-- ------------------------------------------------------------------------------------- before that

-- What deleting the table, the field or these entries of the table takes along or changes, for who may do it:
--   entries   how many entries go, or have a value in the field
--   links     how many links between entries are gone then
--   fields    the fields of type link that lose them, without those that go themselves
--   readers   the formulas and lookups that depend on what goes, also over others
--   views     the saved views of the table, or those that name the field
-- The ids are also of what the account does not see, the caller tells only their number. Rules of a base
-- that depend on a table or a field belong in here as well, and so does whatever else hangs on an entry.
CREATE FUNCTION app.base_deletion_effect(t uuid, field uuid, entries uuid[]) RETURNS jsonb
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
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t),
                              CASE WHEN entries IS NULL THEN 'project.manage' ELSE 'project.edit' END) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  IF entries IS NOT NULL THEN
    going := '{}';
    entries := ARRAY(SELECT b.id FROM app.base_entry b WHERE b.table_id = t AND b.id = ANY (entries));
    found := cardinality(entries);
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
    ELSE
      found := (SELECT count(*) FROM app.base_entry b 
                 WHERE b.table_id = t AND b.doc ? field::text
                   AND NOT EXISTS (SELECT 1 FROM app.base_field f WHERE f.id = field AND f.type = 'formula'))
        + (SELECT count(DISTINCT CASE k.field_id WHEN field THEN l.entry_id ELSE l.target_entry_id END)
             FROM app.base_link k JOIN app.base_entry_link l ON l.field_id = k.field_id
            WHERE field IN (k.field_id, k.target_field_id));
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
    'entries', found, 'links', links, 'fields', to_jsonb(linking), 'readers', to_jsonb(readers), 'going', to_jsonb(going),
    'views', (SELECT COALESCE(jsonb_agg(v.id), '[]') FROM app.base_view v
               WHERE entries IS NULL
                 AND (field IS NULL AND v.table_id = t
                   OR field IS NOT NULL AND v.table_id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (going))
                      AND EXISTS (SELECT 1 FROM unnest(going) g (id) WHERE strpos(v.options::text, g.id::text) > 0))));
END;
$$;

-- ------------------------------------------------------------------------------------- the end

-- For the worker: what has been in the trash for as long as its workspace keeps it, or has already begun to
-- end, also in a deleted base. Of entries their table.
CREATE FUNCTION app.expired_base_trash() RETURNS TABLE (kind text, id uuid, field_type text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- app.purge_place ends what is in a base that is ending itself.
  RETURN QUERY
  WITH ending AS (SELECT x.place_id FROM app.trashed_place x WHERE x.purge_started_at IS NOT NULL)
  SELECT 'table', t.id, NULL::text FROM app.base_table_with_trash t
   WHERE t.deleted_at IS NOT NULL AND (t.purge_started_at IS NOT NULL OR app.trash_until(t.workspace_id, t.deleted_at) <= now())
     AND t.base_id NOT IN (SELECT e.place_id FROM ending e)
  UNION ALL
  SELECT 'field', f.id, f.type FROM app.base_field_with_trash f
   WHERE f.deleted_at IS NOT NULL AND (f.purge_started_at IS NOT NULL OR app.trash_until(f.workspace_id, f.deleted_at) <= now())
     AND f.base_id NOT IN (SELECT e.place_id FROM ending e)
  UNION ALL
  SELECT DISTINCT 'entries', e.table_id, NULL::text FROM app.base_entry_with_trash e
   WHERE e.deleted_at IS NOT NULL AND app.trash_until(e.workspace_id, e.deleted_at) <= now()
     AND e.base_id NOT IN (SELECT x.place_id FROM ending x);
END;
$$;

-- Holds what is needed to end a table or a field, and marks it, so that nothing brings it back however long
-- its workspace keeps the trash from now on. False when it is gone or somebody was faster and restored it.
CREATE FUNCTION app.begin_base_purge(of_kind text, object uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place record;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.workspace_id, x.base_id, x.table_id INTO place FROM (
    SELECT t.workspace_id, t.base_id, t.id AS table_id FROM app.base_table_with_trash t WHERE of_kind = 'table' AND t.id = object
    UNION ALL
    SELECT f.workspace_id, f.base_id, f.table_id FROM app.base_field_with_trash f WHERE of_kind = 'field' AND f.id = object) x;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM app.trashed_place x
                           WHERE x.place_id = place.base_id AND x.purge_started_at IS NOT NULL) THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('base_formula ' || place.workspace_id, 0));
  PERFORM 1 FROM app.base b WHERE b.id = place.base_id FOR NO KEY UPDATE;
  PERFORM app.hold_base_links(place.table_id);
  IF of_kind = 'table' THEN
    UPDATE app.base_table_with_trash t SET purge_started_at = COALESCE(t.purge_started_at, now())
     WHERE t.id = object AND t.deleted_at IS NOT NULL
       AND (t.purge_started_at IS NOT NULL OR app.trash_until(t.workspace_id, t.deleted_at) <= now());
  ELSE
    UPDATE app.base_field_with_trash f SET purge_started_at = COALESCE(f.purge_started_at, now())
     WHERE f.id = object AND f.deleted_at IS NOT NULL
       AND (f.purge_started_at IS NOT NULL OR app.trash_until(f.workspace_id, f.deleted_at) <= now());
  END IF;
  RETURN FOUND;
END;
$$;

-- Deletes up to so many entries of the table for good: those whose time is over, or all when that of the table
-- is. Returns whether there may be more.
CREATE FUNCTION app.purge_base_entries(t uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_whole boolean;
  batch uuid[];
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whoever restores entries at either end of their links holds these too.
  PERFORM app.hold_base_links(t);
  is_whole := EXISTS (SELECT 1 FROM app.base_table_with_trash bt WHERE bt.id = t AND bt.purge_started_at IS NOT NULL);
  batch := ARRAY(SELECT e.id FROM app.base_entry_with_trash e WHERE is_whole AND e.table_id = t LIMIT most);
  IF NOT is_whole THEN
    batch := ARRAY(SELECT e.id FROM app.base_entry_with_trash e
                    WHERE e.table_id = t AND e.deleted_at IS NOT NULL AND app.trash_until(e.workspace_id, e.deleted_at) <= now()
                    LIMIT most);
  END IF;
  PERFORM 1 FROM app.base_entry_with_trash e WHERE e.id = ANY (batch) ORDER BY e.id FOR UPDATE;
  -- Restored while waiting for the lock.
  DELETE FROM app.base_entry_with_trash e WHERE e.id = ANY (batch) AND (is_whole OR e.deleted_at IS NOT NULL);
  RETURN cardinality(batch) = most;
END;
$$;

-- Takes what a field that is ending has in entries: up to so many links, or its values from the next so many
-- entries behind a place in the order of their results. Returns how many had some, and the last place, null at
-- the end. A value that is written meanwhile is not one of this field, but may move an entry to the front,
-- so the caller goes round until nothing is found.
CREATE FUNCTION app.purge_base_values(f uuid, after_revision integer, after_id uuid, most integer)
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

-- Ends a table or a field for which app.begin_base_purge has just held the locks. Link fields that led to it, and
-- lookups and formulas that read it, stay without it.
CREATE FUNCTION app.end_base_purge(of_kind text, object uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF of_kind = 'table' THEN
    DELETE FROM app.base_table_with_trash t WHERE t.id = object AND t.purge_started_at IS NOT NULL RETURNING t.workspace_id INTO ws;
  ELSE
    DELETE FROM app.base_field_with_trash f WHERE f.id = object AND f.purge_started_at IS NOT NULL RETURNING f.workspace_id INTO ws;
  END IF;
  PERFORM app.settle_base_trash(ws) WHERE ws IS NOT NULL;
END;
$$;

-- All fields that the formulas and lookups among these can read, whoever sees them, for who manages the
-- base of the table. Like app.all_base_formula_fields, but for what a restored table or field brought back.
CREATE FUNCTION app.settled_base_formula_fields(t uuid, settled uuid[]) RETURNS SETOF jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.field
    FROM app.base_formula_fields(ARRAY(SELECT app.base_linked_tables(ARRAY(
           SELECT DISTINCT n.table_id FROM app.base_field n
             JOIN app.base_table bt ON bt.id = t AND bt.workspace_id = n.workspace_id
            WHERE n.id = ANY (settled))))) f (field)
   WHERE app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.manage')
$$;

-- Which of these entries are in the trash of the table, for who edits in its base. An import would create
-- them once more otherwise.
CREATE FUNCTION app.trashed_base_entries(t uuid, entries uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT e.id FROM app.base_entry_with_trash e JOIN app.base_table bt ON bt.id = e.table_id
   WHERE e.id = ANY (entries) AND e.table_id = t AND e.deleted_at IS NOT NULL
     AND app.has_place_permission(bt.base_id, 'project.edit')
$$;

-- Writing the entries of a table. The runtime role has no right to write app.base_entry, these
-- functions are the only way. They ask once per call whether the account may edit in the base, which
-- a policy would do for every row, and refuse what does not belong to the table or does not have
-- the form of its field. What a value may be is checked before, by src/lib/bases/entries.ts alone.
--
-- Next to the ids of the fields, app.base_entry.changed has the keys description and position.

-- Keeps the base open and its fields and options as they are until the end of the transaction: who
-- changes them locks the base, see lockBase in src/lib/bases/shared.ts. Writers of entries do not
-- wait for each other. Null when the account may not edit there, false for an archived base.
CREATE FUNCTION app.hold_base_table(t uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  archived timestamptz;
BEGIN
  IF app.has_place_permission(place, 'project.edit') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  SELECT b.archived_at INTO archived FROM app.base b WHERE b.id = place FOR SHARE;
  RETURN archived IS NULL;
END;
$$;

-- Refuses values that are not of a field of the table or not in its form, and those of a deleted
-- account. The lock on the accounts lets a value in only before or after deleting one, not beside.
CREATE FUNCTION app.check_base_values(t uuid, entries jsonb) RETURNS void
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
       WHEN f.id IS NULL OR f.type IN ('created_at', 'updated_at', 'created_by', 'updated_by') THEN false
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
REVOKE EXECUTE ON FUNCTION app.check_base_values(uuid, jsonb) FROM PUBLIC;

-- Adds entries behind all others, in the order given: [{ id, values, description? }].
CREATE FUNCTION app.create_base_entries(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  behind numeric;
BEGIN
  IF app.hold_base_table(t) IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write entries of the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.check_base_values(t, entries);
  -- The fraction keeps apart what others add at the same time, because nobody waits here.
  behind := (SELECT floor(COALESCE(max(b.position), 0)) + round(random()::numeric, 6)
               FROM app.base_entry b WHERE b.table_id = t);
  INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, description, position, created_by, updated_by)
  SELECT (e.entry ->> 'id')::uuid, bt.workspace_id, bt.base_id, bt.id,
         jsonb_strip_nulls(COALESCE(e.entry -> 'values', '{}')), COALESCE(e.entry ->> 'description', ''),
         behind + e.n, app.acting_account(), app.acting_account()
    FROM jsonb_array_elements(entries) WITH ORDINALITY e(entry, n)
    JOIN app.base_table bt ON bt.id = t;
END;
$$;

-- Whether a change { version, values?, description?, position? } cannot join what happened to the
-- entry since that version: one of the same things changed after it, or the version is yet to come.
CREATE FUNCTION app.base_entry_conflicts(current_version integer, changed jsonb, change jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (change ->> 'version')::integer > current_version
      OR EXISTS (SELECT 1 FROM jsonb_object_keys(COALESCE(change -> 'values', '{}') || (change - 'values')) k
                  WHERE (changed ->> k)::integer > (change ->> 'version')::integer)
$$;

-- Changes entries: [{ id, version, values?, description?, position? }], null empties a value. What is
-- not named stays. Tells for each whether it is changed, the same as before or in conflict, and its
-- version now. The entries are locked by their id, so that two calls cannot block each other.
CREATE FUNCTION app.change_base_entries(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, outcome text, current_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  locked integer;
BEGIN
  IF app.hold_base_table(t) IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write entries of the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Before the accounts, like app.delete_account.
  PERFORM 1 FROM app.base_entry b WHERE b.table_id = t AND b.id = ANY (ids) ORDER BY b.id FOR NO KEY UPDATE;
  GET DIAGNOSTICS locked = ROW_COUNT;
  IF locked <> cardinality(ids) THEN
    RAISE EXCEPTION 'not an entry of the table, or one named twice' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.check_base_values(t, entries);
  RETURN QUERY
  WITH asked AS MATERIALIZED (
    SELECT b.id, b.version, b.doc, b.description, b.position, e.entry -> 'values' AS named,
           app.base_entry_conflicts(b.version, b.changed, e.entry) AS conflict,
           jsonb_strip_nulls(b.doc || COALESCE(e.entry -> 'values', '{}')) AS new_doc,
           COALESCE(e.entry ->> 'description', b.description) AS new_description,
           COALESCE((e.entry ->> 'position')::numeric, b.position) AS new_position
      FROM jsonb_array_elements(entries) e(entry)
      JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid
  ), written AS (
    UPDATE app.base_entry b
       SET doc = a.new_doc, description = a.new_description, position = a.new_position,
           version = a.version + 1, updated_at = now(), updated_by = app.acting_account(),
           changed = b.changed || (
             SELECT jsonb_object_agg(c.key, a.version + 1)
               FROM (SELECT k AS key FROM jsonb_object_keys(a.named) k
                      WHERE (a.doc -> k) IS DISTINCT FROM (a.new_doc -> k)
                     UNION ALL SELECT 'description' WHERE a.new_description <> a.description
                     UNION ALL SELECT 'position' WHERE a.new_position <> a.position) c)
      FROM asked a
     WHERE b.id = a.id AND NOT a.conflict
       AND (a.new_doc <> a.doc OR a.new_description <> a.description OR a.new_position <> a.position)
    RETURNING b.id, b.version
  )
  SELECT a.id,
         CASE WHEN a.conflict THEN 'conflict' WHEN w.id IS NULL THEN 'same' ELSE 'changed' END,
         COALESCE(w.version, a.version)
    FROM asked a LEFT JOIN written w ON w.id = a.id;
END;
$$;

-- Several changes of one kind at one place, in the order given, with one lock of the sequence.
-- Internal, not callable by the runtime role.
CREATE FUNCTION app.append_changes(
  ws uuid, project uuid, type text, change_kind text, objects uuid[], versions integer[]
) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH head AS (
    INSERT INTO app.change_head AS h (workspace_id, last_seq)
    SELECT ws, cardinality(objects) WHERE cardinality(objects) > 0
    ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq + excluded.last_seq
    RETURNING last_seq - cardinality(objects) AS before
  )
  INSERT INTO app.change (workspace_id, seq, project_id, object_type, object_id, kind, version)
  SELECT ws, head.before + o.n, project, type, o.id, change_kind, o.version
    FROM head CROSS JOIN unnest(objects, versions) WITH ORDINALITY o(id, version, n)
$$;
REVOKE EXECUTE ON FUNCTION app.append_changes(uuid, uuid, text, text, uuid[], integer[]) FROM PUBLIC;

-- For recordChanges in src/lib/sync, with the checks of app.record_change.
CREATE FUNCTION app.record_changes(
  ws uuid, project uuid, type text, change_kind text, objects uuid[], versions integer[]
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_workspace_member(ws) THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM app.place p WHERE p.id = record_changes.project AND p.workspace_id <> ws) THEN
    RAISE EXCEPTION 'the place belongs to another workspace' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_changes(ws, project, type, change_kind, objects, versions);
END;
$$;

-- The values that name an account. Goes from the person fields to the entries through the index on
-- the document. A condition on the table would have the planner read all of its entries instead.
CREATE FUNCTION app.base_values_of_account(account uuid) RETURNS TABLE (entry_id uuid, field_id uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT e.id, f.id
    FROM app.base_field f
   CROSS JOIN LATERAL (
     SELECT b.id FROM app.base_entry b
      WHERE b.doc @> jsonb_build_object(f.id, account) OFFSET 0) e
   WHERE f.type = 'person'
$$;
REVOKE EXECUTE ON FUNCTION app.base_values_of_account(uuid) FROM PUBLIC;

-- A deleted account is in no value any more, like in the fields of tasks. Around the function as it
-- was: the entries are locked before the account, and the sequences of the workspaces come last.
ALTER FUNCTION app.delete_account(uuid) RENAME TO delete_account_outside_bases;
REVOKE EXECUTE ON FUNCTION app.delete_account_outside_bases(uuid) FROM PUBLIC;
CREATE FUNCTION app.delete_account(target uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  fields uuid[];
  entries uuid[];
  result jsonb;
BEGIN
  PERFORM app.begin_account_action();
  -- app.remove_account_base_defaults changes them.
  fields := ARRAY(
    SELECT f.id FROM app.base_field f
     WHERE f.type = 'person' AND f.default_value = to_jsonb(target)
     ORDER BY f.id FOR NO KEY UPDATE);
  entries := ARRAY(
    SELECT b.id FROM app.base_entry b
     WHERE b.id IN (SELECT v.entry_id FROM app.base_values_of_account(target) v)
     ORDER BY b.id FOR NO KEY UPDATE OF b);
  result := app.delete_account_outside_bases(target);
  IF result ->> 'status' <> 'deleted' THEN
    RETURN result;
  END IF;
  -- From the lock on the account on, no value can name it any more.
  IF EXISTS (SELECT 1 FROM app.base_values_of_account(target) v WHERE v.entry_id <> ALL (entries)) THEN
    RAISE EXCEPTION 'could not serialize the change of an account' USING ERRCODE = 'serialization_failure';
  END IF;
  WITH named AS (
    SELECT v.entry_id, array_agg(v.field_id::text) AS keys
      FROM app.base_values_of_account(target) v GROUP BY v.entry_id
  ), emptied AS (
    UPDATE app.base_entry b
       SET doc = b.doc - n.keys, version = b.version + 1, updated_at = now(),
           changed = b.changed || (SELECT jsonb_object_agg(k, b.version + 1) FROM unnest(n.keys) k)
      FROM named n WHERE b.id = n.entry_id
    RETURNING b.id
  )
  SELECT COALESCE(array_agg(m.id), '{}') INTO entries FROM emptied m;
  PERFORM app.append_changes(g.workspace_id, g.base_id, g.type, 'upsert', g.ids, g.versions)
     FROM (SELECT c.workspace_id, c.base_id, c.type,
                  array_agg(c.id ORDER BY c.id) AS ids, array_agg(c.version ORDER BY c.id) AS versions
             FROM (SELECT f.workspace_id, f.base_id, 'base_field' AS type, f.id, f.version
                     FROM app.base_field f WHERE f.id = ANY (fields)
                   UNION ALL
                   SELECT b.workspace_id, b.base_id, 'base_entry', b.id, b.version
                     FROM app.base_entry b WHERE b.id = ANY (entries)) c
            GROUP BY c.workspace_id, c.base_id, c.type
            ORDER BY c.workspace_id, c.base_id, c.type) g;
  RETURN result;
END;
$$;

-- Like the values of fields: no default for an account that is being deleted.
CREATE TRIGGER base_field_default_account BEFORE INSERT OR UPDATE OF default_value ON app.base_field
  FOR EACH ROW WHEN (NEW.type = 'person' AND NEW.default_value IS NOT NULL)
  EXECUTE FUNCTION app.check_account_open('default_value');

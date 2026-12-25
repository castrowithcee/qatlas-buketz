-- What the worker writes about the entries of a base locks from the outside in, like the deletion of a
-- workspace or base, see app.lock_places. Otherwise each could wait for the other: a change needs the
-- workspace to be recorded, and by then the entries and their rows of the search were locked already.

-- All as before, with the outer locks first.
CREATE OR REPLACE FUNCTION app.hold_base_conversion(f uuid, after_revision integer, after_id uuid, most integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  running app.base_conversion;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker converts values' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('base_conversion ' || f, 0)) THEN
    RETURN NULL;
  END IF;
  PERFORM app.lock_places(ARRAY(SELECT s.base_id FROM app.base_field_with_trash s WHERE s.id = f));
  PERFORM 1 FROM app.base b WHERE b.id = (SELECT s.base_id FROM app.base_field_with_trash s WHERE s.id = f) FOR SHARE;
  SELECT c.* INTO running FROM app.base_conversion c
    JOIN app.base_field_with_trash s ON s.id = c.field_id AND s.purge_started_at IS NULL WHERE c.field_id = f;
  IF NOT FOUND THEN
    RETURN '{}';
  END IF;
  RETURN jsonb_build_object(
    'from', running.from_type, 'to', (SELECT s.type FROM app.base_field_with_trash s WHERE s.id = f),
    'options', running.options, 'mayEmpty', running.may_empty - running.emptied, 'entries', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', h.id, 'revision', h.formula_revision, 'value', h.value)
                                ORDER BY h.formula_revision, h.id), '[]')
        FROM (SELECT e.id, e.formula_revision, e.doc -> f::text AS value FROM app.base_entry_with_trash e
               WHERE e.table_id = running.table_id AND (e.formula_revision, e.id) > (after_revision, after_id)
                 AND e.doc ? f::text AND (e.converted @> ARRAY[running.id]) IS NOT TRUE
               ORDER BY e.formula_revision, e.id LIMIT most FOR NO KEY UPDATE SKIP LOCKED) h));
END;
$$;

CREATE OR REPLACE FUNCTION app.record_base_conversion(f uuid, entries uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker converts values' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_places(ARRAY(SELECT s.base_id FROM app.base_field_with_trash s WHERE s.id = f));
  -- Nobody sees what is deleted.
  IF cardinality(entries) = 0 THEN
    PERFORM app.append_change(s.workspace_id, s.base_id, 'base_field', s.id, 'upsert', s.version, NULL)
       FROM app.base_field s JOIN app.base_table t ON t.id = s.table_id WHERE s.id = f;
  ELSE
    PERFORM app.append_changes(g.workspace_id, g.base_id, 'base_entry', 'upsert', g.ids, g.versions)
       FROM (SELECT e.workspace_id, e.base_id, array_agg(e.id ORDER BY e.id) AS ids,
                    array_agg(e.version ORDER BY e.id) AS versions
               FROM app.base_entry e JOIN app.base_table t ON t.id = e.table_id
              WHERE e.id = ANY (entries) GROUP BY e.workspace_id, e.base_id) g;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.end_base_conversion(f uuid, stuck boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  running app.base_conversion;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker converts values' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_places(ARRAY(SELECT s.base_id FROM app.base_field_with_trash s WHERE s.id = f));
  SELECT c.* INTO running FROM app.base_conversion c WHERE c.field_id = f;
  IF NOT FOUND THEN
    RETURN true;
  END IF;
  -- Before the next lock, because it takes its time: nobody writes the former type any more.
  IF EXISTS (SELECT 1 FROM app.base_entry_with_trash e
              WHERE e.table_id = running.table_id AND e.doc ? f::text AND (e.converted @> ARRAY[running.id]) IS NOT TRUE) THEN
    UPDATE app.base_conversion c SET blocked = true WHERE c.id = running.id AND stuck AND NOT c.blocked;
    IF FOUND THEN
      PERFORM app.record_base_conversion(f, '{}');
    END IF;
    RETURN false;
  END IF;
  PERFORM 1 FROM app.base b WHERE b.id = running.base_id FOR NO KEY UPDATE;
  UPDATE app.base_field_with_trash s SET conversion_id = NULL WHERE s.id = f AND s.conversion_id = running.id;
  DELETE FROM app.base_conversion c WHERE c.id = running.id;
  PERFORM app.queue_base_formulas(ARRAY(
    SELECT t.id FROM app.base_table t WHERE t.id = running.table_id AND t.formula_revision > 0));
  PERFORM app.record_base_conversion(f, '{}');
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION app.hold_pending_base_entries(t uuid, after_revision integer, after_id uuid, most integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  revision integer;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker calculates tables' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('base_calculation ' || t, 0)) THEN
    RETURN NULL;
  END IF;
  PERFORM app.lock_places(ARRAY(SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t));
  PERFORM 1 FROM app.base b WHERE b.id = (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t) FOR SHARE;
  -- That calculates as well, and the rest is queued when it ends.
  IF EXISTS (SELECT 1 FROM app.base_conversion c WHERE c.table_id = t AND NOT c.blocked) THEN
    RETURN NULL;
  END IF;
  revision := (SELECT bt.formula_revision FROM app.base_table bt WHERE bt.id = t);
  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', h.id, 'revision', h.formula_revision)
                              ORDER BY h.formula_revision, h.id), '[]')
      FROM (SELECT e.id, e.formula_revision FROM app.base_entry e
             WHERE e.table_id = t AND e.formula_revision < revision
               AND (e.formula_revision, e.id) > (after_revision, after_id)
             ORDER BY e.formula_revision, e.id LIMIT most FOR NO KEY UPDATE SKIP LOCKED) h);
END;
$$;

CREATE OR REPLACE FUNCTION app.tell_base_calculation(t uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker calculates tables' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_places(ARRAY(SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t));
  PERFORM app.append_change(bt.workspace_id, bt.base_id, 'base_table', bt.id, 'upsert', NULL, NULL)
     FROM app.base_table bt WHERE bt.id = t;
END;
$$;

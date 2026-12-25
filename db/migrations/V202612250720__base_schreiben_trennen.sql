-- Changing the entries of a base, parted into who may and how, as V202612250710 does for reading: the functions that the
-- app calls judge the right in the base and then have one of those do it that are named here, which the app cannot call.
-- For the entries of a base nothing changes.

-- What app.hold_base_table did behind its check. Internal.
CREATE FUNCTION app.hold_table_of_entries(t uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  needed uuid[];
  held uuid[] := '{}';
  is_open boolean;
BEGIN
  -- Again when a field with another side came while waiting.
  LOOP
    needed := place || ARRAY(
      SELECT l.target_base_id FROM app.base_link l WHERE l.table_id = t AND l.target_field_id IS NOT NULL
      UNION
      SELECT l.base_id FROM app.base_link l WHERE l.target_table_id = t AND l.target_field_id IS NOT NULL);
    EXIT WHEN needed <@ held;
    PERFORM 1 FROM app.base b WHERE b.id = ANY (needed) ORDER BY b.id FOR SHARE;
    held := needed;
  END LOOP;
  is_open := (SELECT b.archived_at IS NULL FROM app.base_table bt JOIN app.base b ON b.id = bt.base_id WHERE bt.id = t);
  IF is_open THEN
    IF COALESCE(current_setting('buketz.base_history', true), '') = '' THEN
      PERFORM app.line_of_base_operation(place, t, true, false);
    END IF;
    -- The table that the transaction writes in, see app.keep_base_history.
    PERFORM set_config('buketz.base_history', t::text, true);
  END IF;
  RETURN is_open;
END;
$$;

CREATE OR REPLACE FUNCTION app.hold_base_table(t uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.edit') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  RETURN app.hold_table_of_entries(t);
END;
$$;

-- What app.change_base_entries did behind its check, of entries that are held. Internal.
CREATE FUNCTION app.change_entries(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, refused_field uuid, current_version integer, written boolean)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  links record;
BEGIN
  IF cardinality(ids) <> (SELECT count(*) FROM app.base_entry_with_trash b WHERE b.table_id = t AND b.id = ANY (ids)) THEN
    RAISE EXCEPTION 'not an entry of the table, or one named twice' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.check_base_values(t, entries);
  links := app.write_base_links(t, (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', b.id, 'links', e.entry -> 'links') ORDER BY e.n), '[]')
      FROM jsonb_array_elements(entries) WITH ORDINALITY e(entry, n)
      JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid
     WHERE e.entry -> 'links' <> '{}' AND NOT app.base_entry_conflicts(b.version, b.changed, e.entry)));
  RETURN QUERY
  WITH asked AS MATERIALIZED (
    SELECT b.id, b.version, b.doc, b.position, e.entry -> 'values' AS named,
           CASE WHEN app.base_entry_conflicts(b.version, b.changed, e.entry) THEN 'conflict'
                ELSE links.refused #>> ARRAY[b.id::text, 'reason'] END AS refusal,
           jsonb_strip_nulls(b.doc || COALESCE(e.entry -> 'values', '{}')) AS new_doc,
           COALESCE((e.entry ->> 'position')::numeric, b.position) AS new_position
      FROM jsonb_array_elements(entries) e(entry)
      JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid
  ), difference AS (
    SELECT a.id, a.new_doc, a.new_position, l.keys, l.id AS linked_id,
           ARRAY(SELECT k FROM jsonb_object_keys(a.named) k WHERE (a.doc -> k) IS DISTINCT FROM (a.new_doc -> k)
                 UNION ALL SELECT 'position' WHERE a.new_position <> a.position) AS own_keys
      FROM (SELECT * FROM asked x WHERE x.refusal IS NULL
               AND (x.new_doc <> x.doc OR x.new_position <> x.position)) a
      FULL JOIN (SELECT x.id, array_agg(DISTINCT x.field::text) AS keys
                   FROM unnest(links.touched, links.touched_fields) x(id, field) GROUP BY x.id) l ON l.id = a.id
  ), changed_now AS (
    UPDATE app.base_entry b
       SET doc = COALESCE(d.new_doc, b.doc), position = COALESCE(d.new_position, b.position),
           version = b.version + 1, updated_at = now(), updated_by = app.acting_account(),
           changed = b.changed || (SELECT jsonb_object_agg(k, b.version + 1) FROM unnest(d.own_keys || d.keys) k)
      FROM difference d
     WHERE b.id = COALESCE(d.id, d.linked_id)
    RETURNING b.id, b.base_id, b.version
  )
  SELECT COALESCE(a.id, w.id), COALESCE(w.base_id, place),
         CASE WHEN a.id IS NULL THEN NULL
              ELSE COALESCE(a.refusal, CASE WHEN w.id IS NULL THEN 'same' ELSE 'changed' END) END,
         CASE WHEN a.refusal <> 'conflict' THEN (links.refused #>> ARRAY[a.id::text, 'field'])::uuid END,
         COALESCE(w.version, a.version), w.id IS NOT NULL
    FROM asked a FULL JOIN changed_now w ON w.id = a.id
  UNION ALL
  SELECT i.id, place, 'gone', NULL, 0, false FROM unnest(ids) i (id) WHERE i.id NOT IN (SELECT a.id FROM asked a);
END;
$$;

CREATE OR REPLACE FUNCTION app.change_base_entries(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, refused_field uuid, current_version integer, written boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Before the accounts, like app.delete_account.
  PERFORM app.hold_base_entries(t, entries);
  RETURN QUERY SELECT * FROM app.change_entries(t, entries);
END;
$$;

-- What app.mark_base_converted did behind its check. Internal.
CREATE FUNCTION app.mark_entries_converted(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.base_entry_with_trash e SET converted = app.with_base_conversion(t, e.converted, n.ids)
    FROM (SELECT (x.entry ->> 'id')::uuid AS id, array_agg(f.conversion_id) AS ids
            FROM jsonb_array_elements(entries) x (entry)
           CROSS JOIN LATERAL jsonb_array_elements_text(x.entry -> 'fields') k (id)
            JOIN app.base_field f ON f.id = k.id::uuid AND f.table_id = t AND f.conversion_id IS NOT NULL
           GROUP BY 1) n
   WHERE e.id = n.id AND e.table_id = t AND (e.converted @> n.ids) IS NOT TRUE;
  PERFORM app.queue_base_conversion(c.field_id) FROM app.base_conversion c WHERE c.table_id = t AND c.blocked;
END;
$$;

CREATE OR REPLACE FUNCTION app.mark_base_converted(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.edit') IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write entries of the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.mark_entries_converted(t, entries);
END;
$$;

-- As app.base_formula_sources, and what is in the base of reach counts as visible. Internal.
CREATE FUNCTION app.formula_sources_of_entries(entries uuid[], held boolean, reach app.base_reach) RETURNS SETOF jsonb
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  tab record;
  used uuid[];
  named jsonb;
  accounts uuid[];
  -- The running conversions by the field that they convert.
  conversions jsonb;
BEGIN
  FOR tab IN
    SELECT bt.id, bt.formula_revision, b.time_zone
      FROM app.base_table bt JOIN app.base b ON b.id = bt.base_id
     WHERE bt.id IN (SELECT e.table_id FROM app.base_entry e WHERE e.id = ANY (entries)) AND bt.formula_revision > 0
       AND (app.acting_account() IS NULL OR bt.base_id = (reach).base_id
            OR app.has_place_permission(bt.base_id, 'project.view'))
     ORDER BY bt.id
  LOOP
    used := ARRAY(SELECT DISTINCT u.used_field_id
                    FROM app.base_formula m JOIN app.base_formula_use u ON u.field_id = m.field_id
                   WHERE m.table_id = tab.id AND m.stored);
    conversions := (SELECT jsonb_object_agg(f.id, f.conversion_id) FROM app.base_field f
                     WHERE f.id = ANY (used) AND f.conversion_id IS NOT NULL);
    accounts := ARRAY(
      SELECT DISTINCT a.id
        FROM app.base_field f
        JOIN app.base_entry e ON e.table_id = tab.id AND e.id = ANY (entries)
       CROSS JOIN LATERAL (SELECT CASE f.type WHEN 'person' THEN (e.doc ->> f.id::text)::uuid
                                              WHEN 'created_by' THEN e.created_by ELSE e.updated_by END AS id) a
       WHERE f.id = ANY (used) AND f.type IN ('person', 'created_by', 'updated_by') AND a.id IS NOT NULL);
    IF held THEN
      PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (accounts) ORDER BY u.id FOR SHARE;
    END IF;
    named := (SELECT COALESCE(jsonb_object_agg(u.id, u.name), '{}') FROM app.auth_user u WHERE u.id = ANY (accounts));
    RETURN QUERY SELECT jsonb_build_object(
      'tableId', tab.id, 'revision', tab.formula_revision, 'timeZone', tab.time_zone, 'accounts', named,
      'fields', (SELECT COALESCE(jsonb_agg(f.field), '[]') FROM app.base_formula_fields(ARRAY[tab.id]) f (field)
                  WHERE (f.field ->> 'id')::uuid = ANY (used) OR (f.field #>> '{formula,stored}')::boolean),
      'options', (SELECT COALESCE(jsonb_object_agg(o.id, o.name), '{}') FROM app.base_field_option o
                   WHERE o.field_id = ANY (used)),
      'entries', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                           'id', e.id,
                           'values', (SELECT COALESCE(jsonb_object_agg(k.id, e.doc -> k.id), '{}')
                                        FROM unnest(used::text[]) k (id)
                                       WHERE e.doc ? k.id AND (conversions IS NULL OR NOT conversions ? k.id
                                         OR e.converted @> ARRAY[(conversions ->> k.id)::uuid])),
                           'createdAt', e.created_at, 'updatedAt', e.updated_at,
                           'createdBy', e.created_by, 'updatedBy', e.updated_by) ORDER BY e.id), '[]')
                    FROM app.base_entry e WHERE e.table_id = tab.id AND e.id = ANY (entries)),
      'pending', CASE WHEN conversions IS NOT NULL THEN (
        SELECT COALESCE(jsonb_object_agg(p.id, p.fields), '{}')
          FROM (SELECT e.id, jsonb_agg(k.key) AS fields
                  FROM app.base_entry e JOIN jsonb_each_text(conversions) k
                    ON e.doc ? k.key AND (e.converted @> ARRAY[k.value::uuid]) IS NOT TRUE
                 WHERE e.table_id = tab.id AND e.id = ANY (entries) GROUP BY e.id) p) END);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app.base_formula_sources(entries uuid[], held boolean) RETURNS SETOF jsonb
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.sources FROM app.formula_sources_of_entries(entries, held, NULL) s (sources)
$$;

-- What app.keep_base_results did behind its check. Internal.
CREATE FUNCTION app.keep_results_of_entries(t uuid, revision integer, results jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  current integer;
  written integer;
BEGIN
  SELECT bt.formula_revision INTO current FROM app.base_table bt WHERE bt.id = t;
  IF current IS DISTINCT FROM revision THEN
    RETURN 0;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(results) r(entry)
     CROSS JOIN LATERAL jsonb_each(r.entry -> 'values') v(field, value)
      LEFT JOIN app.base_formula m ON m.table_id = t AND m.stored AND m.field_id::text = v.field
      LEFT JOIN LATERAL (SELECT m.result ->> 'kind' = 'list' AS list,
                                CASE m.result ->> 'kind' WHEN 'list' THEN m.result -> 'of' ELSE m.result END AS item) k ON true
     WHERE (jsonb_typeof(v.value) = 'array') IS DISTINCT FROM k.list OR v.value = '[]'
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(
                                   CASE jsonb_typeof(v.value) WHEN 'array' THEN v.value ELSE jsonb_build_array(v.value) END) i(value)
                    WHERE (jsonb_typeof(i.value) = CASE k.item ->> 'kind' WHEN 'number' THEN 'number'
                                                     WHEN 'boolean' THEN 'boolean' ELSE 'string' END
                           AND (k.item ->> 'kind' <> 'date' OR (i.value #>> '{}') ~ CASE WHEN (k.item ->> 'time')::boolean
                             THEN '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
                             ELSE '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' END)) IS NOT TRUE)) THEN
    RAISE EXCEPTION 'a result does not fit the formulas of the table' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE app.base_entry b
     SET doc = (b.doc - ARRAY(SELECT f.id::text FROM app.base_field f WHERE f.table_id = t AND f.type = 'formula'))
               || (r.entry -> 'values'),
         formula_errors = NULLIF(r.entry -> 'errors', 'null'), formula_revision = revision
    FROM jsonb_array_elements(results) r(entry)
   WHERE b.id = (r.entry ->> 'id')::uuid AND b.table_id = t AND b.formula_revision < revision;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END;
$$;

CREATE OR REPLACE FUNCTION app.keep_base_results(t uuid, revision integer, results jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL
     AND app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RAISE EXCEPTION 'the account does not see the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN app.keep_results_of_entries(t, revision, results);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.hold_table_of_entries(uuid), app.change_entries(uuid, jsonb),
  app.mark_entries_converted(uuid, jsonb), app.formula_sources_of_entries(uuid[], boolean, app.base_reach),
  app.keep_results_of_entries(uuid, integer, jsonb) FROM PUBLIC;

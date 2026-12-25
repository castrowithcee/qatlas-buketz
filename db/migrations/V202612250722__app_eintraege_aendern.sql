-- Writes an entry through an app. The server first asks what there is to check the new values against, then writes them,
-- and at last keeps what the formulas of the entry come to, all in one transaction. Each of these judges for itself.

-- Holds the entry for the acting account, if the page or the view in the block shows it and the account may edit there,
-- else tells why not: not_found, or forbidden for one that only reads. Until the end of the transaction nobody takes the
-- access, publishes or deletes the app, archives the base or changes its fields. Internal.
CREATE FUNCTION app.hold_entry_of_app(
  of_app uuid, of_page text, of_block text, of_entry uuid, OUT refused text, OUT s app.app_source
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  x    record;
  held uuid[];
BEGIN
  -- Judged before the locks, so that nobody holds what is not there for them, and again behind them.
  LOOP
    SELECT a.* INTO x FROM app.app_access(of_app) a;
    s := app.app_source(x.app_id, x.account_id, x.grants, x.manages, of_page, of_block, true);
    IF s.table_id IS NULL OR s.chart IS NOT NULL THEN
      refused := 'not_found';
    ELSIF x.level <> 'edit' THEN
      refused := 'forbidden';
    ELSIF NOT EXISTS (
      SELECT 1 FROM app.page_of_entries(s.table_id, jsonb_build_object(
        'filters', s.filters, 'fields', '[]'::jsonb, 'limit', 1, 'entry', of_entry), s.reach)) THEN
      refused := 'not_found';
    END IF;
    EXIT WHEN refused IS NOT NULL OR x.grants <@ held;
    PERFORM app.hold_table_of_entries(s.table_id);
    -- Whoever publishes holds the draft.
    PERFORM 1 FROM app.base_app_draft d WHERE d.id = x.app_id FOR SHARE;
    PERFORM 1 FROM app.base_entry e WHERE e.id = of_entry FOR NO KEY UPDATE;
    -- In the order in which the end of a group or of a membership takes them.
    PERFORM 1 FROM app.account_group_member m
      WHERE m.user_id = x.account_id
        AND m.group_id IN (SELECT g.group_id FROM app.base_app_access g WHERE g.id = ANY (x.grants))
      ORDER BY m.group_id FOR SHARE;
    PERFORM 1 FROM app.base_app_access g WHERE g.id = ANY (x.grants) ORDER BY g.id FOR SHARE;
    held := x.grants;
  END LOOP;
END;
$$;

-- Whether the person can be chosen in the field: a member of the workspace whom an entry that is shown here already
-- names there. Internal.
CREATE FUNCTION app.app_offers_person(s app.app_source, field text, person jsonb) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
           SELECT 1 FROM app.workspace_member m JOIN app.base b ON b.workspace_id = m.workspace_id
            WHERE b.id = (s.reach).base_id AND m.user_id::text = person #>> '{}')
     AND EXISTS (
           SELECT 1 FROM app.page_of_entries(s.table_id, jsonb_build_object(
             'filters', s.filters || jsonb_build_array(jsonb_build_object('match', 'all', 'conditions', jsonb_build_array(
               jsonb_build_object('field', field, 'op', 'eq', 'values', jsonb_build_array(person))))),
             'fields', '[]'::jsonb, 'limit', 1), s.reach))
$$;
REVOKE EXECUTE ON FUNCTION app.hold_entry_of_app(uuid, text, text, uuid),
  app.app_offers_person(app.app_source, text, jsonb) FROM PUBLIC;

-- Holds the entry and tells the server what new values are checked against, all of it about the fields alone that the
-- account changes here: { fields, options, doc, pending, told }, with options by field those that can be chosen, doc as
-- the entry has it, pending the fields whose value there is still to be converted, and told as in app.app_entries. Else
-- { refused }. Without a block it is the entry of the page.
CREATE FUNCTION app.hold_app_entry(of_app uuid, of_page text, of_block text, of_entry uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held record;
  s    app.app_source;
BEGIN
  SELECT h.* INTO held FROM app.hold_entry_of_app(of_app, of_page, of_block, of_entry) h;
  IF held.refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', held.refused);
  END IF;
  s := held.s;
  s.shown := s.editable;
  RETURN (
    SELECT jsonb_build_object(
             'fields', COALESCE(f.fields, '[]'), 'options', COALESCE(f.options, '{}'), 'doc', COALESCE(f.doc, '{}'),
             'pending', COALESCE(f.pending, '[]'), 'told', v.told)
      FROM app.base_entry e
     CROSS JOIN LATERAL app.app_entry_values(s, ARRAY[e.id]) v
     CROSS JOIN LATERAL (
       SELECT jsonb_agg(jsonb_build_object('id', b.id, 'type', b.type, 'required', b.required,
                                           'conversionId', b.conversion_id)) AS fields,
              jsonb_object_agg(b.id, ARRAY(SELECT o.id FROM app.base_field_option o WHERE o.field_id = b.id AND o.active))
                FILTER (WHERE b.type IN ('single_select', 'multi_select')) AS options,
              jsonb_object_agg(b.id, e.doc -> b.id::text) FILTER (WHERE e.doc ? b.id::text) AS doc,
              jsonb_agg(b.id) FILTER (
                WHERE e.doc ? b.id::text AND b.conversion_id IS NOT NULL
                  AND (e.converted @> ARRAY[b.conversion_id]) IS NOT TRUE) AS pending
         FROM app.base_field b WHERE b.table_id = s.table_id AND b.id::text = ANY (s.editable)) f
     WHERE e.id = of_entry);
END;
$$;

-- Writes checked values by field, null for an empty one, as app.change_base_entries does. { workspaceId, baseId,
-- version, written } as told there, with sources as app.base_formula_sources tells them for what was written, or
-- { refused } as above, or for a person who cannot be chosen { refused: person, field }. Nothing of it but that field is
-- for whoever uses the app.
CREATE FUNCTION app.change_app_entry(of_app uuid, of_page text, of_block text, of_entry uuid, new_values jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held      record;
  s         app.app_source;
  before    app.base_entry;
  person    text;
  converted uuid[];
  outcome   record;
BEGIN
  SELECT h.* INTO held FROM app.hold_entry_of_app(of_app, of_page, of_block, of_entry) h;
  IF held.refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', held.refused);
  END IF;
  s := held.s;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(new_values) k (id) WHERE k.id <> ALL (s.editable)) THEN
    RAISE EXCEPTION 'not a field that the account changes here' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT e.* INTO before FROM app.base_entry e WHERE e.id = of_entry;
  person := (
    SELECT v.key FROM jsonb_each(new_values) v JOIN app.base_field f ON f.id::text = v.key AND f.type = 'person'
     WHERE v.value <> 'null' AND v.value IS DISTINCT FROM before.doc -> v.key AND v.value <> to_jsonb(app.acting_account())
       AND NOT app.app_offers_person(s, v.key, v.value) LIMIT 1);
  IF person IS NOT NULL THEN
    RETURN jsonb_build_object('refused', 'person', 'field', person);
  END IF;
  SELECT c.* INTO outcome FROM app.change_entries(s.table_id, jsonb_build_array(
    jsonb_build_object('id', of_entry, 'version', before.version, 'values', new_values))) c;
  converted := ARRAY(SELECT f.id FROM app.base_field f
                      WHERE f.table_id = s.table_id AND new_values ? f.id::text AND f.conversion_id IS NOT NULL);
  IF cardinality(converted) > 0 THEN
    PERFORM app.mark_entries_converted(s.table_id, jsonb_build_array(
      jsonb_build_object('id', of_entry, 'fields', converted)));
  END IF;
  RETURN jsonb_build_object(
    'workspaceId', before.workspace_id, 'baseId', before.base_id, 'version', outcome.current_version,
    'written', outcome.written, 'sources', CASE WHEN outcome.written THEN (
      SELECT jsonb_agg(x.sources) FROM app.formula_sources_of_entries(ARRAY[of_entry], true, s.reach) x (sources)) END);
END;
$$;

-- Keeps results as app.keep_base_results, of an entry that this very transaction has changed through the app.
CREATE FUNCTION app.keep_app_results(of_app uuid, t uuid, revision integer, results jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(results) r (entry)
      LEFT JOIN app.app_access(of_app) x ON x.level = 'edit'
      -- Only app.change_app_entry writes there for somebody who does not see the base, and now() is when this began.
      LEFT JOIN app.base_entry e ON e.id = (r.entry ->> 'id')::uuid AND e.table_id = t AND e.base_id = x.base_id
                                AND e.updated_at = now() AND e.updated_by = x.account_id
     WHERE e.id IS NULL) THEN
    RAISE EXCEPTION 'not an entry that was changed through the app' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN app.keep_results_of_entries(t, revision, results);
END;
$$;

-- A change through an app holds the membership and the access of the group before it takes the head of the changes. The
-- end of a role takes that head, so whoever deletes a group waits for these two first.
CREATE OR REPLACE FUNCTION app.end_group_roles() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id) THEN
    PERFORM app.lock_group(OLD.id);
    PERFORM app.lock_behind_group(OLD.id, NULL);
    PERFORM 1 FROM app.account_group_member m WHERE m.group_id = OLD.id ORDER BY m.user_id FOR UPDATE;
    PERFORM 1 FROM app.base_app_access a WHERE a.group_id = OLD.id ORDER BY a.id FOR UPDATE;
    DELETE FROM app.place_group WHERE group_id = OLD.id;
  END IF;
  RETURN OLD;
END;
$$;

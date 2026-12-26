-- A button on a page of an app that shows no entries. The version names the one that it acts on, which stays unknown to
-- whoever uses the app: neither the open app nor a press tells of it.

-- As before, and also of a button on a page of kind free: it is there as long as its entry is one of the table of its rule.
CREATE OR REPLACE FUNCTION app.shown_version(
  used app.base_app_version, grants uuid[], manages boolean, edits boolean, fixed text[]
) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  READ_ONLY CONSTANT text[] := '{created_at,updated_at,created_by,updated_by,lookup,formula,button}';
  -- What is not there to be changed through an app, besides fixed.
  KEPT CONSTANT text[] := READ_ONLY || '{link,file}'::text[];
  FRAME CONSTANT text[] := '{id,type,x,y,w,h,background}';
  tables jsonb;
  page jsonb;
  block jsonb;
  view jsonb;
  -- Of the table that is looked at: of the page, or of a view or form in it.
  of_table text;
  fields jsonb;
  inner_fields jsonb;
  field jsonb;
  listed text[];
  named text[] := '{}';
  changed text[] := '{}';
  shown jsonb;
  blocks jsonb;
  pages jsonb := '[]';
BEGIN
  IF (used.document ->> 'version') IS DISTINCT FROM '1' THEN
    RETURN NULL;
  END IF;
  tables := app.app_tables(used.base_id, ARRAY(
    SELECT DISTINCT (t.id #>> '{}')::uuid FROM (
      SELECT jsonb_path_query(used.document, '$.pages[*].tableId')
      UNION ALL SELECT jsonb_path_query(used.document, '$.pages[*].blocks[*].tableId')
      UNION ALL SELECT jsonb_path_query(used.views, '$.*.tableId')) t (id)));

  FOR page IN SELECT p.value FROM jsonb_array_elements(used.document -> 'pages') WITH ORDINALITY p ORDER BY p.ordinality LOOP
    CONTINUE WHEN NOT app.app_part_seen(page, grants, manages);
    fields := NULL;
    IF page ->> 'kind' = 'list' THEN
      fields := tables -> (page ->> 'tableId');
      CONTINUE WHEN fields IS NULL
        OR page ? 'own' AND app.app_own_holds(used.base_id, (page ->> 'tableId')::uuid, page -> 'own') IS NOT TRUE;
    END IF;
    blocks := '[]';

    FOR block IN SELECT b.value FROM jsonb_array_elements(page -> 'blocks') WITH ORDINALITY b ORDER BY b.ordinality LOOP
      CONTINUE WHEN NOT app.app_part_seen(block, grants, manages);
      shown := (SELECT jsonb_object_agg(k.name, block -> k.name) FROM unnest(FRAME) k (name) WHERE block ? k.name);
      CASE block ->> 'type'
        WHEN 'text' THEN
          shown := shown || jsonb_build_object('text', block -> 'text', 'heading', block -> 'heading');
        WHEN 'field', 'linked' THEN
          field := fields -> (block ->> 'fieldId');
          CONTINUE WHEN (field ->> 'type' <> 'button' AND (block ->> 'type' = 'field' OR field ->> 'type' = 'link')) IS NOT TRUE;
          named := named || (block ->> 'fieldId');
          shown := shown || jsonb_build_object('fieldId', block -> 'fieldId', 'large', block -> 'large',
            'editable', CASE WHEN edits AND block -> 'editable' = 'true' AND field ->> 'type' <> ALL (KEPT)
                               AND block ->> 'fieldId' <> ALL (fixed) THEN true END);
          IF shown -> 'editable' = 'true' THEN
            changed := changed || (block ->> 'fieldId');
          END IF;
        WHEN 'button' THEN
          CONTINUE WHEN NOT EXISTS (
            SELECT 1 FROM app.automation r
              JOIN app.base_field f ON f.table_id = r.table_id AND f.id::text = r.trigger_field AND f.type = 'button'
             WHERE r.place_id = used.base_id AND r.trigger_type = 'entry.button_pressed' AND r.id::text = block ->> 'ruleId'
               AND CASE page ->> 'kind' WHEN 'list' THEN r.table_id::text = page ->> 'tableId' AND NOT block ? 'entryId'
                     ELSE EXISTS (SELECT 1 FROM app.base_entry e
                                   WHERE e.id = (block ->> 'entryId')::uuid AND e.table_id = r.table_id) END);
          shown := shown || jsonb_build_object('label', block -> 'label');
        WHEN 'form' THEN
          of_table := block ->> 'tableId';
          inner_fields := tables -> of_table;
          CONTINUE WHEN inner_fields IS NULL
            OR block ? 'presets' AND app.app_presets_hold(inner_fields, block -> 'presets') IS NOT TRUE;
          shown := shown || (
            SELECT jsonb_build_object('title', block -> 'title', 'thanks', block -> 'thanks', 'fields', jsonb_agg(
                     jsonb_build_object('fieldId', f.item -> 'fieldId',
                       'required', CASE WHEN d.required AND d.default_value IS NULL THEN 'true' ELSE f.item -> 'required' END,
                       'name', COALESCE(f.item ->> 'label', d.name), 'type', d.type, 'multiple', l.multiple,
                       'format', CASE WHEN d.number_format IN ('currency', 'percent')
                                   THEN jsonb_build_object('kind', d.number_format, 'currency', d.currency) END,
                       'options', CASE WHEN d.type IN ('single_select', 'multi_select') THEN (
                         SELECT COALESCE(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'color', o.color)
                                                   ORDER BY o.position, o.id), '[]')
                           FROM app.base_field_option o WHERE o.field_id = d.id AND o.active) END) ORDER BY f.n))
              FROM jsonb_array_elements(block -> 'fields') WITH ORDINALITY f (item, n)
              JOIN app.base_field d ON d.table_id = of_table::uuid AND d.id = (f.item ->> 'fieldId')::uuid
              LEFT JOIN app.app_form_links(ROW(used.base_id, used.names, NULL)::app.base_reach, of_table::uuid) l
                ON l.field_id = d.id
             WHERE d.type <> ALL (READ_ONLY || 'file'::text) AND (d.type <> 'link' OR l.field_id IS NOT NULL));
          CONTINUE WHEN jsonb_typeof(shown -> 'fields') = 'null';
          shown := shown || jsonb_build_object('closed', (
            SELECT true FROM app.base_field d
             WHERE d.table_id = of_table::uuid AND d.required AND d.default_value IS NULL
               AND NOT jsonb_path_exists(shown, '$.fields[*] ? (@.fieldId == $id)', jsonb_build_object('id', d.id))
               AND NOT jsonb_path_exists(block, '$.presets[*] ? (@.fieldId == $id)', jsonb_build_object('id', d.id)) LIMIT 1));
        WHEN 'view' THEN
          view := used.views -> (block ->> 'viewId');
          of_table := view ->> 'tableId';
          inner_fields := tables -> of_table;
          view := app.app_view(view, inner_fields);
          CONTINUE WHEN view IS NULL OR inner_fields IS NULL
            OR block ? 'own' AND app.app_own_holds(used.base_id, of_table::uuid, block -> 'own') IS NOT TRUE
            OR app.app_filter_holds(used.base_id, of_table::uuid, inner_fields, view #> '{options,filter}') IS NOT TRUE
            OR app.app_filter_holds(used.base_id, of_table::uuid, inner_fields, block -> 'filter') IS NOT TRUE;
          listed := app.app_view_fields(view, inner_fields);
          named := named || listed;
          shown := shown || jsonb_build_object('name', view -> 'name', 'presentation', view -> 'presentation',
            'options', app.app_view_options(view, inner_fields, listed)
              -- It leads to no entries.
              || CASE view ->> 'presentation' WHEN 'chart'
                   THEN jsonb_build_object('fields', '[]'::jsonb, 'chart', view #> '{options,chart}') ELSE '{}' END,
            'editable', (SELECT jsonb_agg(e.id ORDER BY e.n)
                           FROM jsonb_array_elements_text(block -> 'editable') WITH ORDINALITY e (id, n)
                          WHERE edits AND view ->> 'presentation' <> 'chart' AND e.id = ANY (listed)
                            AND inner_fields -> e.id ->> 'type' <> ALL (KEPT) AND e.id <> ALL (fixed)));
          IF jsonb_typeof(shown -> 'editable') = 'array' THEN
            changed := changed || ARRAY(SELECT jsonb_array_elements_text(shown -> 'editable'));
          END IF;
        ELSE
          CONTINUE;
      END CASE;
      blocks := blocks || jsonb_build_array(jsonb_strip_nulls(shown));
    END LOOP;

    shown := jsonb_build_object('id', page -> 'id', 'kind', page -> 'kind', 'name', page -> 'name',
                                'symbol', page -> 'symbol', 'blocks', blocks);
    IF fields -> (page ->> 'subtitleFieldId') ->> 'type' <> 'button' THEN
      named := named || (page ->> 'subtitleFieldId');
      shown := shown || jsonb_build_object('subtitleFieldId', page -> 'subtitleFieldId');
    END IF;
    pages := pages || jsonb_build_array(jsonb_strip_nulls(shown));
  END LOOP;

  RETURN jsonb_build_object('pages', pages, 'fields', (
    SELECT COALESCE(jsonb_object_agg(f.key, jsonb_build_object('name', f.value -> 'name', 'type', f.value -> 'type')
             || CASE WHEN f.key = ANY (changed) AND f.value ->> 'type' IN ('single_select', 'multi_select')
                  THEN jsonb_build_object('options', (
                    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'color', o.color)
                                              ORDER BY o.position, o.id), '[]')
                      FROM app.base_field_option o WHERE o.field_id = f.key::uuid AND o.active)) ELSE '{}' END), '{}')
      FROM jsonb_each(tables) t CROSS JOIN LATERAL jsonb_each(t.value) f WHERE f.key = ANY (named)));
END;
$$;

-- As before, of a button for the chosen entry alone. Internal.
CREATE OR REPLACE FUNCTION app.app_button_rule(of_app uuid, of_page text, of_block text) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (b.block ->> 'ruleId')::uuid
    FROM app.app_access(of_app) x
   CROSS JOIN LATERAL app.app_block(x.app_id, x.grants, x.manages, of_page, of_block, 'button') b
   WHERE b.shown IS NOT NULL AND NOT b.block ? 'entryId'
$$;

-- What a button that names its entry sets off, no row when these grants do not show it. Internal.
CREATE FUNCTION app.app_page_button(of_app uuid, grants uuid[], manages boolean, of_page text, of_block text)
  RETURNS TABLE (rule uuid, entry uuid)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (b.block ->> 'ruleId')::uuid, (b.block ->> 'entryId')::uuid
    FROM app.app_block(of_app, grants, manages, of_page, of_block, 'button') b
   WHERE b.shown IS NOT NULL AND b.block ? 'entryId'
$$;
REVOKE EXECUTE ON FUNCTION app.app_page_button(uuid, uuid[], boolean, text, text) FROM PUBLIC;

-- As app.press_app_button, for the entry that the button names.
CREATE FUNCTION app.press_app_page_button(of_app uuid, of_page text, of_block text)
  RETURNS TABLE (outcome text, run uuid, status text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  x          record;
  b          record;
  held       uuid[];
  held_entry uuid;
  denied     text;
  reason     text;
BEGIN
  -- Judged before the locks, so that nobody holds what is not there for them, and again behind them.
  LOOP
    SELECT a.* INTO x FROM app.app_access(of_app) a;
    SELECT p.* INTO b FROM app.app_page_button(x.app_id, x.grants, x.manages, of_page, of_block) p;
    denied := CASE WHEN b.rule IS NULL THEN 'not_found' WHEN x.level <> 'edit' THEN 'forbidden' END;
    EXIT WHEN denied IS NOT NULL OR (x.grants <@ held AND b.entry = held_entry);
    BEGIN
      PERFORM app.hold_table_of_entries((SELECT e.table_id FROM app.base_entry e WHERE e.id = b.entry));
    EXCEPTION WHEN check_violation OR insufficient_privilege THEN
      GET STACKED DIAGNOSTICS reason = CONSTRAINT_NAME;
      IF reason NOT IN ('base_locked', 'base_restricted') THEN
        RAISE;
      END IF;
      denied := 'forbidden';
      EXIT;
    END;
    -- The same as app.hold_entry_of_app holds, in its order.
    PERFORM 1 FROM app.base_app_draft d WHERE d.id = x.app_id FOR SHARE;
    PERFORM 1 FROM app.base_entry e WHERE e.id = b.entry FOR NO KEY UPDATE;
    PERFORM 1 FROM app.account_group_member m
      WHERE m.user_id = x.account_id
        AND m.group_id IN (SELECT g.group_id FROM app.base_app_access g WHERE g.id = ANY (x.grants))
      ORDER BY m.group_id FOR SHARE;
    PERFORM 1 FROM app.base_app_access g WHERE g.id = ANY (x.grants) ORDER BY g.id FOR SHARE;
    held := x.grants;
    held_entry := b.entry;
  END LOOP;
  IF denied IS NOT NULL THEN
    RETURN QUERY SELECT denied, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT p.* FROM app.press_rule(b.rule, b.entry) p;
END;
$$;

-- As app.app_button_run, for the entry that the button names. That one is gone is only told as not_possible.
CREATE FUNCTION app.app_page_button_run(of_app uuid, of_page text, of_block text, run uuid)
  RETURNS TABLE (status text, reason text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.status,
         CASE WHEN w.status = 'waiting' THEN NULL
              WHEN w.status = 'done' THEN CASE WHEN w.reason IS NOT NULL THEN 'nothing_to_do' END
              ELSE 'not_possible' END
    FROM app.app_access(of_app) x
   CROSS JOIN LATERAL app.app_page_button(x.app_id, x.grants, x.manages, of_page, of_block) b
    JOIN app.automation_run w ON w.id = run AND w.automation_id = b.rule AND w.object_id = b.entry
                             AND x.account_id = ANY (w.pressers)
   WHERE x.level = 'edit'
$$;

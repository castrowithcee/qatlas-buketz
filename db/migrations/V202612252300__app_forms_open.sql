-- Forms in an app: an open app tells what each field of a form takes, and whether the form can be sent at all.

-- As before, and also of the tables that links in forms lead to. What is published already keeps the names that it has:
-- a link is in its forms only once it is published again, after whoever does that was told what it lets read.
CREATE OR REPLACE FUNCTION app.app_entry_names(of_base uuid, document jsonb, views jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE shown (id) AS (
    SELECT (f.id #>> '{}')::uuid FROM (
      SELECT jsonb_path_query(document, '$.pages[*].subtitleFieldId')
      UNION ALL SELECT jsonb_path_query(document, '$.pages[*].blocks[*] ? (@.type == "field" || @.type == "linked").fieldId')
      UNION ALL SELECT jsonb_path_query(document, '$.pages[*].blocks[*] ? (@.type == "form").fields[*].fieldId')
      UNION ALL SELECT jsonb_path_query(views, '$.*.options.fields[*]')
      UNION ALL SELECT jsonb_path_query(views, '$.* ? (@.presentation == "chart").options.group.fieldId')
      UNION ALL SELECT jsonb_path_query(views, '$.* ? (@.presentation == "chart").options.chart.secondGroup.fieldId')) f (id)
    UNION
    SELECT u.used_field_id FROM shown s JOIN app.base_formula_use u ON u.field_id = s.id
  )
  SELECT COALESCE(jsonb_object_agg(t.id, n.id), '{}')
    FROM app.base_table t
   CROSS JOIN LATERAL (
     SELECT f.id FROM app.base_field f WHERE f.table_id = t.id ORDER BY f.position, f.id LIMIT 1) n
   WHERE t.base_id = of_base AND t.id IN (
     SELECT (x.id #>> '{}')::uuid FROM (
       SELECT jsonb_path_query(document, '$.pages[*].tableId')
       UNION ALL SELECT jsonb_path_query(views, '$.*.tableId')) x (id)
     UNION ALL
     SELECT l.target_table_id FROM shown s JOIN app.base_link l ON l.field_id = s.id
     UNION ALL
     SELECT l.table_id FROM shown s JOIN app.base_link l ON l.target_field_id = s.id)
$$;

-- The links of the table that a form can fill in: to entries of the same base, whose names the version fixes. A link in
-- a form lets its readers look for these names. Internal.
CREATE FUNCTION app.app_form_links(reach app.base_reach, t uuid) RETURNS SETOF app.base_link_end
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT e.* FROM app.base_link_ends(t, reach) e
   WHERE e.link_id IS NOT NULL AND e.visible AND e.other_kind = 'entry' AND e.other_base_id = (reach).base_id
     AND (reach).names ? e.other_table_id::text
$$;
REVOKE EXECUTE ON FUNCTION app.app_form_links(app.base_reach, uuid) FROM PUBLIC;

-- As before, and of a form also what its fields take: options, format and whether a link takes several. A field that the
-- table demands is required in the form, too. closed: the table demands one that the form neither asks for nor presets,
-- so nothing can be sent. Files and links that a form cannot fill in are left out.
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
          CONTINUE WHEN page ->> 'kind' <> 'list' OR NOT EXISTS (
            SELECT 1 FROM app.automation r
             WHERE r.place_id = used.base_id AND r.trigger_type = 'entry.button_pressed'
               AND r.id::text = block ->> 'ruleId' AND r.table_id::text = page ->> 'tableId'
               AND fields -> r.trigger_field ->> 'type' = 'button');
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


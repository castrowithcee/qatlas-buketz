-- Options of select fields can have an icon of the symbol library besides their color.
ALTER TABLE app.field_option ADD COLUMN icon text CHECK (icon ~ '^[a-z0-9-]{1,60}$');
ALTER TABLE app.base_field_option ADD COLUMN icon text CHECK (icon ~ '^[a-z0-9-]{1,60}$');
GRANT UPDATE (icon) ON app.base_field_option TO buketz_app;

-- As before, and with the icon of an option.
CREATE OR REPLACE FUNCTION app.app_value(value jsonb, type text, options text) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF jsonb_typeof(value) = 'array' THEN
    RETURN (SELECT jsonb_agg(t.told ORDER BY i.n)
              FROM jsonb_array_elements(value) WITH ORDINALITY i (item, n)
             CROSS JOIN LATERAL (SELECT app.app_value(i.item, type, options) AS told) t WHERE t.told IS NOT NULL);
  END IF;
  RETURN CASE
    WHEN type IN ('single_select', 'multi_select') THEN (
      SELECT jsonb_strip_nulls(jsonb_build_object('id', o.id, 'name', o.name, 'color', o.color, 'icon', o.icon)) FROM app.base_field_option o
       WHERE o.field_id = options::uuid AND o.id::text = value #>> '{}')
    WHEN type IN ('person', 'created_by', 'updated_by') THEN (
      SELECT jsonb_build_object('id', u.id, 'name', u.name) FROM app.auth_user u WHERE u.id = (value #>> '{}')::uuid)
    WHEN type IN ('created_at', 'updated_at') THEN
      to_jsonb(to_char((value #>> '{}')::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    ELSE NULLIF(value, 'null') END;
END;
$$;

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
  FRAME CONSTANT text[] := '{id,type,x,y,w,h,background,fill,textColor}';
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
          shown := shown || jsonb_build_object('label', block -> 'label', 'color', block -> 'color');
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
                         SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', o.id, 'name', o.name, 'color', o.color, 'icon', o.icon))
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
                    SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', o.id, 'name', o.name, 'color', o.color, 'icon', o.icon))
                                              ORDER BY o.position, o.id), '[]')
                      FROM app.base_field_option o WHERE o.field_id = f.key::uuid AND o.active)) ELSE '{}' END), '{}')
      FROM jsonb_each(tables) t CROSS JOIN LATERAL jsonb_each(t.value) f WHERE f.key = ANY (named)));
END;
$$;

-- As before, and that an icon changed, as for the color.
CREATE OR REPLACE FUNCTION app.audit_field_options() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone    jsonb := '[]';
  added   jsonb := '[]';
  field   app.field_definition;
  before  jsonb;
  after   jsonb;
  colored boolean;
  signed  boolean;
BEGIN
  IF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(o)), '[]') INTO gone FROM old_options o;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(n)), '[]') INTO added FROM new_options n;
  END IF;
  FOR field IN
    SELECT d.* FROM app.field_definition d
     WHERE d.id IN (SELECT (e ->> 'definition_id')::uuid FROM jsonb_array_elements(gone || added) e)
     ORDER BY d.id
  LOOP
    CONTINUE WHEN field.project_id IS NOT NULL AND app.place_is_new(field.project_id);
    WITH changed AS (
      SELECT g.name AS old_name, g.active AS was_active, a.name AS new_name, a.active AS is_active
        FROM (SELECT * FROM jsonb_to_recordset(gone) AS r (id uuid, definition_id uuid, name text, active boolean)
               WHERE r.definition_id = field.id) g
        FULL JOIN (SELECT * FROM jsonb_to_recordset(added) AS r (id uuid, definition_id uuid, name text, active boolean)
                    WHERE r.definition_id = field.id) a ON a.id = g.id
       WHERE (g.name, g.active) IS DISTINCT FROM (a.name, a.active)
    )
    SELECT jsonb_build_object(
             'options', COALESCE(jsonb_agg(old_name ORDER BY old_name) FILTER (WHERE was_active), '[]'),
             'inactiveOptions', COALESCE(jsonb_agg(old_name ORDER BY old_name) FILTER (WHERE NOT was_active), '[]')),
           jsonb_build_object(
             'options', COALESCE(jsonb_agg(new_name ORDER BY new_name) FILTER (WHERE is_active), '[]'),
             'inactiveOptions', COALESCE(jsonb_agg(new_name ORDER BY new_name) FILTER (WHERE NOT is_active), '[]'))
      INTO before, after FROM changed;
    colored := EXISTS (
      SELECT 1 FROM jsonb_array_elements(gone) g JOIN jsonb_array_elements(added) a ON a ->> 'id' = g ->> 'id'
       WHERE (a ->> 'definition_id')::uuid = field.id AND a ->> 'color' <> g ->> 'color');
    signed := EXISTS (
      SELECT 1 FROM jsonb_array_elements(gone) g JOIN jsonb_array_elements(added) a ON a ->> 'id' = g ->> 'id'
       WHERE (a ->> 'definition_id')::uuid = field.id AND a ->> 'icon' IS DISTINCT FROM g ->> 'icon');
    CONTINUE WHEN before = after AND NOT colored AND NOT signed;
    PERFORM app.write_audit('settings', 'field', false, NULL,
      ARRAY[ROW(field.workspace_id, CASE WHEN field.project_id IS NOT NULL THEN ARRAY[field.project_id] END, field.id,
        NULL, field.name, NULL, NULL)::app.audit_object],
      app.audit_part(before, after),
      app.audit_part(after, before) || CASE WHEN colored THEN '{"optionColor": "changed"}'::jsonb ELSE '{}' END
        || CASE WHEN signed THEN '{"optionIcon": "changed"}'::jsonb ELSE '{}' END);
  END LOOP;
  RETURN NULL;
END;
$$;
DROP TRIGGER field_option_audit_added ON app.field_option;
DROP TRIGGER field_option_audit_changed ON app.field_option;
DROP TRIGGER field_option_audit_removed ON app.field_option;
CREATE TRIGGER field_option_audit_added AFTER INSERT ON app.field_option REFERENCING NEW TABLE AS new_options
  FOR EACH STATEMENT WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_field_options('name', 'color', 'icon', 'active');
CREATE TRIGGER field_option_audit_changed AFTER UPDATE ON app.field_option
  REFERENCING OLD TABLE AS old_options NEW TABLE AS new_options
  FOR EACH STATEMENT WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_field_options('name', 'color', 'icon', 'active');
CREATE TRIGGER field_option_audit_removed AFTER DELETE ON app.field_option REFERENCING OLD TABLE AS old_options
  FOR EACH STATEMENT WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_field_options('name', 'color', 'icon', 'active');

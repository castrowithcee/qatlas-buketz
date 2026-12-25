-- The entries that an app shows, for whoever uses it. Which app, page and block it is comes from outside, all else from
-- the version in use: the table, the fields, the conditions of view and block, whose entries they are and the order.
-- A call only narrows that down, by fields that are shown. What is refused, held back, deleted, taken away or was never
-- there has the same answer, which is none.

-- Whether every link that a formula reads leads to entries of these bases, also those of the formulas it reads that are
-- only calculated when they are read, too. Tasks, projects and pages are seen one by one, so that a result would tell
-- of those that are not. Internal.
CREATE FUNCTION app.app_formula_leads(formula uuid, bases uuid[]) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE used (id) AS (
    SELECT u.used_field_id FROM app.base_formula_use u WHERE u.field_id = formula
    UNION
    SELECT u.used_field_id
      FROM used x JOIN app.base_formula m ON m.field_id = x.id AND NOT m.stored
      JOIN app.base_formula_use u ON u.field_id = m.field_id
  )
  SELECT NOT EXISTS (
    SELECT 1 FROM used x JOIN app.base_field f ON f.id = x.id
     WHERE f.type IN ('link', 'lookup') AND NOT EXISTS (
       SELECT 1 FROM app.base_link l
        WHERE COALESCE(f.link_field_id, f.id) IN (l.field_id, l.target_field_id) AND l.target_kind = 'entry'
          AND CASE COALESCE(f.link_field_id, f.id) WHEN l.field_id THEN l.target_base_id ELSE l.base_id END = ANY (bases)))
$$;

-- As before, and compared is null as well for what is told and never compared: files, and formulas that are only
-- calculated when they are read. Of these the ones whose value can be told are live.
CREATE OR REPLACE FUNCTION app.app_tables(of_base uuid, tables uuid[]) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH seen AS MATERIALIZED (
    SELECT of_base AS id UNION SELECT app.places_with_permission('project.view')
  ), links AS (
    SELECT l.field_id AS id, l.target_base_id AS leads_to FROM app.base_link l WHERE l.table_id = ANY (tables)
    UNION ALL
    SELECT l.target_field_id, l.base_id FROM app.base_link l
     WHERE l.target_table_id = ANY (tables) AND l.target_field_id IS NOT NULL
  )
  SELECT COALESCE(jsonb_object_agg(t.id, (
    SELECT COALESCE(jsonb_object_agg(f.id, jsonb_build_object(
             'name', f.name, 'type', f.type, 'compared', c.type, 'list', c.list, 'options', c.options, 'live', x.live)), '{}')
      FROM app.base_field f
      LEFT JOIN app.base_lookup k ON k.field_id = f.id
      LEFT JOIN app.base_field d ON d.id = k.target_field_id AND NOT d.lacks
      LEFT JOIN app.base_formula m ON m.field_id = COALESCE(d.id, f.id) AND m.bases <@ ARRAY(SELECT s.id FROM seen s)
     CROSS JOIN LATERAL (
       SELECT f.type IN ('link', 'lookup') AND NOT EXISTS (
         SELECT 1 FROM links l JOIN seen s ON s.id = l.leads_to WHERE l.id = COALESCE(f.link_field_id, f.id)) AS hidden,
              COALESCE(d.type, f.type) = 'formula' AS calculated,
              CASE WHEN f.type = 'formula' AND NOT f.lacks AND m.result IS NOT NULL AND NOT m.stored
                   THEN app.app_formula_leads(f.id, ARRAY(SELECT s.id FROM seen s)) ELSE false END AS live) x
     CROSS JOIN LATERAL (
       SELECT CASE
                WHEN f.lacks OR x.hidden OR f.type IN ('button', 'file') OR f.type = 'formula' AND NOT m.stored THEN NULL
                WHEN k.aggregation = 'count' THEN 'number'
                WHEN x.calculated THEN app.base_formula_type(
                  CASE m.result ->> 'kind' WHEN 'list' THEN m.result -> 'of' ELSE m.result END)
                WHEN f.type <> 'lookup' THEN f.type
                WHEN d.type NOT IN ('link', 'lookup', 'file') THEN d.type END AS type,
              f.type = 'file' OR k.aggregation IS NOT DISTINCT FROM 'list'
                OR x.calculated AND m.result ->> 'kind' = 'list' IS TRUE AS list,
              COALESCE(d.id, f.id) AS options) c
     WHERE f.table_id = t.id)), '{}')
    FROM app.base_table t WHERE t.base_id = of_base AND t.id = ANY (tables)
$$;

-- As before, and also of the tables that charts are divided by links to, and of those that shown formulas read links to.
CREATE OR REPLACE FUNCTION app.app_entry_names(of_base uuid, document jsonb, views jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE shown (id) AS (
    SELECT (f.id #>> '{}')::uuid FROM (
      SELECT jsonb_path_query(document, '$.pages[*].subtitleFieldId')
      UNION ALL SELECT jsonb_path_query(document, '$.pages[*].blocks[*] ? (@.type == "field" || @.type == "linked").fieldId')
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
-- What is published already keeps the names that it has.
UPDATE app.base_app_version v SET names = app.app_entry_names(v.base_id, v.document, v.views) || v.names;

-- Whether values of the field are not what they will be soon: still to be converted, or a formula that is calculated
-- again. field is one from app.app_tables. Internal.
CREATE FUNCTION app.app_field_waits(field jsonb) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.base_field f JOIN app.base_table t ON t.id = f.table_id
     WHERE f.id = (field ->> 'options')::uuid
       AND (f.conversion_id IS NOT NULL
         -- The lowest of all, which the index gives at once.
         OR f.type = 'formula' AND (SELECT e.formula_revision FROM app.base_entry e
                                     WHERE e.table_id = t.id ORDER BY e.formula_revision LIMIT 1) < t.formula_revision))
$$;

-- As before, and while values that a condition asks for are still to come it does not hold, because it would find more
-- without them, nor when what a link leads to is gone. Not strict for the conditions of a call: whether an option or an
-- account is known would tell of what is not shown.
DROP FUNCTION app.app_filter_holds(uuid, uuid, jsonb, jsonb);
CREATE FUNCTION app.app_filter_holds(of_base uuid, of_table uuid, fields jsonb, filter jsonb, strict boolean DEFAULT true)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1
      FROM jsonb_array_elements(filter -> 'conditions') p (part)
     CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN p.part ? 'conditions' THEN p.part -> 'conditions' ELSE jsonb_build_array(p.part) END) c (condition)
     CROSS JOIN LATERAL (
       SELECT fields -> (c.condition ->> 'fieldId') AS field, c.condition ->> 'comparison' AS op,
              c.condition -> 'values' AS given) x
     CROSS JOIN LATERAL (SELECT x.field ->> 'compared' AS type, (x.field -> 'list')::boolean AS list) f
     WHERE (f.type IS NOT NULL AND jsonb_typeof(x.given) = 'array' AND jsonb_array_length(x.given) > 0
        AND CASE WHEN x.op IN ('eq', 'ne') THEN true
                 WHEN f.list THEN false
                 WHEN x.op = 'contains' THEN f.type IN ('text', 'long_text', 'url', 'email')
                 WHEN x.op IN ('lt', 'lte', 'gt', 'gte') THEN f.type IN ('number', 'date', 'created_at', 'updated_at')
            END) IS NOT TRUE
        OR strict AND app.app_field_waits(x.field)
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(CASE jsonb_typeof(x.given) WHEN 'array' THEN x.given ELSE '[]' END) v (item)
           CROSS JOIN LATERAL (SELECT v.item #>> '{}' AS text, jsonb_typeof(v.item) AS kind) i
           WHERE CASE
             WHEN i.kind = 'null' THEN x.op IN ('eq', 'ne')
             WHEN f.type = 'number' THEN i.kind = 'number'
             WHEN f.type = 'checkbox' THEN i.kind = 'boolean'
             WHEN i.kind <> 'string' THEN false
             WHEN f.type IN ('text', 'long_text', 'url', 'email') THEN x.op <> 'contains' OR btrim(i.text) <> ''
             WHEN f.type = 'date' THEN i.text ~ '^\d{4}-\d{2}-\d{2}$' AND pg_input_is_valid(i.text, 'date')
             WHEN f.type IN ('created_at', 'updated_at') THEN
               i.text ~ '^\d{4}-\d{2}-\d{2}($|T)' AND pg_input_is_valid(i.text, 'timestamptz')
             WHEN f.type IN ('single_select', 'multi_select') THEN NOT strict AND pg_input_is_valid(i.text, 'uuid') OR EXISTS (
               SELECT 1 FROM app.base_field_option o
                WHERE o.field_id = (x.field ->> 'options')::uuid AND o.id::text = lower(i.text))
             WHEN f.type IN ('person', 'created_by', 'updated_by') THEN
               i.text = 'ich' OR CASE WHEN strict
                 THEN app.app_knows_person(of_base, of_table, c.condition ->> 'fieldId', x.field ->> 'type', i.text)
                 ELSE pg_input_is_valid(i.text, 'uuid') END
             WHEN f.type = 'link' THEN CASE WHEN pg_input_is_valid(i.text, 'uuid')
                                         THEN NOT strict OR EXISTS (SELECT 1 FROM app.base_entry e WHERE e.id = i.text::uuid) END
             ELSE false END IS NOT TRUE))
$$;

-- Whether somebody with these grants sees the page or block. Internal.
CREATE FUNCTION app.app_part_seen(part jsonb, grants uuid[], manages boolean) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT part IS NOT NULL AND (manages OR NOT part ? 'visibleTo' OR part -> 'visibleTo' ?| grants::text[])
$$;

-- The copy of a view as it is shown, null for none that is shown here. A chart shows the fields that it draws alone,
-- as chartQuery in src/lib/bases/view-options.ts puts them, whatever its copy lists, and without one of them it would
-- tell another number. Internal.
CREATE FUNCTION app.app_view(view jsonb, fields jsonb) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  chart  jsonb := COALESCE(view #> '{options,chart}', '{"kind": "column", "value": {"summary": "count"}}');
  groups jsonb;
  second jsonb;
BEGIN
  IF view ->> 'presentation' IN ('table', 'list', 'gallery', 'board') THEN
    RETURN view;
  END IF;
  IF (view ->> 'presentation' = 'chart' AND chart #>> '{value,summary}' IN ('count', 'sum', 'average')) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  IF chart ->> 'kind' <> 'number' AND jsonb_typeof(view #> '{options,group}') = 'object' THEN
    groups := view #> '{options,group}';
    IF chart ->> 'kind' <> 'ring' THEN
      second := chart -> 'secondGroup';
    END IF;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (VALUES (groups, true), (second, true),
                   (CASE WHEN chart #>> '{value,summary}' <> 'count' THEN chart -> 'value' END, false)) d (drawn, divides)
     CROSS JOIN LATERAL (SELECT fields -> (d.drawn ->> 'fieldId') AS field) x
     CROSS JOIN LATERAL (SELECT x.field ->> 'compared' AS type) f
     WHERE d.drawn IS NOT NULL
       AND (NOT (x.field -> 'list')::boolean AND CASE WHEN d.divides
              THEN f.type <> 'long_text'
                AND (d.drawn ->> 'interval' IS NULL OR f.type IN ('date', 'created_at', 'updated_at'))
              ELSE f.type = 'number' END) IS NOT TRUE) THEN
    RETURN NULL;
  END IF;
  RETURN view || jsonb_build_object('options', jsonb_build_object(
    'filter', view #> '{options,filter}', 'group', groups,
    'fields', to_jsonb(array_remove(
      ARRAY[groups ->> 'fieldId', second ->> 'fieldId', chart #>> '{value,fieldId}'], NULL)),
    'chart', jsonb_build_object('kind', chart -> 'kind', 'value', chart -> 'value', 'secondGroup', second)));
END;
$$;

-- As app.shown_app, of a version that is given: that one needs all of it, whoever reads entries a page or block alone.
CREATE FUNCTION app.shown_version(used app.base_app_version, grants uuid[], manages boolean, edits boolean) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  READ_ONLY CONSTANT text[] := '{created_at,updated_at,created_by,updated_by,lookup,formula,button}';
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
            'editable', CASE WHEN edits AND block -> 'editable' = 'true' AND field ->> 'type' <> ALL (READ_ONLY) THEN true END);
        WHEN 'button' THEN
          CONTINUE WHEN page ->> 'kind' <> 'list' OR NOT EXISTS (
            SELECT 1 FROM app.automation r
             WHERE r.place_id = used.base_id AND r.trigger_type = 'entry.button_pressed'
               AND r.id::text = block ->> 'ruleId' AND r.table_id::text = page ->> 'tableId'
               AND fields -> r.trigger_field ->> 'type' = 'button');
          shown := shown || jsonb_build_object('label', block -> 'label');
        WHEN 'form' THEN
          inner_fields := tables -> (block ->> 'tableId');
          CONTINUE WHEN inner_fields IS NULL
            OR block ? 'presets' AND app.app_presets_hold(inner_fields, block -> 'presets') IS NOT TRUE;
          shown := shown || (
            SELECT jsonb_build_object('title', block -> 'title', 'thanks', block -> 'thanks', 'fields', jsonb_agg(
                     jsonb_build_object('fieldId', f.item -> 'fieldId', 'required', f.item -> 'required',
                       'name', COALESCE(f.item -> 'label', x.field -> 'name'), 'type', x.field -> 'type') ORDER BY f.n))
              FROM jsonb_array_elements(block -> 'fields') WITH ORDINALITY f (item, n)
             CROSS JOIN LATERAL (SELECT inner_fields -> (f.item ->> 'fieldId') AS field) x
             WHERE x.field ->> 'type' <> ALL (READ_ONLY));
          CONTINUE WHEN jsonb_typeof(shown -> 'fields') = 'null';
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
                            AND inner_fields -> e.id ->> 'type' <> ALL (READ_ONLY)));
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
    SELECT COALESCE(jsonb_object_agg(f.key, jsonb_build_object('name', f.value -> 'name', 'type', f.value -> 'type')), '{}')
      FROM jsonb_each(tables) t CROSS JOIN LATERAL jsonb_each(t.value) f WHERE f.key = ANY (named)));
END;
$$;

CREATE OR REPLACE FUNCTION app.shown_app(of_app uuid, grants uuid[], manages boolean, edits boolean) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.shown_version(v, grants, manages, edits) FROM app.base_app_version v
   WHERE v.app_id = of_app ORDER BY v.number DESC LIMIT 1
$$;

-- What a page of kind list or a view shows of which entries.
CREATE TYPE app.app_source AS (
  table_id     uuid,
  reach        app.base_reach,
  -- Of the table, from app.app_tables.
  fields       jsonb,
  -- Those whose values are told, by id.
  shown        text[],
  -- Whose value is the name, null without one. Not in shown unless it is shown besides.
  name_field   text,
  -- Of a view alone, about the fields in shown.
  options      jsonb,
  presentation text,
  -- What a chart draws besides the group in options.
  chart        jsonb,
  -- As app.base_filter_conditions takes them.
  filters      jsonb
);

-- Whether the values of a field are told. field is one from app.app_tables. Internal.
CREATE FUNCTION app.app_reads(id text, field jsonb) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN field ->> 'compared' IS NOT NULL OR field ->> 'type' = 'file' OR (field -> 'live')::boolean THEN true
    -- Tasks, projects and pages: what of them is seen, each of these tells for itself.
    WHEN field ->> 'type' = 'link' THEN EXISTS (
      SELECT 1 FROM app.base_link l WHERE l.field_id::text = id AND l.target_kind <> 'entry')
    ELSE false END
$$;

-- The entries of the table that belong to the account, found by the indexes on documents and links. Nobody without an
-- account has any, and there are none by a way that app.app_own_holds has not judged to lead to a person. Internal.
CREATE FUNCTION app.app_own_entries(of_table uuid, own jsonb, account uuid) RETURNS uuid[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  -- How many there are differs much from one account to the next.
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  l        app.base_link;
  outgoing boolean;
  there    uuid;
  theirs   uuid[];
BEGIN
  IF account IS NULL THEN
    RETURN '{}';
  END IF;
  IF jsonb_array_length(own) = 1 THEN
    RETURN ARRAY(SELECT e.id FROM app.base_entry e
                  WHERE e.table_id = of_table AND e.doc @> jsonb_build_object(own ->> 0, account));
  END IF;
  SELECT x.* INTO l FROM app.base_link x WHERE own ->> 0 IN (x.field_id::text, x.target_field_id::text);
  outgoing := l.field_id::text = own ->> 0;
  there := CASE WHEN outgoing THEN l.target_table_id ELSE l.table_id END;
  theirs := ARRAY(SELECT e.id FROM app.base_entry e
                   WHERE e.table_id = there AND e.doc @> jsonb_build_object(own ->> 1, account));
  IF outgoing THEN
    RETURN ARRAY(SELECT DISTINCT k.entry_id FROM app.base_entry_link k
                  WHERE k.field_id = l.field_id AND k.target_entry_id = ANY (theirs));
  END IF;
  RETURN ARRAY(SELECT DISTINCT k.target_entry_id FROM app.base_entry_link k
                WHERE k.field_id = l.field_id AND k.entry_id = ANY (theirs));
END;
$$;

-- One condition as app.base_filter_sql takes it, for the account that "ich" stands for. Options and accounts are kept
-- in small letters, and an empty text is no value. Internal.
CREATE FUNCTION app.app_condition(condition jsonb, fields jsonb, account uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('field', condition -> 'fieldId', 'op', condition -> 'comparison', 'values', (
    SELECT COALESCE(jsonb_agg(CASE
             WHEN jsonb_typeof(v.item) <> 'string' THEN v.item
             WHEN f.type IN ('person', 'created_by', 'updated_by') THEN to_jsonb(
               CASE v.item #>> '{}' WHEN 'ich' THEN COALESCE(account, '00000000-0000-0000-0000-000000000000')::text
                                    ELSE lower(v.item #>> '{}') END)
             WHEN f.type IN ('single_select', 'multi_select') THEN to_jsonb(lower(v.item #>> '{}'))
             WHEN f.type IN ('text', 'long_text', 'url', 'email') AND btrim(v.item #>> '{}', E' \t\r\n') = '' THEN 'null'
             WHEN f.type IN ('url', 'email') THEN to_jsonb(btrim(v.item #>> '{}', E' \t\r\n'))
             ELSE v.item END ORDER BY v.n), '[]')
      FROM jsonb_array_elements(condition -> 'values') WITH ORDINALITY v (item, n)
     CROSS JOIN (SELECT fields -> (condition ->> 'fieldId') ->> 'compared' AS type) f))
$$;

-- The same for a whole filter as views, blocks and calls have it, nothing for none. Internal.
CREATE FUNCTION app.app_filter(filter jsonb, fields jsonb, account uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('match', COALESCE(filter -> 'match', '"all"'), 'conditions', COALESCE(jsonb_agg(
           CASE WHEN p.part ? 'conditions'
                THEN jsonb_build_object('match', p.part -> 'match', 'conditions', (
                  SELECT COALESCE(jsonb_agg(app.app_condition(c.condition, fields, account) ORDER BY c.n), '[]')
                    FROM jsonb_array_elements(p.part -> 'conditions') WITH ORDINALITY c (condition, n)))
                ELSE app.app_condition(p.part, fields, account) END ORDER BY p.n), '[]'))
    FROM jsonb_array_elements(filter -> 'conditions') WITH ORDINALITY p (part, n)
$$;

-- What the page of kind list, or the view in the block, shows to somebody with these grants: whole for all that the
-- blocks tell of the one entry that is chosen, else what the list has of each. Null when there is none for them. The
-- account counts for its own entries and for what lies outside of the base, not for whether there is something to see:
-- how somebody comes to the app is settled before. Internal.
CREATE FUNCTION app.app_source(
  of_app uuid, account uuid, grants uuid[], manages boolean, of_page text, of_block text, whole boolean
) RETURNS app.app_source
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  used   app.base_app_version;
  page   jsonb;
  block  jsonb;
  view   jsonb;
  judged jsonb;
  own    jsonb;
  named  text[];
  s      app.app_source;
BEGIN
  SELECT v.* INTO used FROM app.base_app_version v WHERE v.app_id = of_app ORDER BY v.number DESC LIMIT 1;
  page := jsonb_path_query_first(used.document, '$.pages[*] ? (@.id == $id)', jsonb_build_object('id', of_page));
  -- Before anything else is read, so that what is held back takes no longer than what is not there.
  IF NOT app.app_part_seen(page, grants, manages) THEN
    RETURN NULL;
  END IF;
  IF of_block IS NULL THEN
    IF (page ->> 'kind' = 'list') IS NOT TRUE THEN
      RETURN NULL;
    END IF;
    page := page || jsonb_build_object(
      'blocks', jsonb_path_query_array(page, '$.blocks[*] ? (@.type == "field" || @.type == "linked")'));
    used.views := '{}';
    own := page -> 'own';
  ELSE
    block := jsonb_path_query_first(page, '$.blocks[*] ? (@.type == "view" && @.id == $id)',
                                    jsonb_build_object('id', of_block));
    IF NOT app.app_part_seen(block, grants, manages) THEN
      RETURN NULL;
    END IF;
    view := used.views -> (block ->> 'viewId');
    IF view IS NULL THEN
      RETURN NULL;
    END IF;
    page := page || jsonb_build_object('blocks', jsonb_build_array(block));
    used.views := jsonb_build_object(block ->> 'viewId', view);
    own := block -> 'own';
  END IF;
  -- The same judgement as in app.open_app, so that nothing is read that the app does not open.
  used.document := used.document || jsonb_build_object('pages', jsonb_build_array(page));
  judged := app.shown_version(used, grants, manages, false) #> '{pages,0}';
  IF judged IS NULL OR of_block IS NOT NULL AND judged #> '{blocks,0}' IS NULL THEN
    RETURN NULL;
  END IF;

  s.table_id := COALESCE(view, page) ->> 'tableId';
  s.fields := app.app_tables(used.base_id, ARRAY[s.table_id]) -> s.table_id::text;
  view := app.app_view(view, s.fields);
  s.reach := ROW(used.base_id, used.names, CASE WHEN own IS NOT NULL THEN
    -- Never all of them where it should be the own ones.
    COALESCE(app.app_own_entries(s.table_id, own, account), '{}') END)::app.base_reach;
  named := CASE WHEN view IS NOT NULL THEN app.app_view_fields(view, s.fields)
                ELSE ARRAY(SELECT page ->> 'subtitleFieldId'
                           UNION ALL
                           SELECT b.block ->> 'fieldId' FROM jsonb_array_elements(judged -> 'blocks') b (block)
                            WHERE whole) END;
  s.shown := ARRAY(SELECT n.id FROM unnest(named) WITH ORDINALITY n (id, n)
                    WHERE app.app_reads(n.id, s.fields -> n.id) GROUP BY n.id ORDER BY min(n.n));
  s.name_field := app.base_name_field(s.reach, s.table_id);
  IF s.fields -> s.name_field IS NULL OR view IS NOT NULL AND s.name_field <> ALL (s.shown) THEN
    s.name_field := NULL;
  END IF;
  s.filters := '[]';
  IF view IS NOT NULL THEN
    s.presentation := view ->> 'presentation';
    s.options := app.app_view_options(view, s.fields, s.shown);
    s.chart := CASE s.presentation WHEN 'chart' THEN view #> '{options,chart}' END;
    s.filters := jsonb_build_array(app.app_filter(view #> '{options,filter}', s.fields, account),
                                   app.app_filter(block -> 'filter', s.fields, account));
  END IF;
  RETURN s;
END;
$$;

-- What is wrong with what a call asks for besides, null when nothing is. A field that is not shown and one that does
-- not exist are the same here: only the shown ones are ever looked at. Internal.
CREATE FUNCTION app.app_refusal(s app.app_source, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('part', r.part, 'field', r.field, 'reason', r.reason) FROM (
    SELECT 1 AS place, c.n, 'filter' AS part, c.condition ->> 'fieldId' AS field,
           CASE WHEN (c.condition ->> 'fieldId' = ANY (s.shown)) IS NOT TRUE THEN 'unknown'
                WHEN app.app_filter_holds((s.reach).base_id, s.table_id, s.fields, jsonb_build_object(
                       'conditions', jsonb_build_array(c.condition)), false) IS NOT TRUE THEN 'unfit' END AS reason
      FROM (SELECT i.condition, row_number() OVER (ORDER BY p.n, i.n) AS n
              FROM jsonb_array_elements(request #> '{filter,conditions}') WITH ORDINALITY p (part, n)
             CROSS JOIN LATERAL jsonb_array_elements(
               CASE WHEN p.part ? 'conditions' THEN p.part -> 'conditions' ELSE jsonb_build_array(p.part) END)
               WITH ORDINALITY i (condition, n)) c
    UNION ALL
    SELECT 2, b.n, 'sort', b.by ->> 'fieldId',
           CASE WHEN b.by ->> 'fieldId' = 'name' THEN CASE WHEN s.name_field IS NULL THEN 'unknown' END
                WHEN (b.by ->> 'fieldId' = ANY (s.shown)) IS NOT TRUE THEN 'unknown'
                WHEN s.fields -> (b.by ->> 'fieldId') ->> 'compared' IS NULL
                  OR (s.fields -> (b.by ->> 'fieldId') -> 'list')::boolean THEN 'unfit' END
      FROM jsonb_array_elements(request -> 'sort') WITH ORDINALITY b (by, n)) r
   WHERE r.reason IS NOT NULL ORDER BY r.place, r.n LIMIT 1
$$;

-- All filters that hold for a call together: those of view and block, its own and its words in the shown texts, the
-- name included. Null when there is no text to find them in. Internal.
CREATE FUNCTION app.app_filters(s app.app_source, account uuid, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.filters
      || CASE WHEN request ? 'filter'
              THEN jsonb_build_array(app.app_filter(request -> 'filter', s.fields, account)) ELSE '[]' END
      || CASE WHEN request ? 'q' THEN (
           SELECT jsonb_build_array(jsonb_build_object('match', 'any', 'conditions', jsonb_agg(
                    jsonb_build_object('field', t.id, 'op', 'contains', 'values', jsonb_build_array(request -> 'q')))))
             FROM (SELECT DISTINCT n.id FROM unnest(s.shown || s.name_field) n (id)
                    WHERE s.fields -> n.id ->> 'compared' IN ('text', 'long_text', 'url', 'email')
                      AND NOT (s.fields -> n.id -> 'list')::boolean) t
           HAVING count(*) > 0) ELSE '[]' END
$$;

-- A value as it is told: of an option its name and color, of an account its name, a time as ISO 8601 in UTC, and all
-- others as they are. What an id leads to no more is left out. Internal.
CREATE FUNCTION app.app_value(value jsonb, type text, options text) RETURNS jsonb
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
      SELECT jsonb_build_object('id', o.id, 'name', o.name, 'color', o.color) FROM app.base_field_option o
       WHERE o.field_id = options::uuid AND o.id::text = value #>> '{}')
    WHEN type IN ('person', 'created_by', 'updated_by') THEN (
      SELECT jsonb_build_object('id', u.id, 'name', u.name) FROM app.auth_user u WHERE u.id = (value #>> '{}')::uuid)
    WHEN type IN ('created_at', 'updated_at') THEN
      to_jsonb(to_char((value #>> '{}')::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    ELSE NULLIF(value, 'null') END;
END;
$$;

-- The file in the version that everybody sees who sees the place, none if it lies elsewhere than in the base, is for one
-- person alone, in the trash or not released by the virus scan. Without a search_path of its own, so that PostgreSQL can
-- make it part of the statement. Internal.
CREATE FUNCTION app.app_file(of_base uuid, file uuid)
  RETURNS TABLE (id uuid, name text, content_type text, size bigint, sha256 text, storage_key text)
  LANGUAGE sql STABLE
AS $$
  SELECT f.id, v.name, v.content_type, v.size, v.sha256, v.storage_key
    FROM app.file f
    JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version AND v.scan_state IN ('clean', 'unscanned')
   WHERE f.id = file AND f.place_id = of_base AND f.only_for IS NULL AND f.deleted_at IS NULL
$$;

-- What the entries have in the shown fields, by field, and in the one that names them as text. The caller has made sure
-- that all of them are shown. An empty value is missing, and so are one that is still to be converted or calculated and
-- links to what the account does not see: nothing tells how many. What a formula comes to that is only calculated when
-- it is read is missing as well, whoever asks calculates it. Internal.
CREATE FUNCTION app.app_entry_values(s app.app_source, entries uuid[])
  RETURNS TABLE (entry_id uuid, name text, told jsonb)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH f AS MATERIALIZED (
    SELECT b.id, b.type, b.conversion_id, s.fields -> b.id::text ->> 'compared' AS compared,
           s.fields -> b.id::text ->> 'options' AS options
      FROM app.base_field b WHERE b.table_id = s.table_id AND b.id::text = ANY (s.shown || s.name_field)
  ), found AS (
    SELECT e.id AS entry_id, f.id AS field_id, app.app_value(CASE
             WHEN f.type = 'created_at' THEN to_jsonb(e.created_at)
             WHEN f.type = 'updated_at' THEN to_jsonb(e.updated_at)
             WHEN f.type = 'created_by' THEN to_jsonb(e.created_by)
             WHEN f.type = 'updated_by' THEN to_jsonb(e.updated_by)
             WHEN f.type = 'formula' AND e.formula_revision < t.formula_revision THEN NULL
             WHEN f.conversion_id IS NULL OR e.converted @> ARRAY[f.conversion_id] THEN e.doc -> f.id::text END,
             f.compared, f.options) AS value
      FROM app.base_entry e JOIN app.base_table t ON t.id = e.table_id CROSS JOIN f
     WHERE e.id = ANY (entries) AND e.table_id = s.table_id AND f.compared IS NOT NULL AND f.type NOT IN ('link', 'lookup')
    UNION ALL
    SELECT l.entry_id, l.field_id, app.app_value(l.value, f.compared, f.options)
      FROM app.lookups_of_entries(s.table_id, entries, ARRAY(SELECT f.id FROM f WHERE f.type = 'lookup'), 100, s.reach) l
      JOIN f ON f.id = l.field_id
    UNION ALL
    SELECT l.entry_id, l.field_id, (
             SELECT jsonb_agg(n.link #>> '{name}' ORDER BY n.n)
               FROM jsonb_array_elements(l.named) WITH ORDINALITY n (link, n) WHERE n.link #>> '{name}' IS NOT NULL)
      FROM app.links_of_entries(s.table_id, entries, ARRAY(SELECT f.id FROM f WHERE f.type = 'link'), 100, s.reach) l
    UNION ALL
    SELECT r.entry_id, r.field_id, jsonb_agg(jsonb_build_object(
             'id', v.id, 'name', v.name, 'contentType', v.content_type, 'size', v.size) ORDER BY r.position, r.file_id)
      FROM app.base_entry_file r CROSS JOIN LATERAL app.app_file((s.reach).base_id, r.file_id) v
     WHERE r.entry_id = ANY (entries) AND r.field_id IN (SELECT f.id FROM f WHERE f.type = 'file')
     GROUP BY r.entry_id, r.field_id
  )
  SELECT e.id, v.name, COALESCE(v.told, '{}')
    FROM unnest(entries) e (id)
    LEFT JOIN (
      SELECT v.entry_id, jsonb_object_agg(v.field_id, v.value) FILTER (WHERE v.field_id::text = ANY (s.shown)) AS told,
             min(CASE jsonb_typeof(v.value) WHEN 'object' THEN v.value ->> 'name' ELSE v.value #>> '{}' END)
               FILTER (WHERE v.field_id::text = s.name_field) AS name
        FROM found v WHERE v.value IS NOT NULL GROUP BY v.entry_id) v ON v.entry_id = e.id
$$;

-- A page of the entries: { entries: [{ id, name, values }], next, live }, with next as after for the page behind it and
-- the shown formulas in live that are still to be calculated, see app.app_formulas. The request has a limit, and may
-- have filter and sort as a view does, q and after. A sort by "name" goes by the name. With entry in it that one alone,
-- with all that the page tells of it, by the same query for whichever id. A request that asks for what is not there
-- gives { refused }, null stands for nothing to see at all. Internal.
CREATE FUNCTION app.read_app_entries(
  of_app uuid, account uuid, grants uuid[], manages boolean, of_page text, of_block text, request jsonb
) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s       CONSTANT app.app_source := app.app_source(of_app, account, grants, manages, of_page, of_block, request ? 'entry');
  most    CONSTANT integer := LEAST((request ->> 'limit')::integer, 100);
  refused jsonb;
  filters jsonb;
  sorted  jsonb;
  found   jsonb;
BEGIN
  IF s.table_id IS NULL OR s.chart IS NOT NULL OR request ? 'entry' AND of_block IS NOT NULL THEN
    RETURN NULL;
  END IF;
  refused := app.app_refusal(s, request);
  -- With the types, so that no key is read as what it is not.
  sorted := (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                      'field', f.id, 'direction', CASE WHEN (b.by -> 'descending')::boolean THEN 'desc' ELSE 'asc' END,
                      'type', s.fields -> f.id ->> 'compared') ORDER BY b.n), '[]')
               FROM jsonb_array_elements(COALESCE(request -> 'sort', s.options -> 'sort', '[]')) WITH ORDINALITY b (by, n)
              CROSS JOIN LATERAL (
                SELECT CASE b.by ->> 'fieldId' WHEN 'name' THEN s.name_field ELSE b.by ->> 'fieldId' END AS id) f);
  IF refused IS NULL AND request ? 'after' AND request #> '{after,sort}' IS DISTINCT FROM sorted THEN
    refused := '{"part": "cursor"}';
  END IF;
  IF refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', refused);
  END IF;
  filters := app.app_filters(s, account, request);
  IF filters IS NOT NULL THEN
    found := (SELECT jsonb_agg(jsonb_build_object('id', p.id, 'keys', p.sort_keys, 'position', p.sort_position) ORDER BY p.n)
                FROM app.page_of_entries(s.table_id, jsonb_build_object(
                       'filters', filters, 'sort', sorted, 'fields', '[]'::jsonb, 'limit', most + 1)
                       || (SELECT COALESCE(jsonb_object_agg(k.key, k.value), '{}')
                             FROM jsonb_each(request) k WHERE k.key IN ('after', 'entry')), s.reach)
                     WITH ORDINALITY p (id, version, doc, created_at, created_by, updated_at, updated_by, sort_keys,
                                        sort_position, n));
  END IF;
  RETURN jsonb_build_object(
    'entries', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', v.entry_id, 'name', v.name, 'values', v.told)
                                          ORDER BY i.n), '[]')
                  FROM (SELECT array_agg((x.hit ->> 'id')::uuid ORDER BY x.n) AS ids
                          FROM jsonb_array_elements(found) WITH ORDINALITY x (hit, n) WHERE x.n <= most) h
                 CROSS JOIN LATERAL app.app_entry_values(s, h.ids) v
                  JOIN LATERAL unnest(h.ids) WITH ORDINALITY i (id, n) ON i.id = v.entry_id),
    'next', CASE WHEN jsonb_array_length(found) > most
                 THEN found -> (most - 1) || jsonb_build_object('sort', sorted) END,
    'live', (SELECT jsonb_agg(n.id) FROM unnest(s.shown) n (id) WHERE (s.fields -> n.id -> 'live')::boolean));
END;
$$;

-- What the summaries that a view asks for come to, by field. of_entries is a summary from app.summary_of_entries.
-- Internal.
CREATE FUNCTION app.app_summary(s app.app_source, of_entries jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(jsonb_object_agg(a.id, CASE a.kind
           WHEN 'count' THEN COALESCE(of_entries -> a.id -> 'filled', '0')
           ELSE app.app_value(of_entries -> a.id -> a.kind, s.fields -> a.id ->> 'compared', NULL) END), '{}')
    FROM jsonb_each_text(s.options -> 'summaries') a (id, kind)
$$;

-- What the entries of a group have in common, of a part as app.summary_of_entries and app.chart_of_entries tell it. Of
-- what is linked that is the name alone. Internal.
CREATE FUNCTION app.app_group_value(part jsonb, field jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN part -> 'value' = 'null' THEN 'null'
              WHEN field ->> 'compared' = 'link' THEN jsonb_build_object('name', part -> 'name')
              -- A period.
              WHEN field ->> 'compared' IN ('created_at', 'updated_at') THEN part -> 'value'
              ELSE app.app_value(part -> 'value', field ->> 'compared', field ->> 'options') END
$$;

-- How many entries the view in the block shows to the account, what the summaries of the view come to and the same for
-- each of its groups, the one without a value last: { count, summary, groups: [{ value, count, summary }], moreGroups }.
-- An option that no shown entry has is not told, also where it would be an empty column of a board. The rest as in
-- app.read_app_entries. Internal.
CREATE FUNCTION app.summarize_app_view(
  of_app uuid, account uuid, grants uuid[], manages boolean, of_page text, of_block text, request jsonb
) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  MAX_GROUPS CONSTANT integer := 500;
  s       CONSTANT app.app_source := app.app_source(of_app, account, grants, manages, of_page, of_block, false);
  grouped CONSTANT text := s.options #>> '{group,fieldId}';
  refused jsonb;
  filters jsonb;
  result  jsonb;
BEGIN
  IF s.table_id IS NULL OR s.chart IS NOT NULL OR of_block IS NULL THEN
    RETURN NULL;
  END IF;
  refused := app.app_refusal(s, request - 'sort');
  IF refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', refused);
  END IF;
  filters := app.app_filters(s, account, request);
  result := CASE WHEN filters IS NULL THEN '{"count": 0, "groups": []}' ELSE app.summary_of_entries(
    s.table_id, jsonb_build_object('filters', filters, 'fields', (
      SELECT COALESCE(jsonb_agg(k.id), '[]') FROM jsonb_object_keys(s.options -> 'summaries') k (id)))
      || CASE WHEN grouped IS NULL THEN '{}' ELSE jsonb_build_object('group', jsonb_build_object(
           'field', grouped, 'interval', s.options #> '{group,interval}',
           'direction', CASE WHEN (s.options #> '{group,descending}')::boolean THEN 'desc' ELSE 'asc' END,
           'limit', MAX_GROUPS + 1)) END, s.reach) END;
  RETURN jsonb_build_object(
    'count', result -> 'count', 'summary', app.app_summary(s, result -> 'summary'),
    'moreGroups', jsonb_array_length(result -> 'groups') > MAX_GROUPS,
    'groups', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'value', app.app_group_value(g.part, s.fields -> grouped), 'count', g.part -> 'count',
               'summary', app.app_summary(s, g.part -> 'summary')) ORDER BY g.part -> 'value' = 'null', g.n), '[]')
        FROM jsonb_array_elements(result -> 'groups') WITH ORDINALITY g (part, n) WHERE g.n <= MAX_GROUPS));
END;
$$;
REVOKE EXECUTE ON FUNCTION app.app_formula_leads(uuid, uuid[]), app.app_field_waits(jsonb),
  app.app_filter_holds(uuid, uuid, jsonb, jsonb, boolean), app.app_part_seen(jsonb, uuid[], boolean),
  app.app_view(jsonb, jsonb), app.app_file(uuid, uuid), app.app_group_value(jsonb, jsonb),
  app.shown_version(app.base_app_version, uuid[], boolean, boolean), app.app_reads(text, jsonb),
  app.app_own_entries(uuid, jsonb, uuid), app.app_condition(jsonb, jsonb, uuid), app.app_filter(jsonb, jsonb, uuid),
  app.app_source(uuid, uuid, uuid[], boolean, text, text, boolean), app.app_refusal(app.app_source, jsonb),
  app.app_filters(app.app_source, uuid, jsonb), app.app_value(jsonb, text, text),
  app.app_entry_values(app.app_source, uuid[]), app.app_summary(app.app_source, jsonb),
  app.read_app_entries(uuid, uuid, uuid[], boolean, text, text, jsonb),
  app.summarize_app_view(uuid, uuid, uuid[], boolean, text, text, jsonb) FROM PUBLIC;

-- What the acting account gets of these, judged anew with every call. of_block is null for the entries of a page.
CREATE FUNCTION app.app_entries(of_app uuid, of_page text, of_block text, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.read_app_entries(x.app_id, x.account_id, x.grants, x.manages, of_page, of_block, request)
    FROM app.app_access(of_app) x
$$;
CREATE FUNCTION app.app_view_summary(of_app uuid, of_page text, of_block text, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.summarize_app_view(x.app_id, x.account_id, x.grants, x.manages, of_page, of_block, request)
    FROM app.app_access(of_app) x
$$;

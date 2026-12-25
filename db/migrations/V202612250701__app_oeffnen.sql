-- An app as whoever uses it gets it, told by the database alone: of the version in use what the access of the acting
-- account reaches, and of the base only names and types of the fields that this shows. The user has no right in the
-- base, so what leads nowhere by now is judged here too, by the rules of src/lib/apps/format/gaps.ts. Where these two
-- differ this one shows less.

-- The fields of these tables of the base, by table and field. compared is the type that the values are compared as,
-- as comparedAs in src/lib/bases/entry.ts, with list for several of them at once and options for the field that has
-- the options. It is null for what holds no value, lacks something, or leads out of the base to where the acting
-- account sees nothing. Internal.
CREATE FUNCTION app.app_tables(of_base uuid, tables uuid[]) RETURNS jsonb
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
             'name', f.name, 'type', f.type, 'compared', c.type, 'list', c.list, 'options', c.options)), '{}')
      FROM app.base_field f
      LEFT JOIN app.base_lookup k ON k.field_id = f.id
      LEFT JOIN app.base_field d ON d.id = k.target_field_id AND NOT d.lacks
      LEFT JOIN app.base_formula m ON m.field_id = COALESCE(d.id, f.id) AND m.bases <@ ARRAY(SELECT s.id FROM seen s)
     CROSS JOIN LATERAL (
       SELECT f.type IN ('link', 'lookup') AND NOT EXISTS (
         SELECT 1 FROM links l JOIN seen s ON s.id = l.leads_to WHERE l.id = COALESCE(f.link_field_id, f.id)) AS hidden,
              COALESCE(d.type, f.type) = 'formula' AS calculated) x
     CROSS JOIN LATERAL (
       SELECT CASE
                WHEN f.lacks OR x.hidden OR f.type = 'button' THEN NULL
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

-- Whether the account is one that a condition can still ask for: it sees the base, or entries name it. Internal.
CREATE FUNCTION app.app_knows_person(of_base uuid, of_table uuid, field text, type text, account text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT account = 'ich' OR CASE WHEN pg_input_is_valid(account, 'uuid') THEN
      app.account_has_place_permission(account::uuid, of_base, 'project.view')
      OR CASE type
        WHEN 'person' THEN EXISTS (SELECT 1 FROM app.base_entry e
                                    WHERE e.table_id = of_table AND e.doc @> jsonb_build_object(field, lower(account)))
        WHEN 'created_by' THEN EXISTS (SELECT 1 FROM app.base_entry e
                                        WHERE e.table_id = of_table AND e.created_by = account::uuid)
        WHEN 'updated_by' THEN EXISTS (SELECT 1 FROM app.base_entry e
                                        WHERE e.table_id = of_table AND e.updated_by = account::uuid)
        ELSE false END
    ELSE false END
$$;

-- Whether every condition of a filter still means what it did. Without one of them there would be more to see, so
-- whoever asks has to show nothing then. fields are those of the table from app.app_tables. Internal.
CREATE FUNCTION app.app_filter_holds(of_base uuid, of_table uuid, fields jsonb, filter jsonb) RETURNS boolean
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
             WHEN f.type IN ('single_select', 'multi_select') THEN EXISTS (
               SELECT 1 FROM app.base_field_option o
                WHERE o.field_id = (x.field ->> 'options')::uuid AND o.id::text = lower(i.text))
             WHEN f.type IN ('person', 'created_by', 'updated_by') THEN
               app.app_knows_person(of_base, of_table, c.condition ->> 'fieldId', x.field ->> 'type', i.text)
             WHEN f.type = 'link' THEN pg_input_is_valid(i.text, 'uuid')
             ELSE false END IS NOT TRUE))
$$;

-- Whether the way from an entry of the table to its person still leads there. Internal.
CREATE FUNCTION app.app_own_holds(of_base uuid, of_table uuid, own jsonb) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE jsonb_array_length(own)
    WHEN 1 THEN EXISTS (
      SELECT 1 FROM app.base_field f
       WHERE f.table_id = of_table AND f.id::text = own ->> 0 AND f.type = 'person')
    WHEN 2 THEN EXISTS (
      SELECT 1 FROM app.base_field f
        JOIN app.base_link l ON f.id IN (l.field_id, l.target_field_id)
        JOIN app.base_table o ON o.id = CASE f.id WHEN l.field_id THEN l.target_table_id ELSE l.table_id END
                             AND o.base_id = of_base
        JOIN app.base_field p ON p.table_id = o.id AND p.id::text = own ->> 1 AND p.type = 'person'
       WHERE f.table_id = of_table AND f.id::text = own ->> 0 AND f.type = 'link' AND NOT f.lacks)
    ELSE false END
$$;

-- What a form writes besides what is filled in, as takesPreset of the format judges it. Internal.
CREATE FUNCTION app.app_presets_hold(fields jsonb, presets jsonb) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(presets) p (preset)
     CROSS JOIN LATERAL (
       SELECT fields -> (p.preset ->> 'fieldId') ->> 'type' AS type, p.preset -> 'value' AS value,
              jsonb_typeof(p.preset -> 'value') AS kind) x
     WHERE CASE
       WHEN p.preset ? 'computed' THEN p.preset ->> 'computed' = 'today' AND x.type = 'date'
       WHEN x.type = 'number' THEN x.kind = 'number'
       WHEN x.type = 'checkbox' THEN x.kind = 'boolean'
       WHEN x.type = 'multi_select' THEN x.kind = 'array' AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements_text(CASE x.kind WHEN 'array' THEN x.value ELSE '[]' END) v (id)
          WHERE NOT EXISTS (SELECT 1 FROM app.base_field_option o
                             WHERE o.field_id::text = p.preset ->> 'fieldId' AND o.id::text = v.id AND o.active))
       WHEN x.kind <> 'string' THEN false
       WHEN x.type IN ('text', 'long_text') THEN true
       WHEN x.type = 'url' THEN x.value #>> '{}' ~* '^\s*(https?://[^/\s]\S*)?\s*$'
       WHEN x.type = 'email' THEN x.value #>> '{}' ~ '^\s*([^@\s]+@[^@\s]+\.[^@\s]+)?\s*$'
       WHEN x.type = 'date' THEN x.value #>> '{}' ~ '^\d{4}-\d{2}-\d{2}$' AND pg_input_is_valid(x.value #>> '{}', 'date')
       WHEN x.type = 'single_select' THEN EXISTS (
         SELECT 1 FROM app.base_field_option o
          WHERE o.field_id::text = p.preset ->> 'fieldId' AND o.id::text = lower(x.value #>> '{}') AND o.active)
       ELSE false END IS NOT TRUE)
$$;

-- The fields that the copy of a view shows, in its order with the name first: those it lists, the image of its
-- cards and the field whose values are the columns of a board. A group that is no column and not listed is none of
-- them. Internal.
CREATE FUNCTION app.app_view_fields(view jsonb, fields jsonb) RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ARRAY(
    SELECT u.id
      FROM (SELECT v.id, v.n
              FROM jsonb_array_elements_text(
                CASE jsonb_typeof(view #> '{options,fields}') WHEN 'array' THEN view #> '{options,fields}' ELSE '[]' END)
                WITH ORDINALITY v (id, n)
             WHERE fields -> v.id ->> 'type' <> 'button'
            UNION ALL
            SELECT view #>> '{options,imageField}', 1001
             WHERE view ->> 'presentation' IN ('gallery', 'board')
               AND fields -> (view #>> '{options,imageField}') ->> 'type' = 'file'
            UNION ALL
            SELECT view #>> '{options,group,fieldId}', 1002
             WHERE view ->> 'presentation' = 'board'
               AND fields -> (view #>> '{options,group,fieldId}') ->> 'type' IN ('single_select', 'person')) u
     GROUP BY u.id ORDER BY min(u.n))
$$;

-- The options of the copy of a view without its conditions and without all that is about other fields than these, or
-- does not fit any more. Internal.
CREATE FUNCTION app.app_view_options(view jsonb, fields jsonb, shown text[]) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH f AS (
    SELECT s.id, fields -> s.id ->> 'compared' AS type, (fields -> s.id -> 'list')::boolean AS list,
           fields -> s.id ->> 'compared' IN ('date', 'created_at', 'updated_at') AS has_periods
      FROM unnest(shown) s (id)
  )
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'fields', (SELECT COALESCE(jsonb_agg(v.id ORDER BY v.n), '[]')
                 FROM unnest(shown) WITH ORDINALITY v (id, n) WHERE view #> '{options,fields}' ? v.id),
    'sort', (SELECT COALESCE(jsonb_agg(s.by ORDER BY s.n), '[]')
               FROM jsonb_array_elements(view #> '{options,sort}') WITH ORDINALITY s (by, n)
               JOIN f ON f.id = s.by ->> 'fieldId' AND f.type IS NOT NULL AND NOT f.list),
    'group', (SELECT jsonb_build_object('fieldId', f.id, 'descending', view #> '{options,group,descending}',
                       'interval', CASE WHEN f.has_periods THEN view #> '{options,group,interval}' END)
                FROM f WHERE f.id = view #>> '{options,group,fieldId}' AND f.type <> 'long_text' AND NOT f.list
                         AND (view ->> 'presentation' <> 'board' OR fields -> f.id ->> 'type' IN ('single_select', 'person'))),
    'widths', (SELECT COALESCE(jsonb_object_agg(w.key, w.value), '{}')
                 FROM jsonb_each(view #> '{options,widths}') w WHERE w.key = ANY (shown)),
    'summaries', (SELECT COALESCE(jsonb_object_agg(s.key, s.value), '{}')
                    FROM jsonb_each(view #> '{options,summaries}') s JOIN f ON f.id = s.key
                   WHERE CASE WHEN f.type IS NULL THEN false
                              WHEN s.value = '"count"' THEN true
                              WHEN f.list THEN false
                              WHEN s.value IN ('"min"', '"max"') THEN f.type = 'number' OR f.has_periods
                              ELSE f.type = 'number' END),
    'imageField', (SELECT f.id FROM f WHERE f.id = view #>> '{options,imageField}'
                                        AND view ->> 'presentation' IN ('gallery', 'board')),
    'cardSize', view #> '{options,cardSize}'))
$$;

-- What an access with these grants shows of the version in use, null when there is none in the form that is read here
-- (APP_FORMAT_VERSION of src/lib/apps/format): a later one needs a later function. Neither tables, views and rules
-- are named nor conditions, fixed values, the way to the own entries and who sees what, and nothing tells that
-- something is held back. A field that can be changed is marked only for whoever may. In a form stands the label
-- instead of the name of its field, if it has one. Takes no account but for what lies outside of the base, so that it
-- can serve one who has none. Internal.
CREATE FUNCTION app.shown_app(of_app uuid, grants uuid[], manages boolean, edits boolean) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  READ_ONLY CONSTANT text[] := '{created_at,updated_at,created_by,updated_by,lookup,formula,button}';
  FRAME CONSTANT text[] := '{id,type,x,y,w,h,background}';
  used app.base_app_version;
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
  SELECT v.* INTO used FROM app.base_app_version v WHERE v.app_id = of_app ORDER BY v.number DESC LIMIT 1;
  IF (used.document ->> 'version') IS DISTINCT FROM '1' THEN
    RETURN NULL;
  END IF;
  tables := app.app_tables(used.base_id, ARRAY(
    SELECT DISTINCT (t.id #>> '{}')::uuid FROM (
      SELECT jsonb_path_query(used.document, '$.pages[*].tableId')
      UNION ALL SELECT jsonb_path_query(used.document, '$.pages[*].blocks[*].tableId')
      UNION ALL SELECT jsonb_path_query(used.views, '$.*.tableId')) t (id)));

  FOR page IN SELECT p.value FROM jsonb_array_elements(used.document -> 'pages') WITH ORDINALITY p ORDER BY p.ordinality LOOP
    CONTINUE WHEN NOT (manages OR NOT page ? 'visibleTo' OR page -> 'visibleTo' ?| grants::text[]);
    fields := NULL;
    IF page ->> 'kind' = 'list' THEN
      fields := tables -> (page ->> 'tableId');
      CONTINUE WHEN fields IS NULL
        OR page ? 'own' AND app.app_own_holds(used.base_id, (page ->> 'tableId')::uuid, page -> 'own') IS NOT TRUE;
    END IF;
    blocks := '[]';

    FOR block IN SELECT b.value FROM jsonb_array_elements(page -> 'blocks') WITH ORDINALITY b ORDER BY b.ordinality LOOP
      CONTINUE WHEN NOT (manages OR NOT block ? 'visibleTo' OR block -> 'visibleTo' ?| grants::text[]);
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
          -- Of any other the copy lists fields that it does not show.
          CONTINUE WHEN (view ->> 'presentation' IN ('table', 'list', 'gallery', 'board')) IS NOT TRUE
            OR inner_fields IS NULL
            OR block ? 'own' AND app.app_own_holds(used.base_id, of_table::uuid, block -> 'own') IS NOT TRUE
            OR app.app_filter_holds(used.base_id, of_table::uuid, inner_fields, view #> '{options,filter}') IS NOT TRUE
            OR app.app_filter_holds(used.base_id, of_table::uuid, inner_fields, block -> 'filter') IS NOT TRUE;
          listed := app.app_view_fields(view, inner_fields);
          named := named || listed;
          shown := shown || jsonb_build_object('name', view -> 'name', 'presentation', view -> 'presentation',
            'options', app.app_view_options(view, inner_fields, listed),
            'editable', (SELECT jsonb_agg(e.id ORDER BY e.n)
                           FROM jsonb_array_elements_text(block -> 'editable') WITH ORDINALITY e (id, n)
                          WHERE edits AND e.id = ANY (listed) AND inner_fields -> e.id ->> 'type' <> ALL (READ_ONLY)));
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
REVOKE EXECUTE ON FUNCTION app.app_tables(uuid, uuid[]), app.app_knows_person(uuid, uuid, text, text, text),
  app.app_filter_holds(uuid, uuid, jsonb, jsonb), app.app_own_holds(uuid, uuid, jsonb), app.app_presets_hold(jsonb, jsonb),
  app.app_view_fields(jsonb, jsonb), app.app_view_options(jsonb, jsonb, text[]),
  app.shown_app(uuid, uuid[], boolean, boolean) FROM PUBLIC;

-- The app for the acting account, null when there is none for it, whatever the reason. Nothing in it tells of its
-- base, of versions or of a time.
CREATE FUNCTION app.open_app(of_app uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'workspaceId', a.workspace_id, 'name', a.name, 'icon', a.icon, 'color', a.color,
                            'canEdit', x.level = 'edit') || s.shown
    FROM app.app_access(of_app) x
    JOIN app.base_app a ON a.id = x.app_id
   CROSS JOIN LATERAL (SELECT app.shown_app(x.app_id, x.grants, x.manages, x.level = 'edit') AS shown) s
   WHERE s.shown IS NOT NULL
$$;

-- The apps of the workspace that the acting account has a grant for. Not those it only finds in a base.
CREATE FUNCTION app.granted_apps(ws uuid) RETURNS TABLE (id uuid, name text, icon text, color text, can_edit boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.name, a.icon, a.color, x.level = 'edit'
    FROM app.base_app a CROSS JOIN LATERAL app.app_access(a.id) x
   WHERE a.workspace_id = ws AND cardinality(x.grants) > 0 AND a.id IN (
     SELECT g.app_id FROM app.base_app_access g WHERE g.user_id = app.acting_account()
     UNION
     SELECT g.app_id FROM app.account_group_member gm JOIN app.base_app_access g ON g.group_id = gm.group_id
      WHERE gm.user_id = app.acting_account())
$$;

-- Changing through an app: somebody with an access to edit writes the fields that a page or block marks as editable, at the
-- entries that it shows to them. Everything is judged in the transaction of the change, under locks that keep the access
-- and the version of the app as they are until its end.

-- The fields that say whose an entry is, anywhere in the app. Nobody changes them through it: whoever could would give
-- themselves the entries of others. Internal.
CREATE FUNCTION app.app_own_fields(document jsonb) RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ARRAY(
    SELECT jsonb_path_query(document, '$.pages[*].own[*]') #>> '{}'
    UNION
    SELECT jsonb_path_query(document, '$.pages[*].blocks[*].own[*]') #>> '{}')
$$;

-- As before. editable leaves out the fields in fixed, and links and files, which are only read as long as nothing offers
-- what to choose. An editable field with options has those that can be chosen.
DROP FUNCTION app.shown_version(app.base_app_version, uuid[], boolean, boolean);
CREATE FUNCTION app.shown_version(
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

CREATE OR REPLACE FUNCTION app.shown_app(of_app uuid, grants uuid[], manages boolean, edits boolean) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.shown_version(v, grants, manages, edits, app.app_own_fields(v.document)) FROM app.base_app_version v
   WHERE v.app_id = of_app ORDER BY v.number DESC LIMIT 1
$$;

-- Those in shown that whoever may edit changes here, for others they are only read.
ALTER TYPE app.app_source ADD ATTRIBUTE editable text[];

-- As before, with editable: of a page that of its blocks, for all of the entry that is chosen alone.
CREATE OR REPLACE FUNCTION app.app_source(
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
  fixed  text[];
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
  fixed := app.app_own_fields(used.document);
  -- The same judgement as in app.open_app, so that nothing is read that the app does not open.
  used.document := used.document || jsonb_build_object('pages', jsonb_build_array(page));
  judged := app.shown_version(used, grants, manages, true, fixed) #> '{pages,0}';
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
  s.editable := ARRAY(
    SELECT DISTINCT e.id
      FROM jsonb_array_elements(judged -> 'blocks') b (block)
     CROSS JOIN LATERAL (
       SELECT b.block ->> 'fieldId' WHERE view IS NULL AND whole AND b.block -> 'editable' = 'true'
       UNION ALL
       SELECT jsonb_array_elements_text(b.block -> 'editable') WHERE view IS NOT NULL) e (id)
     WHERE e.id = ANY (s.shown));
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

-- As before, with entry also in a view, and editable for the caller, who strips it for those who only read.
CREATE OR REPLACE FUNCTION app.read_app_entries(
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
  IF s.table_id IS NULL OR s.chart IS NOT NULL THEN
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
    'live', (SELECT jsonb_agg(n.id) FROM unnest(s.shown) n (id) WHERE (s.fields -> n.id -> 'live')::boolean),
    'editable', to_jsonb(NULLIF(s.editable, '{}')));
END;
$$;

CREATE OR REPLACE FUNCTION app.app_entries(of_app uuid, of_page text, of_block text, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE x.level WHEN 'edit' THEN r.found ELSE r.found - 'editable' END
    FROM app.app_access(of_app) x
   CROSS JOIN LATERAL (
     SELECT app.read_app_entries(x.app_id, x.account_id, x.grants, x.manages, of_page, of_block, request) AS found) r
$$;

-- As before, but whoever may change the field that divides a board into columns also gets those that are empty, as they
-- can bring an entry there: the options that can be chosen, and the one without a value.
DROP FUNCTION app.summarize_app_view(uuid, uuid, uuid[], boolean, text, text, jsonb);
CREATE FUNCTION app.summarize_app_view(
  of_app uuid, account uuid, grants uuid[], manages boolean, of_page text, of_block text, request jsonb, edits boolean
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
  columns boolean;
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
  columns := COALESCE(edits AND s.presentation = 'board' AND grouped = ANY (s.editable)
                      AND jsonb_array_length(result -> 'groups') <= MAX_GROUPS, false);
  RETURN jsonb_build_object(
    'count', result -> 'count', 'summary', app.app_summary(s, result -> 'summary'),
    'moreGroups', jsonb_array_length(result -> 'groups') > MAX_GROUPS,
    'groups', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'value', app.app_group_value(g.part, s.fields -> grouped), 'count', g.part -> 'count',
               'summary', app.app_summary(s, g.part -> 'summary'))
                 ORDER BY g.part -> 'value' = 'null', p.place, g.n, g.part ->> 'value'), '[]')
        FROM (
          SELECT e.part, e.n FROM jsonb_array_elements(result -> 'groups') WITH ORDINALITY e (part, n) WHERE e.n <= MAX_GROUPS
          UNION ALL
          SELECT jsonb_build_object('value', c.value, 'count', 0), NULL
            FROM (SELECT to_jsonb(o.id) FROM app.base_field_option o WHERE columns AND o.field_id::text = grouped AND o.active
                  UNION ALL
                  SELECT 'null' WHERE columns) c (value)
           WHERE NOT result -> 'groups' @> jsonb_build_array(jsonb_build_object('value', c.value))) g
        -- Among those of the entries, which have this order already.
        LEFT JOIN LATERAL (
          SELECT o.position * CASE WHEN (s.options #> '{group,descending}')::boolean THEN -1 ELSE 1 END AS place
            FROM app.base_field_option o WHERE columns AND o.field_id::text = grouped AND o.id::text = g.part ->> 'value') p
          ON true));
END;
$$;

CREATE OR REPLACE FUNCTION app.app_view_summary(of_app uuid, of_page text, of_block text, request jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.summarize_app_view(
           x.app_id, x.account_id, x.grants, x.manages, of_page, of_block, request, x.level = 'edit')
    FROM app.app_access(of_app) x
$$;
REVOKE EXECUTE ON FUNCTION app.app_own_fields(jsonb),
  app.shown_version(app.base_app_version, uuid[], boolean, boolean, text[]),
  app.summarize_app_view(uuid, uuid, uuid[], boolean, text, text, jsonb, boolean) FROM PUBLIC;

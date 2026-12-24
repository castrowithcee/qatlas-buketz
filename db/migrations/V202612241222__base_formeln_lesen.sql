-- Formulas that read other entries or the time. The app calculates them whenever they are read, with the
-- rights of who reads, src/lib/bases/formula-live.ts. What it takes for that comes from the first two functions.
-- To filter, order, group and summarize by them a request brings their results:
--
--   results: { field id: { entry id: value } }
--
-- An entry without a value or with an error is missing there, null is one whose result is not available to
-- the account. To a formula that itself is hidden from the account that applies at every entry.

-- What entries of the table have in these fields, in the order of the fields, as (id, waits, errors, values):
-- what is in the document, or the columns of the entry that a field shows. waits: the results that it keeps
-- count no longer. entries null: those that the filter of the request finds, which names no formula of the kind
-- above. A single row without an id when all of it has more than so many bytes. Nothing without the right to
-- see the table.
CREATE FUNCTION app.base_formula_values(t uuid, fields uuid[], entries uuid[], request jsonb, most bigint)
  RETURNS TABLE (id uuid, waits boolean, errors jsonb, "values" jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  place      uuid;
  revision   integer;
  columns    text;
  source     text := 'app.base_entry e';
  conditions text := ' AND e.id = ANY ($4)';
  docs       jsonb[];
  linked     app.base_linked[];
BEGIN
  SELECT bt.base_id, bt.formula_revision INTO place, revision FROM app.base_table bt WHERE bt.id = t;
  IF app.has_place_permission(place, 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  SELECT string_agg(CASE WHEN f.type IN ('created_at', 'updated_at', 'created_by', 'updated_by')
                         THEN format('to_jsonb(e.%I)', f.type) ELSE format('e.doc -> %L', f.id) END, ', ' ORDER BY a.n)
    INTO columns
    FROM unnest(fields) WITH ORDINALITY a (id, n) LEFT JOIN app.base_field f ON f.id = a.id AND f.table_id = t;
  IF entries IS NULL THEN
    linked := app.base_linked_fields(t, ARRAY(SELECT c.entry ->> 'field' FROM app.base_filter_conditions(request) c));
    IF EXISTS (SELECT 1 FROM unnest(linked) l WHERE l.aggregation = 'formula' AND l.type <> 'hidden') THEN
      RAISE EXCEPTION 'the results of a formula are missing' USING ERRCODE = 'check_violation';
    END IF;
    SELECT b.source, b.conditions, b.docs INTO source, conditions, docs FROM app.base_filter_sql(t, request, linked) b;
    source := source || app.base_linked_joins(linked, conditions);
    IF cardinality(linked) > 0 THEN
      PERFORM app.join_without_loops();
    END IF;
  END IF;
  RETURN QUERY EXECUTE format(
    'WITH found AS MATERIALIZED (
       SELECT e.id, e.formula_revision < $5 AS waits, e.formula_errors AS errors, to_jsonb(ARRAY[%s]::jsonb[]) AS held
         FROM %s WHERE e.table_id = $2%s),
     size AS MATERIALIZED (SELECT COALESCE(sum(pg_column_size(f.held)), 0) > $6 AS is_over FROM found f)
     SELECT f.id, f.waits, f.errors, f.held FROM found f WHERE NOT (SELECT s.is_over FROM size s)
      UNION ALL SELECT NULL, NULL, NULL, NULL FROM size s WHERE s.is_over',
    columns, source, conditions)
    USING request, t, docs, entries, revision, most;
END;
$$;

-- What these entries of the table, or all, are linked with in the field, without those that have nothing there:
-- the ids of all that the account sees in their order, of tasks, projects and pages also their names, and the
-- number of those that it does not see. Nothing without the right to see the table.
CREATE FUNCTION app.base_formula_links(t uuid, field uuid, entries uuid[])
  RETURNS TABLE (entry_id uuid, targets jsonb, names jsonb, hidden integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  l app.base_linked;
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  l := (app.base_linked_fields(t, ARRAY[field::text]))[1];
  IF (l.type = 'link') IS NOT TRUE THEN
    RAISE EXCEPTION 'not a link field of the table' USING ERRCODE = 'check_violation';
  END IF;
  RETURN QUERY EXECUTE format(
    'SELECT r.entry_id, COALESCE(jsonb_agg(r.target_id ORDER BY r.place, r.target_id) FILTER (WHERE r.visible), ''[]''),
            %s, (count(*) FILTER (WHERE NOT r.visible))::integer
       FROM (%s) r GROUP BY r.entry_id',
    CASE (l.link).other_kind WHEN 'entry' THEN 'NULL::jsonb'
      ELSE 'jsonb_agg(r.name ORDER BY r.place, r.target_id) FILTER (WHERE r.visible)' END,
    app.base_linked_rows_sql(l, entries IS NOT NULL))
    USING t, entries;
END;
$$;

-- As before, also with formulas that are not kept, whose aggregation is 'formula'.
CREATE OR REPLACE FUNCTION app.base_linked_fields(t uuid, named text[]) RETURNS app.base_linked[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.base_field f
                  WHERE f.table_id = t AND f.type IN ('link', 'lookup', 'formula') AND f.id::text = ANY (named)) THEN
    RETURN '{}';
  END IF;
  RETURN ARRAY(
    SELECT ROW(f.id, f.workspace_id, e, k.aggregation, d.id, d.type, r.type,
               CASE WHEN r.type = 'hidden' THEN 'NULL::text'
                    WHEN k.aggregation = 'count' THEN format('COALESCE(%I.value, 0)', f.id)
                    WHEN r.type = 'date' THEN format('(%I.value COLLATE "C")', f.id)
                    ELSE format('%I.value', f.id) END)::app.base_linked
      FROM app.base_field f
      LEFT JOIN app.base_link_ends(t) e ON e.field_id = COALESCE(f.link_field_id, f.id)
      LEFT JOIN app.base_lookup k ON k.field_id = f.id
      LEFT JOIN (
        SELECT x.id, x.table_id, COALESCE(app.base_formula_type(m.result), x.type) AS type
          FROM app.base_field x LEFT JOIN app.base_formula m ON m.field_id = x.id AND m.stored) d
        ON d.id = k.target_field_id AND d.table_id = e.other_table_id AND e.visible
     CROSS JOIN LATERAL (
       SELECT CASE
         WHEN f.type = 'link' THEN 'link'
         WHEN k.aggregation = 'count' THEN 'number'
         WHEN k.aggregation = 'list' AND d.type NOT IN ('link', 'lookup', 'formula') THEN 'list'
         WHEN k.aggregation IN ('sum', 'average') AND d.type = 'number' THEN 'number'
         WHEN k.aggregation IN ('min', 'max') AND d.type IN ('number', 'date', 'created_at', 'updated_at') THEN d.type
         ELSE 'hidden' END AS type) r
     WHERE f.table_id = t AND f.type IN ('link', 'lookup') AND f.id::text = ANY (named)
    UNION ALL
    SELECT ROW(f.id, f.workspace_id, NULL::app.base_link_end, CASE WHEN m.stored THEN NULL ELSE 'formula' END, NULL, NULL,
               x.type, CASE WHEN x.type = 'hidden' THEN 'NULL::text'
                            WHEN m.stored THEN app.base_value_sql(f.id, x.type)
                            WHEN x.type = 'date' THEN format('(%I.value COLLATE "C")', f.id)
                            ELSE format('%I.value', f.id) END)::app.base_linked
      FROM app.base_field f LEFT JOIN app.base_formula m ON m.field_id = f.id
     CROSS JOIN LATERAL (
       SELECT COALESCE(CASE WHEN m.bases <@ ARRAY(SELECT app.places_with_permission('project.view'))
                            THEN app.base_formula_type(m.result) END, 'hidden') AS type) x
     WHERE f.table_id = t AND f.type = 'formula' AND f.id::text = ANY (named));
END;
$$;

-- As before, also for a formula that is not kept: from the results that the request brings, as $5.
CREATE OR REPLACE FUNCTION app.base_linked_values_sql(l app.base_linked, of_entries boolean) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  linked text := app.base_linked_rows_sql(l, of_entries);
  target text := app.base_value_sql(l.target_id, l.target_type, 'x');
BEGIN
  IF l.aggregation = 'formula' THEN
    RETURN CASE l.type WHEN 'hidden'
      THEN 'SELECT x.id AS entry_id, NULL::text AS value, 1 AS hidden, 0 AS more FROM app.base_entry x WHERE x.table_id = $2'
      ELSE format(
        'SELECT k.key::uuid AS entry_id, %s AS value, (k.value = ''null'')::integer AS hidden, 0 AS more
           FROM jsonb_each($5 -> %L) k',
        CASE l.type WHEN 'number' THEN 'NULLIF(k.value, ''null'')::numeric'
                    WHEN 'checkbox' THEN 'NULLIF(k.value, ''null'')::boolean'
                    WHEN 'multi_select' THEN 'NULLIF(k.value, ''null'')'
                    WHEN 'created_at' THEN '(k.value #>> ''{}'')::timestamptz'
                    ELSE '(k.value #>> ''{}'')' END, l.field_id) END;
  END IF;
  IF l.type = 'link' THEN
    IF (l.link).other_kind <> 'entry' THEN
      RETURN format('SELECT DISTINCT ON (r.entry_id) r.entry_id, r.name AS value FROM (%s) r
                      WHERE r.visible ORDER BY r.entry_id, r.place, r.target_id', linked);
    END IF;
    RETURN format(
      'SELECT f.entry_id, n.value
         FROM (SELECT DISTINCT ON (r.entry_id) r.entry_id, r.target_id FROM (%s) r
                WHERE r.visible ORDER BY r.entry_id, r.place, r.target_id) f
         JOIN %s n ON n.id = f.target_id',
      linked, app.base_linked_targets_sql(
                l, format('left(%s, 100)', app.base_link_name_sql((l.link).other_table_id)), of_entries));
  END IF;
  IF l.type = 'hidden' OR l.aggregation = 'count' THEN
    RETURN format(
      'SELECT r.entry_id, (count(*) FILTER (WHERE r.visible))::numeric AS value,
              count(*) FILTER (WHERE NOT r.visible) AS hidden, 0 AS more
         FROM (%s) r GROUP BY r.entry_id', linked);
  END IF;
  IF l.type <> 'list' THEN
    RETURN format(
      'SELECT r.entry_id, %s AS value, 0 AS hidden, 0 AS more
         FROM (%s) r JOIN %s x ON x.id = r.target_id GROUP BY r.entry_id',
      CASE l.aggregation WHEN 'sum' THEN 'sum(x.value)' WHEN 'min' THEN 'min(x.value)' WHEN 'max' THEN 'max(x.value)'
                         -- As exact as JSON keeps it, so that the value read finds the entry again.
                         ELSE 'trim_scale(round(avg(x.value), 10))' END,
      linked, app.base_linked_targets_sql(l, target, of_entries));
  END IF;
  RETURN format(
    'SELECT v.entry_id, jsonb_agg(v.value ORDER BY v.n) FILTER (WHERE v.n <= $3 AND v.before < 100000) AS value,
            0 AS hidden, count(*) FILTER (WHERE v.n > $3 OR v.before >= 100000) AS more
       FROM (SELECT r.entry_id, o.value, row_number() OVER w AS n,
                    COALESCE(sum(length(o.value::text))
                               OVER (w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
               FROM (%s) r JOIN %s x ON x.id = r.target_id
              CROSS JOIN LATERAL %s o(value, n)
             WINDOW w AS (PARTITION BY r.entry_id ORDER BY r.place, r.target_id, o.n)) v
      GROUP BY v.entry_id',
    linked, app.base_linked_targets_sql(l, target, of_entries),
    CASE l.target_type WHEN 'multi_select' THEN 'jsonb_array_elements(x.value) WITH ORDINALITY'
                       ELSE '(SELECT to_jsonb(x.value), 1 WHERE x.value IS NOT NULL)' END);
END;
$$;

-- As before, and the results of a formula that is not kept are in no document.
CREATE OR REPLACE FUNCTION app.base_matching_sql(
  entry text, field uuid, type text, value text, op text, given jsonb, path text, INOUT docs jsonb[], OUT matching text
)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  symbol CONSTANT text := CASE op WHEN 'lt' THEN '<' WHEN 'lte' THEN '<=' WHEN 'gt' THEN '>' WHEN 'gte' THEN '>='
                                  ELSE '=' END;
  known integer;
  result CONSTANT jsonb := (SELECT f.result FROM app.base_formula f WHERE f.field_id = field);
  is_kept CONSTANT boolean := COALESCE((SELECT f.stored FROM app.base_formula f WHERE f.field_id = field), false);
  -- The entry with the document that has the value.
  own CONSTANT text := COALESCE(entry, CASE WHEN is_kept THEN 'e' END);
  moment text;
BEGIN
  IF type = 'hidden' THEN
    NULL;
  ELSIF op = 'contains' THEN
    SELECT string_agg(format('strpos(lower(%s), lower($1 #>> ''{%s,%s}'')) > 0', value, path, v.n - 1), ' OR ')
      INTO matching
      FROM jsonb_array_elements(given) WITH ORDINALITY v(item, n);
  ELSIF type IN ('created_at', 'updated_at') OR (result #>> '{of,time}')::boolean THEN
    moment := CASE WHEN type = 'multi_select' THEN 'i.item::timestamptz'
                   WHEN entry IS NULL OR result IS NOT NULL THEN value ELSE format('%I.%I', entry, type) END;
    SELECT string_agg(
             CASE WHEN v.item ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                  THEN format('(%s AT TIME ZONE ''UTC'')::date %s ($1 #>> ''{%s,%s}'')::date',
                              moment, symbol, path, v.n - 1)
                  ELSE format('%s %s ($1 #>> ''{%s,%s}'')::timestamptz',
                              CASE WHEN type = 'multi_select' THEN moment ELSE value END, symbol, path, v.n - 1)
             END, ' OR ')
      INTO matching
      FROM jsonb_array_elements_text(given) WITH ORDINALITY v(item, n) WHERE v.item IS NOT NULL;
    IF type = 'multi_select' AND matching IS NOT NULL THEN
      matching := format('EXISTS (SELECT 1 FROM jsonb_array_elements_text(%s) i(item) WHERE %s)', value, matching);
    END IF;
  ELSIF op NOT IN ('eq', 'ne') THEN
    matching := format('%s %s ($1 #>> ''{%s,0}'')::%s', value, symbol, path,
                       CASE type WHEN 'number' THEN 'numeric' ELSE 'text' END);
  ELSIF own IS NULL AND type = 'multi_select' THEN
    known := cardinality(docs);
    docs := docs || ARRAY(
      SELECT jsonb_build_array(v.item) FROM jsonb_array_elements(given) v(item) WHERE v.item <> 'null'::jsonb);
    matching := format('%s @> ANY ($3[%s:%s])', value, known + 1, cardinality(docs));
  ELSIF own IS NULL OR type IN ('created_by', 'updated_by') THEN
    matching := format('%s = ANY (ARRAY(SELECT v.item::%s FROM jsonb_array_elements_text($1 #> ''{%s}'') v(item)))',
                       value, CASE type WHEN 'number' THEN 'numeric' WHEN 'date' THEN 'text' WHEN 'text' THEN 'text'
                                        WHEN 'checkbox' THEN 'boolean' ELSE 'uuid' END, path);
  ELSE
    -- As documents, because these are what the index knows.
    known := cardinality(docs);
    docs := docs || ARRAY(
      SELECT jsonb_build_object(field, CASE type WHEN 'multi_select' THEN jsonb_build_array(v.item) ELSE v.item END)
        FROM jsonb_array_elements(given) v(item) WHERE v.item <> 'null'::jsonb);
    matching := format('%I.doc @> ANY ($3[%s:%s])', own, known + 1, cardinality(docs));
    IF result IS NOT NULL THEN
      matching := format('%s AND %s IS NOT NULL', matching, value);
    END IF;
  END IF;
  matching := COALESCE(matching, 'false');
END;
$$;

-- As before, also with the results of formulas that are not kept.
CREATE OR REPLACE FUNCTION app.base_entry_page(t uuid, request jsonb)
  RETURNS TABLE (id uuid, version integer, doc jsonb, description text, created_at timestamptz, created_by uuid,
                 updated_at timestamptz, updated_by uuid, sort_keys jsonb, sort_position text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  results    CONSTANT jsonb := request -> 'results';
  source     text;
  conditions text;
  docs       jsonb[];
  linked     app.base_linked[];
  options    jsonb := '{}';
  s          record;
  key        text;
  bound      text;
  columns    text := '';
  joins      text := '';
  ordering   text := '';
  keys       text[] := '{}';
  -- Behind the place: a later key where the ones before it are the same.
  behind     text := 'false';
  same       text := '';
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  linked := app.base_linked_fields(t, ARRAY(
    SELECT c.entry ->> 'field' FROM app.base_filter_conditions(request) c
    UNION ALL SELECT a.entry ->> 'field' FROM jsonb_array_elements(COALESCE(request -> 'sort', '[]')) a(entry)));
  request := request - 'results';
  IF EXISTS (SELECT 1 FROM unnest(linked) l WHERE l.aggregation = 'formula' AND l.type <> 'hidden'
                AND (results ? l.field_id::text) IS NOT TRUE) THEN
    RAISE EXCEPTION 'the results of a formula are missing' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, request, linked) b;
  FOR s IN
    SELECT f.id, COALESCE(l.type, f.type) AS type, COALESCE(l.value, app.base_value_sql(f.id, f.type)) AS value, a.n,
           a.entry ->> 'direction' AS direction
      FROM jsonb_array_elements(COALESCE(request -> 'sort', '[]')) WITH ORDINALITY a(entry, n)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = a.entry ->> 'field'
      LEFT JOIN unnest(linked) l ON l.field_id = f.id
     ORDER BY a.n
  LOOP
    IF s.id IS NULL THEN
      RAISE EXCEPTION 'not a field of the table' USING ERRCODE = 'check_violation';
    END IF;
    IF (s.direction IN ('asc', 'desc')) IS NOT TRUE THEN
      RAISE EXCEPTION 'the direction is asc or desc' USING ERRCODE = 'check_violation';
    END IF;
    IF s.type = 'list' THEN
      RAISE EXCEPTION 'a list has no order' USING ERRCODE = 'check_violation';
    END IF;
    IF s.type IN ('single_select', 'multi_select') THEN
      options := options || jsonb_build_object(s.id, app.base_option_order(s.id));
    ELSIF s.type IN ('person', 'created_by', 'updated_by') THEN
      joins := joins || format(' LEFT JOIN app.auth_user u%s ON u%1$s.id = %s::uuid', s.n, s.value);
    END IF;
    key := CASE
      WHEN s.type IN ('number', 'date') THEN s.value
      WHEN s.type = 'checkbox' THEN format('%s::integer::numeric', s.value)
      WHEN s.type IN ('created_at', 'updated_at') THEN format('extract(epoch FROM %s)', s.value)
      WHEN s.type = 'single_select' THEN format('($4 -> %L ->> %s)::numeric', s.id, s.value)
      WHEN s.type = 'multi_select' THEN
        format('(SELECT min(($4 -> %L ->> o.id)::numeric) FROM jsonb_array_elements_text(%s) o(id))', s.id, s.value)
      WHEN s.type IN ('person', 'created_by', 'updated_by') THEN format('left(u%s.name, 100) COLLATE "und-x-icu"', s.n)
      ELSE format('left(%s, 100) COLLATE "und-x-icu"', s.value)
    END;
    columns := columns || format(', %s AS k%s', key, s.n);
    keys := keys || format('h.k%s::text', s.n);
    ordering := ordering || format('h.k%s %s NULLS LAST, ', s.n, s.direction);
    IF request #>> ARRAY['after', 'keys', (s.n - 1)::text] IS NULL THEN
      same := same || format(' AND h.k%s IS NULL', s.n);
    ELSE
      bound := format('($1 #>> ''{after,keys,%s}'')::%s', s.n - 1,
        CASE WHEN s.type IN ('text', 'long_text', 'url', 'email', 'date', 'person', 'created_by', 'updated_by',
                             'link', 'hidden')
             THEN 'text' ELSE 'numeric' END);
      behind := behind || format(' OR (true%s AND (h.k%s %s %s OR h.k%2$s IS NULL))', same, s.n,
        CASE s.direction WHEN 'asc' THEN '>' ELSE '<' END, bound);
      same := same || format(' AND h.k%s = %s', s.n, bound);
    END IF;
  END LOOP;
  behind := CASE WHEN jsonb_typeof(request -> 'after') = 'object' THEN format(
    '%s OR (true%s AND (h.position, h.id) > (($1 #>> ''{after,position}'')::numeric, ($1 #>> ''{after,id}'')::uuid))',
    behind, same) ELSE 'true' END;

  joins := app.base_linked_joins(linked, conditions || columns) || joins;
  IF cardinality(linked) > 0 THEN
    PERFORM app.join_without_loops();
  END IF;

  -- OFFSET 0 has every key computed once per entry. Without keys the index gives the order. The
  -- documents are read again for the entries of the page alone.
  RETURN QUERY EXECUTE format($q$
    WITH hits AS MATERIALIZED (
      SELECT h.* FROM (SELECT e.id, e.position%1$s FROM %8$s%2$s WHERE e.table_id = $2%3$s%4$s) h
       WHERE %5$s ORDER BY %6$sh.position, h.id LIMIT ($1 ->> 'limit')::integer%9$s)
    SELECT e.id, e.version,
           CASE WHEN $1 ? 'fields'
                THEN (SELECT COALESCE(jsonb_object_agg(d.key, d.value), '{}') FROM jsonb_each(e.doc) d
                       WHERE $1 -> 'fields' ? d.key)
                ELSE e.doc END,
           e.description, e.created_at, e.created_by, e.updated_at, e.updated_by,
           jsonb_build_array(%7$s), h.position::text
      FROM hits h CROSS JOIN LATERAL (SELECT b.* FROM app.base_entry b WHERE b.id = h.id OFFSET 0) e
     ORDER BY %6$sh.position, h.id$q$,
    columns, joins, conditions, CASE columns WHEN '' THEN '' ELSE ' OFFSET 0' END, behind, ordering,
    array_to_string(keys, ', '), source,
    CASE WHEN request ? 'offset' THEN ' OFFSET ($1 ->> ''offset'')::integer' ELSE '' END)
    USING request, t, docs, options, results;
END;
$$;

-- As before, also with those results. hidden is then the number of entries whose result is not available.
CREATE OR REPLACE FUNCTION app.base_entry_summary(t uuid, request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  results    CONSTANT jsonb := request -> 'results';
  source     text;
  conditions text;
  docs       jsonb[];
  linked     app.base_linked[];
  f          record;
  columns    text := '';
  told       text[] := '{}';
  grouped    record;
  key_length integer;
  key        text;
  joins      text := '';
  ranking    text;
  grouping_sql text;
  hidden     bigint;
  -- Which entries have a link or a value in a list.
  sets       text := '';
  result     jsonb;
  groups     jsonb;
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  linked := app.base_linked_fields(t, ARRAY(
    SELECT c.entry ->> 'field' FROM app.base_filter_conditions(request) c
    UNION ALL SELECT a.id FROM jsonb_array_elements_text(COALESCE(request -> 'fields', '[]')) a(id)
    UNION ALL SELECT request #>> '{group,field}'));
  request := request - 'results';
  IF EXISTS (SELECT 1 FROM unnest(linked) l WHERE l.aggregation = 'formula' AND l.type <> 'hidden'
                AND (results ? l.field_id::text) IS NOT TRUE) THEN
    RAISE EXCEPTION 'the results of a formula are missing' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, request, linked) b;
  FOR f IN
    SELECT bf.id, COALESCE(l.type, bf.type) AS type, COALESCE(l.value, app.base_value_sql(bf.id, bf.type)) AS value, a.n,
           CASE WHEN bf.type <> 'formula' OR l.aggregation = 'formula' THEN l END AS link
      FROM jsonb_array_elements_text(COALESCE(request -> 'fields', '[]')) WITH ORDINALITY a(id, n)
      LEFT JOIN app.base_field bf ON bf.table_id = t AND bf.id::text = a.id
      LEFT JOIN unnest(linked) l ON l.field_id = bf.id
     ORDER BY a.n
  LOOP
    IF f.id IS NULL THEN
      RAISE EXCEPTION 'not a field of the table that has a summary' USING ERRCODE = 'check_violation';
    END IF;
    IF f.type IN ('link', 'list') THEN
      sets := sets || format(' LEFT JOIN (%s) f%s ON f%2$s.entry_id = e.id', app.base_linked_filled_sql(f.link), f.n);
      columns := columns || format(', f%s.filled AS v%1$s, f%1$s.hidden AS h%1$s', f.n);
    ELSE
      columns := columns || format(
        CASE WHEN f.type IN ('number', 'date', 'created_at', 'updated_at', 'hidden') THEN ', %s AS v%s'
             ELSE ', (%s IS NOT NULL) AS v%s' END, f.value, f.n);
      IF (f.link).field_id IS NOT NULL THEN
        columns := columns || format(', %I.hidden AS h%s', f.id, f.n);
      END IF;
    END IF;
    told := told || format(
      CASE WHEN f.type = 'number'
        THEN '%1$L, jsonb_build_object(''filled'', count(e.v%2$s), ''sum'', sum(e.v%2$s), ''average'', avg(e.v%2$s),
                                       ''min'', min(e.v%2$s), ''max'', max(e.v%2$s))'
           WHEN f.type IN ('date', 'created_at', 'updated_at', 'hidden')
        THEN '%1$L, jsonb_build_object(''filled'', count(e.v%2$s), ''min'', min(e.v%2$s), ''max'', max(e.v%2$s))'
        ELSE '%1$L, jsonb_build_object(''filled'', count(*) FILTER (WHERE e.v%2$s))' END
      || CASE WHEN (f.link).field_id IS NULL THEN ''
              ELSE ' || jsonb_build_object(''hidden'', COALESCE(sum(e.h%2$s), 0))' END, f.id, f.n);
  END LOOP;

  IF cardinality(linked) > 0 THEN
    PERFORM app.join_without_loops();
  END IF;

  -- OFFSET 0 has every value read once per entry.
  EXECUTE format($q$
    SELECT jsonb_build_object('count', count(*), 'summary', jsonb_build_object(%s), 'groups', '[]'::jsonb)
      FROM (SELECT 1%s FROM %s%s WHERE e.table_id = $2%s OFFSET 0) e$q$,
    array_to_string(told, ', '), columns, source, app.base_linked_joins(linked, conditions || columns) || sets,
    conditions)
    INTO result USING request, t, docs, NULL::jsonb, results;
  IF NOT request ? 'group' THEN
    RETURN result;
  END IF;

  SELECT bf.id, COALESCE(l.type, bf.type) AS type, COALESCE(l.value, app.base_value_sql(bf.id, bf.type)) AS value,
         CASE WHEN l.field_id IS NULL THEN format('e.%I', bf.type) ELSE l.value END AS moment,
         CASE WHEN bf.type <> 'formula' OR l.aggregation = 'formula' THEN l END AS link
    INTO grouped
    FROM app.base_field bf
    LEFT JOIN unnest(linked) l ON l.field_id = bf.id
   WHERE bf.table_id = t AND bf.id::text = request #>> '{group,field}';
  IF (grouped.type NOT IN ('long_text', 'list')) IS NOT TRUE THEN
    RAISE EXCEPTION 'not a field of the table that forms groups' USING ERRCODE = 'check_violation';
  END IF;
  IF (COALESCE(request #>> '{group,direction}', 'asc') IN ('asc', 'desc')) IS NOT TRUE THEN
    RAISE EXCEPTION 'the direction is asc or desc' USING ERRCODE = 'check_violation';
  END IF;
  key_length := CASE COALESCE(request #>> '{group,interval}', 'day')
    WHEN 'day' THEN 10 WHEN 'month' THEN 7 WHEN 'year' THEN 4 END;
  IF key_length IS NULL THEN
    RAISE EXCEPTION 'the interval is day, month or year' USING ERRCODE = 'check_violation';
  END IF;
  key := CASE
    WHEN grouped.type = 'date' THEN format('left(%s, %s)', grouped.value, key_length)
    WHEN grouped.type IN ('created_at', 'updated_at')
      THEN format('left(to_char(%s AT TIME ZONE ''UTC'', ''YYYY-MM-DD''), %s)', grouped.moment, key_length)
    WHEN grouped.type = 'person' THEN format('%s::uuid', grouped.value)
    WHEN grouped.type = 'multi_select' THEN 'o.id'
    WHEN grouped.type = 'link' THEN 'o.target_id'
    ELSE grouped.value
  END;
  IF grouped.type = 'multi_select' THEN
    joins := format(' LEFT JOIN LATERAL jsonb_array_elements_text(%s) o(id) ON true', grouped.value);
  ELSIF grouped.type = 'link' THEN
    joins := format(
      ' LEFT JOIN (SELECT r.entry_id, r.target_id, r.name FROM (%s) r WHERE r.visible) o ON o.entry_id = e.id',
      app.base_linked_rows_sql(grouped.link, false));
  END IF;
  ranking := CASE
    WHEN grouped.type IN ('single_select', 'multi_select') THEN '($4 ->> g.key)::numeric'
    WHEN grouped.type IN ('person', 'created_by', 'updated_by')
      THEN '(SELECT u.name FROM app.auth_user u WHERE u.id = g.key) COLLATE "und-x-icu"'
    WHEN grouped.type = 'link' THEN 'g.name COLLATE "und-x-icu"'
    WHEN grouped.type IN ('text', 'url', 'email') THEN 'g.key COLLATE "und-x-icu"'
    ELSE 'g.key'
  END;
  grouping_sql := format($q$SELECT e.key, count(*) AS count, jsonb_build_object(%s) AS summary%s
                          FROM (SELECT %s AS key%s FROM %s%s WHERE e.table_id = $2%s OFFSET 0) e
                         GROUP BY e.key$q$,
    array_to_string(told, ', '), CASE grouped.type WHEN 'link' THEN ', min(e.name) AS name' ELSE '' END,
    key, columns || CASE grouped.type WHEN 'link' THEN ', o.name' ELSE '' END, source,
    app.base_linked_joins(linked, conditions || columns || key) || sets || joins, conditions);
  IF grouped.type = 'link' AND ((grouped.link).link).other_kind = 'entry' THEN
    grouping_sql := format(
      'SELECT g.key, g.count, g.summary, n.value AS name FROM (%s) g LEFT JOIN %s n ON n.id = g.key', grouping_sql,
      app.base_linked_targets_sql(grouped.link, app.base_link_name_sql(((grouped.link).link).other_table_id), false));
  END IF;
  EXECUTE format($q$
    SELECT jsonb_agg(jsonb_build_object('value', r.key, 'count', r.count, 'summary', r.summary)%s ORDER BY r.rank)
      FROM (SELECT g.*, row_number() OVER (ORDER BY g.key IS NOT NULL, %s, g.key%s) AS rank
              FROM (%s) g
             ORDER BY rank LIMIT ($1 #>> '{group,limit}')::integer) r$q$,
    CASE grouped.type WHEN 'link' THEN ' || jsonb_build_object(''name'', r.name)' ELSE '' END,
    ranking || CASE request #>> '{group,direction}' WHEN 'desc' THEN ' DESC NULLS LAST' ELSE '' END,
    CASE request #>> '{group,direction}' WHEN 'desc' THEN ' DESC' ELSE '' END, grouping_sql)
    INTO groups USING request, t, docs, app.base_option_order(grouped.id), results;
  IF (grouped.link).field_id IS NOT NULL THEN
    EXECUTE format($q$
      SELECT count(*) FROM %s JOIN (%s) r ON r.entry_id = e.id%s
       WHERE NOT r.visible AND e.table_id = $2%s$q$,
      source, CASE (grouped.link).aggregation WHEN 'formula'
                THEN format('SELECT v.entry_id, v.hidden = 0 AS visible FROM (%s) v', app.base_linked_values_sql(grouped.link, false))
                ELSE app.base_linked_rows_sql(grouped.link, false) END, app.base_linked_joins(linked, conditions), conditions)
      INTO hidden USING request, t, docs, NULL::jsonb, results;
    result := result || jsonb_build_object('hidden', hidden);
  END IF;
  RETURN result || jsonb_build_object('groups', COALESCE(groups, '[]'));
END;
$$;

-- A saved view of the entries of a table can also be a chart or a single number, which the database calculates.
ALTER TABLE app.base_view DROP CONSTRAINT base_view_presentation_check;
ALTER TABLE app.base_view ADD CONSTRAINT base_view_presentation_check
  CHECK (presentation IN ('table', 'list', 'gallery', 'board', 'chart'));

-- Internal helpers.

-- Where the days, weeks, months and years of the times in the entries of a table begin.
CREATE FUNCTION app.base_zone(t uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.zone_or_default((SELECT b.time_zone FROM app.base_table bt JOIN app.base b ON b.id = bt.base_id WHERE bt.id = t))
$$;

-- How the entries e of a table form the groups that wanted asks for: the key of an entry, what has to be joined under
-- this alias, where one entry can have several keys, and the order of a group g by its key and name, with
-- the order of the options as $4. A period is YYYY-MM-DD, YYYY-Www for the week of ISO 8601, YYYY-MM or YYYY.
CREATE FUNCTION app.base_group_sql(
  t uuid, linked app.base_linked[], wanted jsonb, alias text,
  OUT field uuid, OUT type text, OUT link app.base_linked, OUT key text, OUT joins text, OUT ranking text
)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g      record;
  period CONSTANT text := CASE COALESCE(wanted ->> 'interval', 'day')
    WHEN 'day' THEN 'YYYY-MM-DD' WHEN 'week' THEN 'IYYY-"W"IW' WHEN 'month' THEN 'YYYY-MM' WHEN 'year' THEN 'YYYY' END;
BEGIN
  SELECT bf.id, COALESCE(l.type, bf.type) AS type, COALESCE(l.value, app.base_value_sql(bf.id, bf.type)) AS value,
         CASE WHEN l.field_id IS NULL THEN format('e.%I', bf.type) ELSE l.value END AS moment,
         CASE WHEN bf.type <> 'formula' OR l.aggregation = 'formula' THEN l END AS link
    INTO g
    FROM app.base_field bf
    LEFT JOIN unnest(linked) l ON l.field_id = bf.id
   WHERE bf.table_id = t AND bf.id::text = wanted ->> 'field';
  IF (g.type NOT IN ('long_text', 'list')) IS NOT TRUE THEN
    RAISE EXCEPTION 'not a field of the table that forms groups' USING ERRCODE = 'check_violation';
  END IF;
  IF period IS NULL THEN
    RAISE EXCEPTION 'the interval is day, week, month or year' USING ERRCODE = 'check_violation';
  END IF;
  field := g.id;
  type := g.type;
  link := g.link;
  key := CASE
    WHEN g.type = 'date' AND period LIKE 'I%' THEN format('to_char((%s)::date, %L)', g.value, period)
    WHEN g.type = 'date' THEN format('left(%s, %s)', g.value, length(period))
    WHEN g.type IN ('created_at', 'updated_at')
      THEN format('to_char(%s AT TIME ZONE %L, %L)', g.moment, app.base_zone(t), period)
    WHEN g.type = 'person' THEN format('%s::uuid', g.value)
    WHEN g.type = 'multi_select' THEN format('%I.id', alias)
    WHEN g.type = 'link' THEN format('%I.target_id', alias)
    ELSE g.value
  END;
  joins := CASE g.type
    WHEN 'multi_select' THEN format(' LEFT JOIN LATERAL jsonb_array_elements_text(%s) %I(id) ON true', g.value, alias)
    WHEN 'link' THEN format(
      ' LEFT JOIN (SELECT r.entry_id, r.target_id, r.name FROM (%s) r WHERE r.visible) %I ON %2$I.entry_id = e.id',
      app.base_linked_rows_sql(g.link, false), alias)
    ELSE '' END;
  ranking := CASE
    WHEN g.type IN ('single_select', 'multi_select') THEN '($4 ->> g.key)::numeric'
    WHEN g.type IN ('person', 'created_by', 'updated_by')
      THEN '(SELECT u.name FROM app.auth_user u WHERE u.id = g.key) COLLATE "und-x-icu"'
    WHEN g.type = 'link' THEN 'g.name COLLATE "und-x-icu"'
    WHEN g.type IN ('text', 'url', 'email') THEN 'g.key COLLATE "und-x-icu"'
    ELSE 'g.key'
  END;
END;
$$;

-- What the groups by this field lack: links to what the account does not see, 1 for any number of them into a
-- personal area, or entries whose result is not available.
CREATE FUNCTION app.count_hidden_in_groups(
  link app.base_linked, t uuid, request jsonb, source text, conditions text, linked app.base_linked[], docs jsonb[],
  results jsonb
) RETURNS bigint
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  hidden bigint;
BEGIN
  EXECUTE format($q$
    SELECT count(*) FROM %s JOIN (%s) r ON r.entry_id = e.id%s
     WHERE NOT r.visible AND e.table_id = $2%s$q$,
    source, CASE link.aggregation WHEN 'formula'
              THEN format('SELECT v.entry_id, v.hidden = 0 AS visible FROM (%s) v', app.base_linked_values_sql(link, false))
              ELSE app.base_linked_rows_sql(link, false) END, app.base_linked_joins(linked, conditions), conditions)
    INTO hidden USING request, t, docs, NULL::jsonb, results;
  RETURN CASE WHEN app.is_concealed_end(link.link) THEN LEAST(hidden, 1) ELSE hidden END;
END;
$$;

-- As before, but a day begins in the time zone of the base that is asked, and besides finds what has a value that is
-- none of these.
DROP FUNCTION app.base_matching_sql(text, uuid, text, text, text, jsonb, text, jsonb[]);
CREATE FUNCTION app.base_matching_sql(
  entry text, field uuid, type text, value text, op text, given jsonb, path text, zone text, INOUT docs jsonb[],
  OUT matching text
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
  ELSIF op = 'besides' THEN
    matching := CASE type
      WHEN 'multi_select' THEN format(
        'EXISTS (SELECT 1 FROM jsonb_array_elements_text(%s) i(item)
                  WHERE i.item <> ALL (ARRAY(SELECT v.item FROM jsonb_array_elements_text($1 #> ''{%s}'') v(item))))', value, path)
      ELSE format(
        '(%s)::%s <> ALL (ARRAY(SELECT v.item::%2$s FROM jsonb_array_elements_text($1 #> ''{%3$s}'') v(item)))', value,
        CASE WHEN type = 'number' THEN 'numeric' WHEN type = 'checkbox' THEN 'boolean'
             WHEN type IN ('person', 'created_by', 'updated_by') THEN 'uuid' ELSE 'text' END, path) END;
  ELSIF op = 'contains' THEN
    SELECT string_agg(format('strpos(lower(%s), lower($1 #>> ''{%s,%s}'')) > 0', value, path, v.n - 1), ' OR ')
      INTO matching
      FROM jsonb_array_elements(given) WITH ORDINALITY v(item, n);
  ELSIF type IN ('created_at', 'updated_at') OR (result #>> '{of,time}')::boolean THEN
    moment := CASE WHEN type = 'multi_select' THEN 'i.item::timestamptz'
                   WHEN entry IS NULL OR result IS NOT NULL THEN value ELSE format('%I.%I', entry, type) END;
    SELECT string_agg(
             CASE WHEN v.item ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                  THEN format('(%s AT TIME ZONE %L)::date %s ($1 #>> ''{%s,%s}'')::date',
                              moment, zone, symbol, path, v.n - 1)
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
    IF result IS NOT NULL OR EXISTS (SELECT 1 FROM app.base_field_with_trash f
                                      WHERE f.id = field AND f.conversion_id IS NOT NULL) THEN
      matching := format('%s AND %s IS NOT NULL', matching, value);
    END IF;
  END IF;
  matching := COALESCE(matching, 'false');
END;
$$;
REVOKE EXECUTE ON FUNCTION app.base_zone(uuid), app.base_group_sql(uuid, app.base_linked[], jsonb, text),
  app.count_hidden_in_groups(app.base_linked, uuid, jsonb, text, text, app.base_linked[], jsonb[], jsonb),
  app.base_matching_sql(text, uuid, text, text, text, jsonb, text, text, jsonb[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.base_filter_sql(
  t uuid, request jsonb, linked app.base_linked[], OUT source text, OUT conditions text, OUT docs jsonb[]
)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c record;
  matching text;
  -- The links of the entry to what has a value, and those that match.
  filled text;
  hits text;
  ids text;
  term text;
  -- The entries that a link or list under an "or" finds, each set read once and joined to e.
  sets text := '';
  n integer := 0;
  zone CONSTANT text := app.base_zone(t);
BEGIN
  source := 'app.base_entry e';
  conditions := '';
  docs := '{}';
  FOR c IN
    SELECT f.id, COALESCE(l.type, f.type) AS type, COALESCE(l.value, app.base_value_sql(f.id, f.type)) AS value, l AS link,
           CASE WHEN l.field_id IS NULL THEN 'e' END AS entry, a.entry ->> 'op' AS op,
           a.entry -> 'values' AS given, a.path || ',values' AS path, a.joined, a.opening, a.closing
      FROM app.base_filter_conditions(request) a
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = a.entry ->> 'field'
      LEFT JOIN unnest(linked) l ON l.field_id = f.id
     ORDER BY a.n
  LOOP
    IF c.id IS NULL THEN
      RAISE EXCEPTION 'not a field of the table' USING ERRCODE = 'check_violation';
    END IF;
    IF (CASE WHEN jsonb_typeof(c.given) IS DISTINCT FROM 'array' THEN false
             WHEN (c.link).aggregation = 'file' THEN c.op IN ('eq', 'ne') AND c.given <@ '[null]'
             WHEN c.op IN ('eq', 'ne') THEN true
             WHEN c.op = 'besides' THEN c.type NOT IN ('long_text', 'list', 'date', 'created_at', 'updated_at')
             WHEN c.op = 'contains' THEN c.type IN ('text', 'long_text', 'url', 'email', 'hidden')
             WHEN c.op IN ('lt', 'lte', 'gt', 'gte') THEN
               c.type IN ('number', 'date', 'created_at', 'updated_at', 'hidden') AND jsonb_array_length(c.given) = 1
        END) IS NOT TRUE THEN
      RAISE EXCEPTION 'the comparison does not fit the field' USING ERRCODE = 'check_violation';
    END IF;

    IF c.type IN ('link', 'list') THEN
      IF c.type = 'link' THEN
        ids := format(
          'ARRAY(SELECT v.id::uuid FROM jsonb_array_elements_text($1 #> ''{%s}'') v(id) WHERE v.id IS NOT NULL)', c.path);
        filled := format('(%s) r WHERE r.visible', app.base_linked_rows_sql(c.link, false));
        hits := CASE c.op WHEN 'besides' THEN format('%s AND r.target_id <> ALL (%s)', filled, ids)
                          ELSE format('(%s) r WHERE r.visible', app.base_linked_rows_sql(c.link, false, ids)) END;
        matching := format('r.target_id = ANY (%s)', ids);
      ELSIF (c.link).aggregation = 'file' THEN
        filled := format('(%s) r WHERE r.visible', app.base_linked_rows_sql(c.link, false));
        hits := filled;
        matching := 'false';
      ELSE
        filled := app.base_value_sql((c.link).target_id, (c.link).target_type, 'x');
        SELECT m.docs, m.matching INTO docs, matching
          FROM app.base_matching_sql('x', (c.link).target_id, (c.link).target_type, filled, c.op, c.given, c.path, zone, docs) m;
        filled := format('(%s) r JOIN app.base_entry x ON x.id = r.target_id WHERE r.visible AND %s IS NOT NULL',
                         app.base_linked_rows_sql(c.link, false), filled);
        hits := format('(%s) r JOIN app.base_entry x ON x.id = r.target_id WHERE r.visible AND (%s)',
                       app.base_linked_rows_sql(c.link, false), matching);
      END IF;
      -- An EXISTS under an OR would run once per entry, because PostgreSQL makes no join of it.
      IF c.joined THEN
        n := n + 1;
        IF c.given @> '[null]' THEN
          sets := sets || format(
            ' LEFT JOIN (SELECT r.entry_id, bool_or(%s) IS TRUE AS hit FROM %s GROUP BY r.entry_id) m%s ON m%3$s.entry_id = e.id',
            matching, filled, n);
          term := format(CASE c.op WHEN 'ne' THEN 'm%s.hit IS FALSE' ELSE 'm%1$s.entry_id IS NULL OR m%1$s.hit' END, n);
        ELSE
          sets := sets || format(
            ' LEFT JOIN (SELECT DISTINCT r.entry_id FROM %s) m%s ON m%2$s.entry_id = e.id', hits, n);
          term := format(CASE c.op WHEN 'ne' THEN 'm%s.entry_id IS NULL' ELSE 'm%s.entry_id IS NOT NULL' END, n);
        END IF;
        conditions := conditions || c.opening || format('(%s)', term) || c.closing;
      ELSIF c.op = 'ne' THEN
        IF NOT c.given <@ '[null]' THEN
          conditions := conditions || format(' AND NOT EXISTS (SELECT 1 FROM %s AND r.entry_id = e.id)', hits);
        END IF;
        IF c.given @> '[null]' THEN
          conditions := conditions || format(' AND EXISTS (SELECT 1 FROM %s AND r.entry_id = e.id)', filled);
        END IF;
      ELSIF c.given <@ '[null]' THEN
        conditions := conditions || CASE c.given WHEN '[]' THEN ' AND false'
          ELSE format(' AND NOT EXISTS (SELECT 1 FROM %s AND r.entry_id = e.id)', filled) END;
      ELSIF c.given @> '[null]' THEN
        conditions := conditions || format(
          ' AND NOT EXISTS (SELECT 1 FROM (SELECT r.entry_id FROM %s GROUP BY r.entry_id HAVING bool_or(%s) IS NOT TRUE) r
                             WHERE r.entry_id = e.id)', filled, matching);
      ELSIF c.type = 'link' AND source = 'app.base_entry e' THEN
        source := format('(SELECT DISTINCT r.entry_id FROM %s) s
          CROSS JOIN LATERAL (SELECT b.* FROM app.base_entry b WHERE b.id = s.entry_id OFFSET 0) e', hits);
      ELSE
        conditions := conditions || format(' AND EXISTS (SELECT 1 FROM %s AND r.entry_id = e.id)', hits);
      END IF;
      CONTINUE;
    END IF;

    SELECT m.docs, m.matching INTO docs, matching
      FROM app.base_matching_sql(c.entry, c.id, c.type, c.value, c.op, c.given, c.path, zone, docs) m;
    IF c.op IN ('eq', 'ne') AND c.given @> '[null]' THEN
      matching := format('%s OR %s IS NULL', matching, c.value);
    END IF;
    conditions := conditions || c.opening
      || format(CASE c.op WHEN 'ne' THEN '(%s) IS NOT TRUE' ELSE '(%s)' END, matching) || c.closing;
  END LOOP;
  source := source || sets;
END;
$$;

-- As before, with weeks as groups and with times in the time zone of the base.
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
              WHEN app.is_concealed_end((f.link).link) THEN ' || jsonb_build_object(''hidden'', COALESCE(max(e.h%2$s), 0))'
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

  IF (COALESCE(request #>> '{group,direction}', 'asc') IN ('asc', 'desc')) IS NOT TRUE THEN
    RAISE EXCEPTION 'the direction is asc or desc' USING ERRCODE = 'check_violation';
  END IF;
  SELECT g.* INTO grouped FROM app.base_group_sql(t, linked, request -> 'group', 'o') g;
  grouping_sql := format($q$SELECT e.key, count(*) AS count, jsonb_build_object(%s) AS summary%s
                          FROM (SELECT %s AS key%s FROM %s%s WHERE e.table_id = $2%s OFFSET 0) e
                         GROUP BY e.key$q$,
    array_to_string(told, ', '), CASE grouped.type WHEN 'link' THEN ', min(e.name) AS name' ELSE '' END,
    grouped.key, columns || CASE grouped.type WHEN 'link' THEN ', o.name' ELSE '' END, source,
    app.base_linked_joins(linked, conditions || columns || grouped.key) || sets || grouped.joins, conditions);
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
    grouped.ranking || CASE request #>> '{group,direction}' WHEN 'desc' THEN ' DESC NULLS LAST' ELSE '' END,
    CASE request #>> '{group,direction}' WHEN 'desc' THEN ' DESC' ELSE '' END, grouping_sql)
    INTO groups USING request, t, docs, app.base_option_order(grouped.field), results;
  IF (grouped.link).field_id IS NOT NULL THEN
    hidden := app.count_hidden_in_groups(grouped.link, t, request, source, conditions, linked, docs, results);
    result := result || jsonb_build_object('hidden', hidden);
  END IF;
  RETURN result || jsonb_build_object('groups', COALESCE(groups, '[]'));
END;
$$;

-- What a chart of the entries draws, from the same request as app.base_entry_summary: measure is count, or sum or average
-- of the one field in fields, group and second have the number of parts that stand alone as most. The others form one
-- rest, in which an entry counts once: of periods all before the latest ones, else those that come to least.
-- Beside count and summary of all entries: each group in its order, the empty one and the rest last, with the number
-- of its part, which cells name as [part, second part, count, amount]. Nothing without the right to see the table.
CREATE FUNCTION app.base_entry_chart(t uuid, request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  results    CONSTANT jsonb := request -> 'results';
  result     jsonb := app.base_entry_summary(t, request - '{group,second}'::text[]);
  source     text;
  conditions text;
  docs       jsonb[];
  linked     app.base_linked[];
  value      text := 'NULL::numeric';
  amount     CONSTANT text := CASE request ->> 'measure'
    WHEN 'count' THEN 'count(*)' WHEN 'sum' THEN 'sum(h.v)' WHEN 'average' THEN 'avg(h.v)' END;
  name       text;
  g          record;
  options    jsonb := '{}';
  hidden     jsonb := '{}';
  keys       text := '';
  joins      text := '';
  -- The groups of which an entry can have several.
  several    text[];
  -- Where the other one is among them, an entry has the same key more than once.
  once       text;
  -- For each group how its keys are ranked, and what the answer tells of it.
  ranks      text := '';
  told       text := '';
  drawn      jsonb;
BEGIN
  IF result IS NULL THEN
    RETURN NULL;
  END IF;
  IF amount IS NULL THEN
    RAISE EXCEPTION 'the measure is count, sum or average' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT request ? 'group' THEN
    RETURN result;
  END IF;
  linked := app.base_linked_fields(t, ARRAY(
    SELECT c.entry ->> 'field' FROM app.base_filter_conditions(request) c
    UNION ALL SELECT a.id FROM jsonb_array_elements_text(COALESCE(request -> 'fields', '[]')) a(id)
    UNION ALL SELECT request #>> '{group,field}'
    UNION ALL SELECT request #>> '{second,field}'));
  request := request - 'results';
  IF EXISTS (SELECT 1 FROM unnest(linked) l WHERE l.aggregation = 'formula' AND l.type <> 'hidden'
                AND (results ? l.field_id::text) IS NOT TRUE) THEN
    RAISE EXCEPTION 'the results of a formula are missing' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, request, linked) b;
  IF request ->> 'measure' <> 'count' THEN
    value := (
      SELECT CASE COALESCE(l.type, f.type) WHEN 'number' THEN COALESCE(l.value, app.base_value_sql(f.id, f.type))
                                           WHEN 'hidden' THEN 'NULL::numeric' END
        FROM app.base_field f LEFT JOIN unnest(linked) l ON l.field_id = f.id
       WHERE f.table_id = t AND f.id::text = request #>> '{fields,0}');
    IF value IS NULL THEN
      RAISE EXCEPTION 'not a number of the table' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  several := ARRAY(
    SELECT s.name
      FROM unnest(ARRAY['group', 'second']) s(name)
      JOIN app.base_field f ON f.table_id = t AND f.id::text = request #>> ARRAY[s.name, 'field']
      LEFT JOIN unnest(linked) l ON l.field_id = f.id
     WHERE COALESCE(l.type, f.type) IN ('multi_select', 'link'));
  -- Always, because the number of keys is as unknown to PostgreSQL as that of the entries.
  PERFORM app.join_without_loops();

  FOREACH name IN ARRAY ARRAY['group', 'second'] LOOP
    CONTINUE WHEN NOT request ? name;
    IF (COALESCE(request #>> ARRAY[name, 'direction'], 'asc') IN ('asc', 'desc')
        AND (request #>> ARRAY[name, 'most'])::integer > 0) IS NOT TRUE THEN
      RAISE EXCEPTION 'the direction is asc or desc, with at least one part' USING ERRCODE = 'check_violation';
    END IF;
    SELECT b.* INTO g FROM app.base_group_sql(t, linked, request -> name, 'of_' || name) b;
    once := CASE WHEN several <@ ARRAY[name] THEN '' ELSE 'DISTINCT' END;
    keys := keys || format(', %s AS %I', g.key, name);
    joins := joins || g.joins;
    options := options || app.base_option_order(g.field);
    IF (g.link).field_id IS NOT NULL THEN
      hidden := hidden || jsonb_build_object(
        name, app.count_hidden_in_groups(g.link, t, request, source, conditions, linked, docs, results));
    END IF;
    ranks := ranks || format($q$,
      %1$I AS MATERIALIZED (
        SELECT g.key, row_number() OVER (ORDER BY %2$s, g.key) AS n
          FROM (SELECT h.%3$I AS key, %4$s AS amount FROM (SELECT %5$s h.id, h.v, h.%3$I FROM held h) h
                 WHERE h.%3$I IS NOT NULL GROUP BY h.%3$I) g)$q$,
      name || '_ranks',
      CASE WHEN g.type IN ('date', 'created_at', 'updated_at') THEN 'g.key DESC' ELSE 'g.amount DESC NULLS LAST' END
        -- What comes to the same in their own order, but links have no name yet.
        || CASE g.type WHEN 'link' THEN '' ELSE ', ' || g.ranking END,
      name, amount, once);
    told := told || format($q$, %1$L, (
      SELECT jsonb_agg(jsonb_build_object('part', p.part, 'count', p.count, 'amount', p.amount) || CASE
               WHEN p.part > %2$s THEN jsonb_build_object('combined', (SELECT count(*) FROM %3$I) - %2$s)
               ELSE jsonb_build_object('value', g.key%4$s) END
               ORDER BY p.part > %2$s, p.part = 0, %5$s, g.key%6$s)
        FROM (SELECT h.%7$I AS part, count(*) AS count, %8$s AS amount
                FROM (SELECT %11$s h.id, h.v, h.%7$I FROM placed h) h GROUP BY h.%7$I) p
        LEFT JOIN (SELECT r.key, r.n%9$s FROM (SELECT k.*, k.key AS target_id FROM %3$I k WHERE k.n <= %2$s) r%10$s) g
          ON g.n = p.part)$q$,
      name, (request #>> ARRAY[name, 'most'])::integer, name || '_ranks',
      CASE g.type WHEN 'link' THEN ', ''name'', g.name' ELSE '' END,
      g.ranking || CASE request #>> ARRAY[name, 'direction'] WHEN 'desc' THEN ' DESC NULLS LAST' ELSE '' END,
      CASE request #>> ARRAY[name, 'direction'] WHEN 'desc' THEN ' DESC' ELSE '' END, name, amount,
      CASE WHEN g.type <> 'link' THEN '' WHEN ((g.link).link).other_kind = 'entry' THEN ', x.value AS name'
           ELSE ', x.name' END,
      CASE WHEN g.type <> 'link' THEN ''
           WHEN ((g.link).link).other_kind = 'entry' THEN format(' LEFT JOIN %s x ON true', app.base_linked_targets_sql(
             g.link, app.base_link_name_sql(((g.link).link).other_table_id), true))
           ELSE format(' LEFT JOIN app.base_link_targets(%L, %L, ARRAY(SELECT k.key FROM %I k WHERE k.n <= %s)) x ON x.id = r.key',
                       (g.link).workspace_id, ((g.link).link).other_kind, name || '_ranks',
                       (request #>> ARRAY[name, 'most'])::integer) END, once);
  END LOOP;

  EXECUTE format($q$
    WITH held AS MATERIALIZED (
      SELECT e.id, %1$s AS v%2$s FROM %3$s%4$s WHERE e.table_id = $2%5$s)%6$s,
      -- 0 without a value, one more than stand alone for the rest.
      placed AS MATERIALIZED (
        SELECT %11$s h.id, h.v%7$s FROM held h%8$s)
    SELECT jsonb_build_object('cells', %9$s%10$s)$q$,
    value, keys, source, app.base_linked_joins(linked, conditions || value || keys) || joins, conditions, ranks,
    (SELECT string_agg(format(', LEAST(COALESCE(%I.n, 0), %s)::integer AS %I', s || '_ranks',
                              (request #>> ARRAY[s, 'most'])::integer + 1, s), '' ORDER BY s)
       FROM unnest(ARRAY['group', 'second']) s WHERE request ? s),
    (SELECT string_agg(format(' LEFT JOIN %1$I ON %1$I.key = h.%2$I', s || '_ranks', s), '' ORDER BY s)
       FROM unnest(ARRAY['group', 'second']) s WHERE request ? s),
    CASE WHEN request ? 'second' THEN format(
      '(SELECT jsonb_agg(jsonb_build_array(c."group", c.second, c.count, c.amount))
          FROM (SELECT h."group", h.second, count(*) AS count, %s AS amount FROM placed h GROUP BY 1, 2) c)', amount)
      ELSE 'NULL' END, told, CASE several WHEN '{}' THEN '' ELSE 'DISTINCT' END)
    INTO drawn USING request, t, docs, options, results;
  RETURN result || drawn || jsonb_build_object('hidden', hidden);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.base_entry_chart(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.base_entry_chart(uuid, jsonb) TO buketz_app;

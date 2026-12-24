-- Filters with "and" and "or", places of a list by their number, and how many entries have a value.

-- The conditions of a request in their order. filter is a list, all of which have to hold, or
-- {match, conditions}, with match all or any, whose conditions are such ones or groups of them, one
-- level deep. A group without conditions counts as left out. within is a list of further ones that
-- hold as well.
--
-- path is where the condition is in the request. joined: it stands under an "or" with others.
-- opening and closing put its SQL behind that of the one before it.
CREATE FUNCTION app.base_filter_conditions(request jsonb)
  RETURNS TABLE (n bigint, entry jsonb, path text, joined boolean, opening text, closing text)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  filter CONSTANT jsonb := COALESCE(request -> 'filter', '[]');
BEGIN
  IF jsonb_typeof(filter) <> 'object' THEN
    RETURN QUERY SELECT a.n, a.entry, format('filter,%s', a.n - 1), false, ' AND ', ''
                   FROM jsonb_array_elements(filter) WITH ORDINALITY a(entry, n);
  ELSE
    IF EXISTS (SELECT 1 FROM (SELECT filter UNION ALL SELECT p.part FROM jsonb_path_query(filter, '$.conditions[*]') p(part)
                               WHERE p.part ? 'conditions') g(part)
                WHERE (g.part ->> 'match' IN ('all', 'any') AND jsonb_typeof(g.part -> 'conditions') = 'array') IS NOT TRUE) THEN
      RAISE EXCEPTION 'a filter matches all or any of its conditions' USING ERRCODE = 'check_violation';
    END IF;
    RETURN QUERY
      SELECT row_number() OVER (ORDER BY c.part, c.place), c.entry, c.path, x.outer_any OR x.inner_any,
             CASE WHEN c.place > 1 THEN CASE WHEN x.inner_any THEN ' OR ' ELSE ' AND ' END
                  WHEN x.outer_any THEN CASE c.part WHEN c.first THEN ' AND ((' ELSE ' OR (' END
                  WHEN x.inner_any THEN ' AND (' ELSE ' AND ' END,
             CASE WHEN c.place < c.size THEN ''
                  WHEN x.outer_any THEN CASE c.part WHEN c.last THEN '))' ELSE ')' END
                  WHEN x.inner_any THEN ')' ELSE '' END
        FROM (SELECT p.n AS part, i.n AS place, i.entry, p.part ->> 'match' AS match,
                     format('filter,conditions,%s', p.n - 1)
                       || CASE WHEN p.part ? 'conditions' THEN format(',conditions,%s', i.n - 1) ELSE '' END AS path,
                     count(*) OVER (PARTITION BY p.n) AS size, min(p.n) OVER () AS first, max(p.n) OVER () AS last
                FROM jsonb_array_elements(filter -> 'conditions') WITH ORDINALITY p(part, n)
               CROSS JOIN LATERAL jsonb_array_elements(
                 CASE WHEN p.part ? 'conditions' THEN p.part -> 'conditions' ELSE jsonb_build_array(p.part) END)
                 WITH ORDINALITY i(entry, n)) c
       CROSS JOIN LATERAL (SELECT filter ->> 'match' = 'any' AND c.first < c.last AS outer_any,
                                  COALESCE(c.match = 'any', false) AND c.size > 1 AS inner_any) x;
  END IF;
  RETURN QUERY SELECT 1000000 + a.n, a.entry, format('within,%s', a.n - 1), false, ' AND ', ''
                 FROM jsonb_array_elements(COALESCE(request -> 'within', '[]')) WITH ORDINALITY a(entry, n);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.base_filter_conditions(jsonb) FROM PUBLIC;

-- As before, for the conditions of a request instead of a list of them. source also joins what the
-- conditions under an "or" need.
DROP FUNCTION app.base_filter_sql(uuid, jsonb, app.base_linked[]);
CREATE FUNCTION app.base_filter_sql(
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
             WHEN c.op IN ('eq', 'ne') THEN true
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
        hits := format('(%s) r WHERE r.visible', app.base_linked_rows_sql(c.link, false, ids));
        matching := format('r.target_id = ANY (%s)', ids);
      ELSE
        filled := app.base_value_sql((c.link).target_id, (c.link).target_type, 'x');
        SELECT m.docs, m.matching INTO docs, matching
          FROM app.base_matching_sql('x', (c.link).target_id, (c.link).target_type, filled, c.op, c.given, c.path, docs) m;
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
      FROM app.base_matching_sql(c.entry, c.id, c.type, c.value, c.op, c.given, c.path, docs) m;
    IF c.op IN ('eq', 'ne') AND c.given @> '[null]' THEN
      matching := format('%s OR %s IS NULL', matching, c.value);
    END IF;
    conditions := conditions || c.opening
      || format(CASE c.op WHEN 'ne' THEN '(%s) IS NOT TRUE' ELSE '(%s)' END, matching) || c.closing;
  END LOOP;
  source := source || sets;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.base_filter_sql(uuid, jsonb, app.base_linked[]) FROM PUBLIC;

-- The entries with links in a field of type link, or through one in a list, as (entry_id, filled,
-- hidden): whether a filter for any value finds them, and the number of targets the account does not see.
CREATE FUNCTION app.base_linked_filled_sql(l app.base_linked) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE l.type WHEN 'link'
    THEN format('SELECT r.entry_id, bool_or(r.visible) AS filled, count(*) FILTER (WHERE NOT r.visible) AS hidden
                   FROM (%s) r GROUP BY r.entry_id', app.base_linked_rows_sql(l, false))
    ELSE format('SELECT r.entry_id, bool_or(x.value IS NOT NULL) AS filled, 0 AS hidden
                   FROM (%s) r JOIN %s x ON x.id = r.target_id GROUP BY r.entry_id',
                app.base_linked_rows_sql(l, false),
                app.base_linked_targets_sql(l, app.base_value_sql(l.target_id, l.target_type, 'x'), false)) END
$$;
REVOKE EXECUTE ON FUNCTION app.base_linked_filled_sql(app.base_linked) FROM PUBLIC;

-- As before. With offset the page starts behind that many entries.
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
    USING request, t, docs, options;
END;
$$;

-- As before, for fields of every type: filled is how many entries have a value, and those without a
-- size have nothing else. The direction of a group is asc or desc, the empty value always comes first.
CREATE OR REPLACE FUNCTION app.base_entry_summary(t uuid, request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  source     text;
  conditions text;
  docs       jsonb[];
  linked     app.base_linked[];
  f          record;
  columns    text := '';
  results    text[] := '{}';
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
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, request, linked) b;
  FOR f IN
    SELECT bf.id, COALESCE(l.type, bf.type) AS type, COALESCE(l.value, app.base_value_sql(bf.id, bf.type)) AS value, a.n,
           l AS link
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
    results := results || format(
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
    array_to_string(results, ', '), columns, source, app.base_linked_joins(linked, conditions || columns) || sets,
    conditions)
    INTO result USING request, t, docs;
  IF NOT request ? 'group' THEN
    RETURN result;
  END IF;

  SELECT bf.id, COALESCE(l.type, bf.type) AS type, COALESCE(l.value, app.base_value_sql(bf.id, bf.type)) AS value,
         CASE WHEN l.field_id IS NULL THEN format('e.%I', bf.type) ELSE l.value END AS moment, l AS link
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
    array_to_string(results, ', '), CASE grouped.type WHEN 'link' THEN ', min(e.name) AS name' ELSE '' END,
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
    INTO groups USING request, t, docs, app.base_option_order(grouped.id);
  IF (grouped.link).field_id IS NOT NULL THEN
    EXECUTE format($q$
      SELECT count(*) FROM %s JOIN (%s) r ON r.entry_id = e.id%s
       WHERE NOT r.visible AND e.table_id = $2%s$q$,
      source, app.base_linked_rows_sql(grouped.link, false), app.base_linked_joins(linked, conditions), conditions)
      INTO hidden USING request, t, docs;
    result := result || jsonb_build_object('hidden', hidden);
  END IF;
  RETURN result || jsonb_build_object('groups', COALESCE(groups, '[]'));
END;
$$;

-- Reading the entries of a table: one page, and how many there are with their groups and summaries.
-- Both functions ask once whether the account may see the base, where a policy would keep PostgreSQL
-- from using the index on the documents, and tell nothing without that right.
--
-- They build their statement, because fields and comparisons differ from call to call. Into its text
-- goes nothing of the request itself: ids and types come from app.base_field, everything else is
-- one of the words written here or the place of a value in the request. The parameters of every
-- statement are $1 the request, $2 the table, $3 the documents to look for, $4 orders of options.

-- The value of a field at the entry e, NULL for an empty one. Times as exact as the API tells them.
CREATE FUNCTION app.base_value_sql(field uuid, type text) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN type = 'number' THEN format('(e.doc -> %L)::numeric', field)
    WHEN type = 'checkbox' THEN format('(e.doc -> %L)::boolean', field)
    WHEN type = 'multi_select' THEN format('(e.doc -> %L)', field)
    WHEN type = 'date' THEN format('((e.doc ->> %L) COLLATE "C")', field)
    WHEN type IN ('created_at', 'updated_at') THEN format('date_trunc(''milliseconds'', e.%I)', type)
    WHEN type IN ('created_by', 'updated_by') THEN format('e.%I', type)
    ELSE format('(e.doc ->> %L)', field)
  END
$$;
REVOKE EXECUTE ON FUNCTION app.base_value_sql(uuid, text) FROM PUBLIC;

-- The places of the options of a field in its order, by id.
CREATE FUNCTION app.base_option_order(field uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(jsonb_object_agg(o.id, o.position), '{}')
    FROM app.base_field_option o WHERE o.field_id = base_option_order.field
$$;
REVOKE EXECUTE ON FUNCTION app.base_option_order(uuid) FROM PUBLIC;

-- The conditions of request.filter on the entry e, each starting with AND: [{ field, op, values }].
-- eq: one of the values, ne: none of them, contains: one of the texts. null among the values of eq
-- and ne is the empty value. lt, lte, gt and gte take one value. A date compared with a time is the
-- whole day in UTC.
CREATE FUNCTION app.base_filter_sql(t uuid, filter jsonb, OUT conditions text, OUT docs jsonb[])
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c record;
  symbol text;
  matching text;
  known integer;
BEGIN
  conditions := '';
  docs := '{}';
  FOR c IN
    SELECT f.id, f.type, app.base_value_sql(f.id, f.type) AS value, a.entry ->> 'op' AS op,
           a.entry -> 'values' AS given, format('filter,%s,values', a.n - 1) AS path
      FROM jsonb_array_elements(filter) WITH ORDINALITY a(entry, n)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = a.entry ->> 'field'
     ORDER BY a.n
  LOOP
    IF c.id IS NULL THEN
      RAISE EXCEPTION 'not a field of the table' USING ERRCODE = 'check_violation';
    END IF;
    IF (CASE WHEN jsonb_typeof(c.given) IS DISTINCT FROM 'array' THEN false
             WHEN c.op IN ('eq', 'ne') THEN true
             WHEN c.op = 'contains' THEN c.type IN ('text', 'long_text', 'url', 'email')
             WHEN c.op IN ('lt', 'lte', 'gt', 'gte') THEN
               c.type IN ('number', 'date', 'created_at', 'updated_at') AND jsonb_array_length(c.given) = 1
        END) IS NOT TRUE THEN
      RAISE EXCEPTION 'the comparison does not fit the field' USING ERRCODE = 'check_violation';
    END IF;
    symbol := CASE c.op WHEN 'lt' THEN '<' WHEN 'lte' THEN '<=' WHEN 'gt' THEN '>' WHEN 'gte' THEN '>='
                        ELSE '=' END;

    IF c.op = 'contains' THEN
      SELECT string_agg(format('strpos(lower(%s), lower($1 #>> ''{%s,%s}'')) > 0', c.value, c.path, v.n - 1), ' OR ')
        INTO matching
        FROM jsonb_array_elements(c.given) WITH ORDINALITY v(value, n);
    ELSIF c.type IN ('created_at', 'updated_at') THEN
      SELECT string_agg(
               CASE WHEN v.value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                    THEN format('(e.%I AT TIME ZONE ''UTC'')::date %s ($1 #>> ''{%s,%s}'')::date',
                                c.type, symbol, c.path, v.n - 1)
                    ELSE format('%s %s ($1 #>> ''{%s,%s}'')::timestamptz', c.value, symbol, c.path, v.n - 1)
               END, ' OR ')
        INTO matching
        FROM jsonb_array_elements_text(c.given) WITH ORDINALITY v(value, n) WHERE v.value IS NOT NULL;
    ELSIF c.op NOT IN ('eq', 'ne') THEN
      matching := format('%s %s ($1 #>> ''{%s,0}'')::%s', c.value, symbol, c.path,
                         CASE c.type WHEN 'number' THEN 'numeric' ELSE 'text' END);
    ELSIF c.type IN ('created_by', 'updated_by') THEN
      matching := format('%s = ANY (ARRAY(SELECT v.id::uuid FROM jsonb_array_elements_text($1 #> ''{%s}'') v(id)))',
                         c.value, c.path);
    ELSE
      -- As documents, because these are what the index knows.
      known := cardinality(docs);
      docs := docs || ARRAY(
        SELECT jsonb_build_object(c.id, CASE c.type WHEN 'multi_select' THEN jsonb_build_array(v.value) ELSE v.value END)
          FROM jsonb_array_elements(c.given) v(value) WHERE v.value <> 'null'::jsonb);
      matching := format('e.doc @> ANY ($3[%s:%s])', known + 1, cardinality(docs));
    END IF;
    matching := COALESCE(matching, 'false');
    IF c.op IN ('eq', 'ne') AND c.given @> '[null]' THEN
      matching := format('%s OR %s IS NULL', matching, c.value);
    END IF;
    conditions := conditions || format(CASE c.op WHEN 'ne' THEN ' AND (%s) IS NOT TRUE' ELSE ' AND (%s)' END, matching);
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.base_filter_sql(uuid, jsonb) FROM PUBLIC;

-- The first entries behind a place in the order: { filter?, sort?: [{ field, direction }], limit,
-- after?: { keys, position, id }, fields? }. Empty values come last in both directions, options
-- follow their order, several of them the first one, accounts their name and texts their first 100
-- characters. What is equal then stands in the order of the table. fields are those to have in doc,
-- all without it. sort_keys and sort_position are what after takes.
CREATE FUNCTION app.base_entry_page(t uuid, request jsonb)
  RETURNS TABLE (id uuid, version integer, doc jsonb, description text, created_at timestamptz, created_by uuid,
                 updated_at timestamptz, updated_by uuid, sort_keys jsonb, sort_position text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  conditions text;
  docs       jsonb[];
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
  SELECT b.conditions, b.docs INTO conditions, docs
    FROM app.base_filter_sql(t, COALESCE(request -> 'filter', '[]')) b;
  FOR s IN
    SELECT f.id, f.type, app.base_value_sql(f.id, f.type) AS value, a.n, a.entry ->> 'direction' AS direction
      FROM jsonb_array_elements(COALESCE(request -> 'sort', '[]')) WITH ORDINALITY a(entry, n)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = a.entry ->> 'field'
     ORDER BY a.n
  LOOP
    IF s.id IS NULL THEN
      RAISE EXCEPTION 'not a field of the table' USING ERRCODE = 'check_violation';
    END IF;
    IF (s.direction IN ('asc', 'desc')) IS NOT TRUE THEN
      RAISE EXCEPTION 'the direction is asc or desc' USING ERRCODE = 'check_violation';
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
        CASE WHEN s.type IN ('text', 'long_text', 'url', 'email', 'date', 'person', 'created_by', 'updated_by')
             THEN 'text' ELSE 'numeric' END);
      behind := behind || format(' OR (true%s AND (h.k%s %s %s OR h.k%2$s IS NULL))', same, s.n,
        CASE s.direction WHEN 'asc' THEN '>' ELSE '<' END, bound);
      same := same || format(' AND h.k%s = %s', s.n, bound);
    END IF;
  END LOOP;
  behind := CASE WHEN jsonb_typeof(request -> 'after') = 'object' THEN format(
    '%s OR (true%s AND (h.position, h.id) > (($1 #>> ''{after,position}'')::numeric, ($1 #>> ''{after,id}'')::uuid))',
    behind, same) ELSE 'true' END;

  -- OFFSET 0 has every key computed once per entry. Without keys the index gives the order. The
  -- documents are read again for the entries of the page alone.
  RETURN QUERY EXECUTE format($q$
    WITH hits AS MATERIALIZED (
      SELECT h.* FROM (SELECT e.id, e.position%1$s FROM app.base_entry e%2$s WHERE e.table_id = $2%3$s%4$s) h
       WHERE %5$s ORDER BY %6$sh.position, h.id LIMIT ($1 ->> 'limit')::integer)
    SELECT e.id, e.version,
           CASE WHEN $1 ? 'fields'
                THEN (SELECT COALESCE(jsonb_object_agg(d.key, d.value), '{}') FROM jsonb_each(e.doc) d
                       WHERE $1 -> 'fields' ? d.key)
                ELSE e.doc END,
           e.description, e.created_at, e.created_by, e.updated_at, e.updated_by,
           jsonb_build_array(%7$s), h.position::text
      FROM hits h JOIN app.base_entry e ON e.id = h.id ORDER BY %6$sh.position, h.id$q$,
    columns, joins, conditions, CASE columns WHEN '' THEN '' ELSE ' OFFSET 0' END, behind, ordering,
    array_to_string(keys, ', '))
    USING request, t, docs, options;
END;
$$;

-- How many entries match and what their values come to: { filter?, fields?, group?: { field, interval?,
-- limit } }. Answers { count, summary, groups: [{ value, count, summary }] }, NULL without the right.
-- summary has for each of fields min and max, for a number also sum and average, all null without a
-- value. The group of the empty value comes first, the others in the order of app.base_entry_page. An
-- entry with several options counts in the group of each. Days, months and years are those of UTC.
CREATE FUNCTION app.base_entry_summary(t uuid, request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  conditions text;
  docs       jsonb[];
  f          record;
  columns    text := '';
  results    text[] := '{}';
  grouped    record;
  key_length integer;
  key        text;
  joins      text := '';
  ranking    text;
  result     jsonb;
  groups     jsonb;
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  SELECT b.conditions, b.docs INTO conditions, docs
    FROM app.base_filter_sql(t, COALESCE(request -> 'filter', '[]')) b;
  FOR f IN
    SELECT bf.id, bf.type, app.base_value_sql(bf.id, bf.type) AS value, a.n
      FROM jsonb_array_elements_text(COALESCE(request -> 'fields', '[]')) WITH ORDINALITY a(id, n)
      LEFT JOIN app.base_field bf ON bf.table_id = t AND bf.id::text = a.id
     ORDER BY a.n
  LOOP
    IF (f.type IN ('number', 'date', 'created_at', 'updated_at')) IS NOT TRUE THEN
      RAISE EXCEPTION 'not a field of the table that has a summary' USING ERRCODE = 'check_violation';
    END IF;
    columns := columns || format(', %s AS v%s', f.value, f.n);
    results := results || format(
      CASE f.type WHEN 'number'
        THEN '%1$L, jsonb_build_object(''sum'', sum(e.v%2$s), ''average'', avg(e.v%2$s),
                                       ''min'', min(e.v%2$s), ''max'', max(e.v%2$s))'
        ELSE '%1$L, jsonb_build_object(''min'', min(e.v%2$s), ''max'', max(e.v%2$s))' END, f.id, f.n);
  END LOOP;

  -- OFFSET 0 has every value read once per entry.
  EXECUTE format($q$
    SELECT jsonb_build_object('count', count(*), 'summary', jsonb_build_object(%s), 'groups', '[]'::jsonb)
      FROM (SELECT 1%s FROM app.base_entry e WHERE e.table_id = $2%s OFFSET 0) e$q$,
    array_to_string(results, ', '), columns, conditions)
    INTO result USING request, t, docs;
  IF NOT request ? 'group' THEN
    RETURN result;
  END IF;

  SELECT bf.id, bf.type, app.base_value_sql(bf.id, bf.type) AS value INTO grouped
    FROM app.base_field bf WHERE bf.table_id = t AND bf.id::text = request #>> '{group,field}';
  IF (grouped.type <> 'long_text') IS NOT TRUE THEN
    RAISE EXCEPTION 'not a field of the table that forms groups' USING ERRCODE = 'check_violation';
  END IF;
  key_length := CASE COALESCE(request #>> '{group,interval}', 'day')
    WHEN 'day' THEN 10 WHEN 'month' THEN 7 WHEN 'year' THEN 4 END;
  IF key_length IS NULL THEN
    RAISE EXCEPTION 'the interval is day, month or year' USING ERRCODE = 'check_violation';
  END IF;
  key := CASE
    WHEN grouped.type = 'date' THEN format('left(%s, %s)', grouped.value, key_length)
    WHEN grouped.type IN ('created_at', 'updated_at')
      THEN format('left(to_char(e.%I AT TIME ZONE ''UTC'', ''YYYY-MM-DD''), %s)', grouped.type, key_length)
    WHEN grouped.type = 'person' THEN format('%s::uuid', grouped.value)
    WHEN grouped.type = 'multi_select' THEN 'o.id'
    ELSE grouped.value
  END;
  IF grouped.type = 'multi_select' THEN
    joins := format(' LEFT JOIN LATERAL jsonb_array_elements_text(%s) o(id) ON true', grouped.value);
  END IF;
  ranking := CASE
    WHEN grouped.type IN ('single_select', 'multi_select') THEN '($4 ->> g.key)::numeric'
    WHEN grouped.type IN ('person', 'created_by', 'updated_by')
      THEN '(SELECT u.name FROM app.auth_user u WHERE u.id = g.key) COLLATE "und-x-icu"'
    WHEN grouped.type IN ('text', 'url', 'email') THEN 'g.key COLLATE "und-x-icu"'
    ELSE 'g.key'
  END;
  EXECUTE format($q$
    SELECT jsonb_agg(jsonb_build_object('value', r.key, 'count', r.count, 'summary', r.summary) ORDER BY r.rank)
      FROM (SELECT g.*, row_number() OVER (ORDER BY g.key IS NOT NULL, %1$s, g.key) AS rank
              FROM (SELECT e.key, count(*) AS count, jsonb_build_object(%2$s) AS summary
                      FROM (SELECT %3$s AS key%4$s FROM app.base_entry e%5$s WHERE e.table_id = $2%6$s OFFSET 0) e
                     GROUP BY e.key) g
             ORDER BY rank LIMIT ($1 #>> '{group,limit}')::integer) r$q$,
    ranking, array_to_string(results, ', '), key, columns, joins, conditions)
    INTO groups USING request, t, docs, app.base_option_order(grouped.id);
  RETURN result || jsonb_build_object('groups', COALESCE(groups, '[]'));
END;
$$;

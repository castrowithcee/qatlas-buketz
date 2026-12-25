-- Reading the entries of a base, parted into who may and how: the functions that the app calls judge the right in the
-- base and then have one of those read that are named here, which the app cannot call. Other ways to come to an entry
-- have rights of their own and read by the same ones. For the entries of a base nothing changes.

-- How somebody reads the entries of a base without a right there. Only ever a parameter of internal functions, never
-- a setting: those could be made by the app itself.
CREATE TYPE app.base_reach AS (
  -- What is in this base counts as visible. All that lies elsewhere takes a right there, as ever.
  base_id uuid,
  -- By table of it the field whose values name its entries. One that is missing has entries without a name.
  names   jsonb,
  -- The entries of the table that there are, in place of all.
  entries uuid[]
);

-- As before, and filters is a list of further ones that all hold besides, each with an "and" or "or" of its own.
CREATE FUNCTION app.base_filter_part(filter jsonb, place text, before bigint)
  RETURNS TABLE (n bigint, entry jsonb, path text, joined boolean, opening text, closing text)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF jsonb_typeof(filter) <> 'object' THEN
    RETURN QUERY SELECT before + a.n, a.entry, format('%s,%s', base_filter_part.place, a.n - 1), false, ' AND ', ''
                   FROM jsonb_array_elements(filter) WITH ORDINALITY a(entry, n);
  ELSE
    IF EXISTS (SELECT 1 FROM (SELECT filter UNION ALL SELECT p.part FROM jsonb_path_query(filter, '$.conditions[*]') p(part)
                               WHERE p.part ? 'conditions') g(part)
                WHERE (g.part ->> 'match' IN ('all', 'any') AND jsonb_typeof(g.part -> 'conditions') = 'array') IS NOT TRUE) THEN
      RAISE EXCEPTION 'a filter matches all or any of its conditions' USING ERRCODE = 'check_violation';
    END IF;
    RETURN QUERY
      SELECT before + row_number() OVER (ORDER BY c.part, c.place), c.entry, c.path, x.outer_any OR x.inner_any,
             CASE WHEN c.place > 1 THEN CASE WHEN x.inner_any THEN ' OR ' ELSE ' AND ' END
                  WHEN x.outer_any THEN CASE c.part WHEN c.first THEN ' AND ((' ELSE ' OR (' END
                  WHEN x.inner_any THEN ' AND (' ELSE ' AND ' END,
             CASE WHEN c.place < c.size THEN ''
                  WHEN x.outer_any THEN CASE c.part WHEN c.last THEN '))' ELSE ')' END
                  WHEN x.inner_any THEN ')' ELSE '' END
        FROM (SELECT p.n AS part, i.n AS place, i.entry, p.part ->> 'match' AS match,
                     format('%s,conditions,%s', base_filter_part.place, p.n - 1)
                       || CASE WHEN p.part ? 'conditions' THEN format(',conditions,%s', i.n - 1) ELSE '' END AS path,
                     count(*) OVER (PARTITION BY p.n) AS size, min(p.n) OVER () AS first, max(p.n) OVER () AS last
                FROM jsonb_array_elements(filter -> 'conditions') WITH ORDINALITY p(part, n)
               CROSS JOIN LATERAL jsonb_array_elements(
                 CASE WHEN p.part ? 'conditions' THEN p.part -> 'conditions' ELSE jsonb_build_array(p.part) END)
                 WITH ORDINALITY i(entry, n)) c
       CROSS JOIN LATERAL (SELECT filter ->> 'match' = 'any' AND c.first < c.last AS outer_any,
                                  COALESCE(c.match = 'any', false) AND c.size > 1 AS inner_any) x;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.base_filter_part(jsonb, text, bigint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.base_filter_conditions(request jsonb)
  RETURNS TABLE (n bigint, entry jsonb, path text, joined boolean, opening text, closing text)
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT * FROM app.base_filter_part(COALESCE(request -> 'filter', '[]'), 'filter', 0)
  UNION ALL
  SELECT p.*
    FROM jsonb_array_elements(COALESCE(request -> 'filters', '[]')) WITH ORDINALITY f(filter, n)
   CROSS JOIN LATERAL app.base_filter_part(f.filter, format('filters,%s', f.n - 1), 10000 * f.n) p
  UNION ALL
  SELECT 1000000 + a.n, a.entry, format('within,%s', a.n - 1), false, ' AND ', ''
    FROM jsonb_array_elements(COALESCE(request -> 'within', '[]')) WITH ORDINALITY a(entry, n)
$$;

-- As before, but what leads into the base of reach is visible.
DROP FUNCTION app.base_link_ends(uuid);
CREATE FUNCTION app.base_link_ends(t uuid, reach app.base_reach DEFAULT NULL) RETURNS SETOF app.base_link_end
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.multiple,
         CASE WHEN NOT (f.lacks OR e.away OR app.is_place_trashed(e.other_base_id)) OR app.is_concealed(e.other_base_id)
              THEN e.link_id END,
         COALESCE(e.outgoing, true), COALESCE(e.other_kind, 'entry'), e.other_base_id, e.other_table_id, o.id, o.multiple,
         COALESCE(e.other_kind <> 'entry' OR NOT (f.lacks OR e.away) AND (e.other_base_id = (reach).base_id
                    OR app.has_place_permission(e.other_base_id, 'project.view')), false), b.archived_at IS NULL
    FROM app.base_field f
    LEFT JOIN (SELECT l.field_id, l.field_id AS link_id, true AS outgoing, l.target_kind AS other_kind,
                      l.target_base_id AS other_base_id, l.target_table_id AS other_table_id,
                      l.target_field_id AS other_field_id, l.away
                 FROM app.base_link_with_trash l WHERE l.table_id = t
               UNION ALL
               SELECT l.target_field_id, l.field_id, false, 'entry', l.base_id, l.table_id, l.field_id, l.away
                 FROM app.base_link_with_trash l WHERE l.target_table_id = t AND l.target_field_id IS NOT NULL) e
      ON e.field_id = f.id
    LEFT JOIN app.base b ON b.id = e.other_base_id
    LEFT JOIN app.base_field o ON o.id = e.other_field_id
   WHERE f.table_id = t AND f.type = 'link'
   ORDER BY f.position, f.id
$$;
REVOKE EXECUTE ON FUNCTION app.base_link_ends(uuid, app.base_reach) FROM PUBLIC;

-- SQL of the entries that alone are asked for, null for all of the table.
ALTER TYPE app.base_linked ADD ATTRIBUTE among text;

-- Both as before, but read for these alone what they are linked with.
CREATE OR REPLACE FUNCTION app.base_linked_rows_sql(l app.base_linked, of_entries boolean, ids text DEFAULT NULL) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  e app.base_link_end := l.link;
  -- The columns of both ends, of which each has its own index.
  own text := CASE WHEN e.outgoing THEN 'entry_id' ELSE 'target_entry_id' END;
  other text := CASE WHEN NOT e.outgoing THEN 'entry_id' ELSE format('target_%s_id', e.other_kind) END;
  chosen text;
BEGIN
  IF l.aggregation = 'file' THEN
    chosen := format('r.field_id = %L', l.field_id) || CASE WHEN of_entries THEN ' AND r.entry_id = ANY ($2)' ELSE '' END
      || COALESCE(' AND r.entry_id = ANY (' || l.among || ')', '');
    RETURN format(
      'SELECT r.entry_id, r.file_id AS target_id, r.position AS place, g.state = ''shown'' AS visible, NULL::text AS name
         FROM app.base_entry_file r
         JOIN app.entry_file_states(ARRAY(SELECT DISTINCT r.file_id FROM app.base_entry_file r WHERE %1$s)) g
           ON g.id = r.file_id AND g.state <> ''away''
        WHERE %1$s', chosen);
  END IF;
  IF e.link_id IS NULL THEN
    RETURN 'SELECT NULL::uuid AS entry_id, NULL::uuid AS target_id, 0::bigint AS place, false AS visible,
                   NULL::text AS name WHERE false';
  END IF;
  chosen := format('l.field_id = %L', e.link_id)
    || CASE WHEN of_entries THEN format(' AND l.%I = ANY ($2)', own) ELSE '' END
    || COALESCE(format(' AND l.%I = ANY (', own) || l.among || ')', '')
    || CASE WHEN ids IS NOT NULL THEN format(' AND l.%I = ANY (%s)', other, ids) ELSE '' END;
  IF app.is_concealed_end(e) THEN
    RETURN format(
      'SELECT DISTINCT l.%I AS entry_id, NULL::uuid AS target_id, 0::bigint AS place, false AS visible, NULL::text AS name
         FROM app.base_entry_link_with_trash l WHERE %s AND NOT l.%I',
      own, chosen, CASE WHEN e.outgoing THEN 'entry_gone' ELSE 'target_gone' END);
  END IF;
  IF e.other_kind = 'entry' THEN
    RETURN format(
      'SELECT l.%I AS entry_id, l.%I AS target_id, l.%I AS place, %L::boolean AS visible, NULL::text AS name
         FROM app.base_entry_link l WHERE %s',
      own, other, CASE WHEN e.outgoing THEN 'position' ELSE 'target_position' END, e.visible, chosen);
  END IF;
  RETURN format(
    'SELECT l.entry_id, l.%1$I AS target_id, l.position AS place, g.visible, g.name
       FROM app.base_entry_link l
       JOIN app.base_link_targets(%2$L, %3$L, %4$s) g ON g.id = l.%1$I
      WHERE %5$s',
    other, l.workspace_id, e.other_kind,
    COALESCE(ids, format('ARRAY(SELECT DISTINCT l.%I FROM app.base_entry_link l WHERE %s)', other, chosen)), chosen);
END;
$$;
CREATE OR REPLACE FUNCTION app.base_linked_targets_sql(l app.base_linked, value text, of_entries boolean) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN of_entries OR l.among IS NOT NULL
    THEN format('LATERAL (SELECT x.id, %s AS value FROM app.base_entry x WHERE x.id = r.target_id OFFSET 0)', value)
    ELSE format('(SELECT x.id, %s AS value FROM app.base_entry x WHERE x.table_id = %L OFFSET 0)',
                value, (l.link).other_table_id) END
$$;

-- As before, and target_id of a link is the field that names what it leads to, if that is not the first one. With
-- entries in reach these are $6.
DROP FUNCTION app.base_linked_fields(uuid, text[]);
CREATE FUNCTION app.base_linked_fields(t uuid, named text[], reach app.base_reach DEFAULT NULL) RETURNS app.base_linked[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  among CONSTANT text := CASE WHEN (reach).entries IS NOT NULL THEN '$6' END;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.base_field f
                  WHERE f.table_id = t AND f.type IN ('link', 'lookup', 'formula', 'file') AND f.id::text = ANY (named)) THEN
    RETURN '{}';
  END IF;
  RETURN ARRAY(
    SELECT ROW(f.id, f.workspace_id, e, k.aggregation,
               CASE WHEN f.type = 'link' AND e.other_base_id = (reach).base_id THEN app.base_name_field(reach, e.other_table_id)
                    ELSE d.id END, d.type, r.type,
               CASE WHEN r.type = 'hidden' THEN 'NULL::text'
                    WHEN k.aggregation = 'count' THEN format('COALESCE(%I.value, 0)', f.id)
                    WHEN r.type = 'date' THEN format('(%I.value COLLATE "C")', f.id)
                    ELSE format('%I.value', f.id) END, among)::app.base_linked
      FROM app.base_field f
      LEFT JOIN app.base_link_ends(t, reach) e ON e.field_id = COALESCE(f.link_field_id, f.id)
      LEFT JOIN app.base_lookup k ON k.field_id = f.id
      LEFT JOIN (
        SELECT x.id, x.table_id, COALESCE(app.base_formula_type(m.result), x.type) AS type
          FROM app.base_field x LEFT JOIN app.base_formula m ON m.field_id = x.id AND m.stored) d
        ON d.id = k.target_field_id AND d.table_id = e.other_table_id AND e.visible
     CROSS JOIN LATERAL (
       SELECT CASE
         WHEN f.type = 'link' THEN 'link'
         WHEN k.aggregation = 'count' THEN 'number'
         WHEN k.aggregation = 'list' AND d.type NOT IN ('link', 'lookup', 'formula', 'file') THEN 'list'
         WHEN k.aggregation IN ('sum', 'average') AND d.type = 'number' THEN 'number'
         WHEN k.aggregation IN ('min', 'max') AND d.type IN ('number', 'date', 'created_at', 'updated_at') THEN d.type
         ELSE 'hidden' END AS type) r
     WHERE f.table_id = t AND f.type IN ('link', 'lookup') AND f.id::text = ANY (named)
    UNION ALL
    SELECT ROW(f.id, f.workspace_id, NULL::app.base_link_end, CASE WHEN m.stored THEN NULL ELSE 'formula' END, NULL, NULL,
               x.type, CASE WHEN x.type = 'hidden' THEN 'NULL::text'
                            WHEN m.stored THEN app.base_value_sql(f.id, x.type)
                            WHEN x.type = 'date' THEN format('(%I.value COLLATE "C")', f.id)
                            ELSE format('%I.value', f.id) END, among)::app.base_linked
      FROM app.base_field f LEFT JOIN app.base_formula m ON m.field_id = f.id
     CROSS JOIN LATERAL (
       SELECT COALESCE(CASE WHEN m.bases <@ (ARRAY(SELECT app.places_with_permission('project.view')) || (reach).base_id)
                            THEN app.base_formula_type(m.result) END, 'hidden') AS type) x
     WHERE f.table_id = t AND f.type = 'formula' AND f.id::text = ANY (named)
    UNION ALL
    SELECT ROW(f.id, f.workspace_id, NULL::app.base_link_end, 'file', NULL, NULL, 'list', NULL, among)::app.base_linked
      FROM app.base_field f WHERE f.table_id = t AND f.type = 'file' AND f.id::text = ANY (named));
END;
$$;

-- What names the entries of a table for somebody with this reach: a field of the table that still reads as a name, else
-- an id that no field has.
CREATE FUNCTION app.base_name_field(reach app.base_reach, t uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((
    SELECT f.id FROM app.base_field f
     WHERE f.table_id = t AND f.id::text = (reach).names ->> t::text
       AND f.type IN ('text', 'long_text', 'url', 'email', 'number', 'date', 'single_select')),
    '00000000-0000-0000-0000-000000000000')
$$;
REVOKE EXECUTE ON FUNCTION app.base_linked_fields(uuid, text[], app.base_reach),
  app.base_name_field(app.base_reach, uuid) FROM PUBLIC;

-- As before, or by another field than the first one.
DROP FUNCTION app.base_link_name_sql(uuid);
CREATE FUNCTION app.base_link_name_sql(t uuid, named uuid DEFAULT NULL) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((
    SELECT app.base_converted_sql(f.conversion_id, 'x', format(CASE f.type
             WHEN 'single_select' THEN '(SELECT o.name FROM app.base_field_option o
                                          WHERE o.field_id = %1$L AND o.id::text = x.doc ->> %1$L)'
             ELSE '(x.doc ->> %1$L)' END, f.id))
      FROM app.base_field f WHERE f.table_id = t AND (named IS NULL OR f.id = named)
     ORDER BY f.position, f.id LIMIT 1), 'NULL::text')
$$;
REVOKE EXECUTE ON FUNCTION app.base_link_name_sql(uuid, uuid) FROM PUBLIC;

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
      'SELECT r.entry_id, n.value
         FROM (SELECT DISTINCT ON (r.entry_id) r.entry_id, r.target_id FROM (%s) r
                WHERE r.visible ORDER BY r.entry_id, r.place, r.target_id) r
         JOIN %s n ON n.id = r.target_id',
      linked, app.base_linked_targets_sql(
                l, format('left(%s, 100)', app.base_link_name_sql((l.link).other_table_id, l.target_id)), of_entries));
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

-- As before, but for some entries alone each of what they are linked with is read by its id.
CREATE OR REPLACE FUNCTION app.base_filter_sql(
  t uuid, request jsonb, linked app.base_linked[],
  OUT source text, OUT conditions text, OUT docs jsonb[]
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
  ends text;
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
        ends := format(CASE WHEN (c.link).among IS NULL THEN '(%s) r JOIN app.base_entry x ON x.id = r.target_id WHERE r.visible'
          ELSE '(%s) r CROSS JOIN LATERAL (SELECT b.* FROM app.base_entry b WHERE b.id = r.target_id OFFSET 0) x
                 WHERE r.visible' END, app.base_linked_rows_sql(c.link, false));
        filled := format('%s AND %s IS NOT NULL', ends, filled);
        hits := format('%s AND (%s)', ends, matching);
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

-- A page of the entries of a table without a word about who may see it, as app.base_entry_page tells it. With entry in
-- the request that one alone, if it is among those that the rest of the request finds.
CREATE FUNCTION app.page_of_entries(t uuid, request jsonb, reach app.base_reach)
  RETURNS TABLE (id uuid, version integer, doc jsonb, created_at timestamptz, created_by uuid,
                 updated_at timestamptz, updated_by uuid, sort_keys jsonb, sort_position text)
  LANGUAGE plpgsql STABLE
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
  settled    boolean;
BEGIN
  linked := app.base_linked_fields(t, ARRAY(
    SELECT c.entry ->> 'field' FROM app.base_filter_conditions(request) c
    UNION ALL SELECT a.entry ->> 'field' FROM jsonb_array_elements(COALESCE(request -> 'sort', '[]')) a(entry)), reach);
  request := request - 'results';
  IF EXISTS (SELECT 1 FROM unnest(linked) l WHERE l.aggregation = 'formula' AND l.type <> 'hidden'
                AND (results ? l.field_id::text) IS NOT TRUE) THEN
    RAISE EXCEPTION 'the results of a formula are missing' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, request, linked) b;
  IF (reach).entries IS NOT NULL THEN
    conditions := ' AND e.id = ANY ($6)' || conditions;
  END IF;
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
  -- What the others are is settled before it is asked for, so that an entry that is held back takes as long as none.
  settled := source <> 'app.base_entry e' OR conditions <> '';
  IF request ? 'entry' THEN
    IF settled THEN
      behind := '(' || behind || ') AND h.id = ($1 ->> ''entry'')::uuid';
    ELSE
      conditions := ' AND e.id = ($1 ->> ''entry'')::uuid';
    END IF;
  END IF;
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
           e.created_at, e.created_by, e.updated_at, e.updated_by,
           jsonb_build_array(%7$s), h.position::text
      FROM hits h CROSS JOIN LATERAL (SELECT b.* FROM app.base_entry b WHERE b.id = h.id OFFSET 0) e
     ORDER BY %6$sh.position, h.id$q$,
    columns, joins, conditions,
    CASE WHEN columns = '' AND NOT (settled AND request ? 'entry') THEN '' ELSE ' OFFSET 0' END, behind, ordering,
    array_to_string(keys, ', '), source,
    CASE WHEN request ? 'offset' THEN ' OFFSET ($1 ->> ''offset'')::integer' ELSE '' END)
    USING request, t, docs, options, results, (reach).entries;
END;
$$;

CREATE OR REPLACE FUNCTION app.base_entry_page(t uuid, request jsonb)
  RETURNS TABLE (id uuid, version integer, doc jsonb, created_at timestamptz, created_by uuid,
                 updated_at timestamptz, updated_by uuid, sort_keys jsonb, sort_position text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT p.* FROM app.page_of_entries(t, request, NULL) p;
END;
$$;

-- The same for app.base_entry_summary. What is hidden is only told to those with a right in the base.
CREATE FUNCTION app.summary_of_entries(t uuid, request jsonb, reach app.base_reach) RETURNS jsonb
  LANGUAGE plpgsql STABLE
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
  linked := app.base_linked_fields(t, ARRAY(
    SELECT c.entry ->> 'field' FROM app.base_filter_conditions(request) c
    UNION ALL SELECT a.id FROM jsonb_array_elements_text(COALESCE(request -> 'fields', '[]')) a(id)
    UNION ALL SELECT request #>> '{group,field}'), reach);
  request := request - 'results';
  IF EXISTS (SELECT 1 FROM unnest(linked) l WHERE l.aggregation = 'formula' AND l.type <> 'hidden'
                AND (results ? l.field_id::text) IS NOT TRUE) THEN
    RAISE EXCEPTION 'the results of a formula are missing' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, request, linked) b;
  IF (reach).entries IS NOT NULL THEN
    conditions := ' AND e.id = ANY ($6)' || conditions;
  END IF;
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
    INTO result USING request, t, docs, NULL::jsonb, results, (reach).entries;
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
      'SELECT r.key, r.count, r.summary, n.value AS name
         FROM (SELECT g.*, g.key AS target_id FROM (%s) g) r LEFT JOIN %s n ON n.id = r.key', grouping_sql,
      app.base_linked_targets_sql(grouped.link, app.base_link_name_sql(((grouped.link).link).other_table_id,
                                                                        (grouped.link).target_id), false));
  END IF;
  EXECUTE format($q$
    SELECT jsonb_agg(jsonb_build_object('value', r.key, 'count', r.count, 'summary', r.summary)%s ORDER BY r.rank)
      FROM (SELECT g.*, row_number() OVER (ORDER BY g.key IS NOT NULL, %s, g.key%s) AS rank
              FROM (%s) g
             ORDER BY rank LIMIT ($1 #>> '{group,limit}')::integer) r$q$,
    CASE grouped.type WHEN 'link' THEN ' || jsonb_build_object(''name'', r.name)' ELSE '' END,
    grouped.ranking || CASE request #>> '{group,direction}' WHEN 'desc' THEN ' DESC NULLS LAST' ELSE '' END,
    CASE request #>> '{group,direction}' WHEN 'desc' THEN ' DESC' ELSE '' END, grouping_sql)
    INTO groups USING request, t, docs, app.base_option_order(grouped.field), results, (reach).entries;
  IF (grouped.link).field_id IS NOT NULL AND (reach).base_id IS NULL THEN
    hidden := app.count_hidden_in_groups(grouped.link, t, request, source, conditions, linked, docs, results);
    result := result || jsonb_build_object('hidden', hidden);
  END IF;
  RETURN result || jsonb_build_object('groups', COALESCE(groups, '[]'));
END;
$$;

CREATE OR REPLACE FUNCTION app.base_entry_summary(t uuid, request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  RETURN app.summary_of_entries(t, request, NULL);
END;
$$;

-- The same for app.base_entry_links.
CREATE FUNCTION app.links_of_entries(t uuid, entries uuid[], fields uuid[], names integer, reach app.base_reach)
  RETURNS TABLE (entry_id uuid, field_id uuid, targets jsonb, named jsonb, hidden integer)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  WITH ends AS MATERIALIZED (
    SELECT bt.workspace_id, e.*, app.is_concealed_end(e) AS concealed,
           CASE WHEN e.other_base_id = (reach).base_id THEN app.base_name_field(reach, e.other_table_id) END AS name_field
      FROM app.base_table bt CROSS JOIN LATERAL app.base_link_ends(bt.id, reach) e
     WHERE bt.id = t
       AND (fields IS NULL OR e.field_id = ANY (fields))
  )
  SELECT b.id, e.field_id, COALESCE(o.targets, '[]'), COALESCE(n.named, '[]'),
         CASE WHEN e.visible THEN 0 ELSE o.total END
    FROM ends e
    LEFT JOIN LATERAL (
     SELECT f.id, f.type, f.conversion_id FROM app.base_field f
      WHERE f.table_id = e.other_table_id AND (e.name_field IS NULL OR f.id = e.name_field)
      ORDER BY f.position, f.id LIMIT 1) first ON true
    JOIN app.base_entry b ON e.other_kind = 'entry' AND b.id = ANY (entries) AND b.table_id = t
   CROSS JOIN LATERAL (
     SELECT CASE WHEN e.concealed THEN LEAST(app.count_links_with_trash(b.id, e.link_id, e.outgoing), 1)
                 ELSE count(*)::integer END AS total,
            jsonb_agg(l.id ORDER BY l.place, l.id) FILTER (WHERE e.visible) AS targets
       FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) l) o
   CROSS JOIN LATERAL (
     SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', app.base_entry_name(
                        first.id, first.type, x.doc, first.conversion_id, x.converted)) ORDER BY l.place, l.id) AS named
       FROM (SELECT * FROM app.base_linked_ids(b.id, e.link_id, e.outgoing) i
              WHERE e.visible ORDER BY i.place, i.id LIMIT names) l
       JOIN app.base_entry x ON x.id = l.id) n
   WHERE o.total > 0
  UNION ALL
  SELECT o.entry_id, e.field_id, COALESCE(o.targets, '[]'), COALESCE(o.named, '[]'), o.hidden
    FROM ends e
   CROSS JOIN LATERAL (
     SELECT x.entry_id, jsonb_agg(x.id ORDER BY x.n) FILTER (WHERE x.visible) AS targets,
            jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.n)
              FILTER (WHERE x.visible AND x.n <= names) AS named,
            count(*) FILTER (WHERE NOT x.visible)::integer AS hidden
       FROM (SELECT l.entry_id, g.id, g.name, g.visible,
                    row_number() OVER (PARTITION BY l.entry_id, g.visible ORDER BY l.position, g.id) AS n
               FROM app.base_entry_link l
               JOIN app.base_link_targets(e.workspace_id, e.other_kind, ARRAY(
                      SELECT i.target_id FROM app.base_entry_link i
                       WHERE i.entry_id = ANY (entries) AND i.field_id = e.link_id)) g ON g.id = l.target_id
              WHERE l.entry_id = ANY (entries) AND l.field_id = e.link_id) x
      GROUP BY x.entry_id) o
   WHERE e.other_kind <> 'entry'
$$;

CREATE OR REPLACE FUNCTION app.base_entry_links(t uuid, entries uuid[], fields uuid[], names integer)
  RETURNS TABLE (entry_id uuid, field_id uuid, targets jsonb, named jsonb, hidden integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT l.* FROM app.links_of_entries(t, entries, fields, names, NULL) l;
END;
$$;

-- The same for app.base_entry_lookups.
CREATE FUNCTION app.lookups_of_entries(t uuid, entries uuid[], fields uuid[], most integer, reach app.base_reach)
  RETURNS TABLE (entry_id uuid, field_id uuid, value jsonb, hidden integer, more integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  l app.base_linked;
BEGIN
  -- These entries are named already.
  reach.entries := NULL;
  FOREACH l IN ARRAY app.base_linked_fields(t, fields::text[], reach) LOOP
    CONTINUE WHEN l.type = 'link';
    PERFORM app.join_without_loops();
    RETURN QUERY EXECUTE format(
      'SELECT * FROM (SELECT e.id, %L::uuid, to_jsonb(%s) AS value, COALESCE(v.hidden, 0)::integer AS hidden,
                             COALESCE(v.more, 0)::integer AS more
                        FROM app.base_entry e LEFT JOIN (%s) v ON v.entry_id = e.id
                       WHERE e.table_id = $1 AND e.id = ANY ($2)) e
        WHERE e.value IS NOT NULL OR e.hidden > 0',
      l.field_id, replace(l.value, format('%I.', l.field_id), 'v.'), app.base_linked_values_sql(l, true))
      USING t, entries, most;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app.base_entry_lookups(t uuid, entries uuid[], fields uuid[], most integer)
  RETURNS TABLE (entry_id uuid, field_id uuid, value jsonb, hidden integer, more integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT l.* FROM app.lookups_of_entries(t, entries, fields, most, NULL) l;
END;
$$;

-- The same for app.base_entry_chart, without what is hidden for a reach.
CREATE FUNCTION app.chart_of_entries(t uuid, request jsonb, reach app.base_reach) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  results    CONSTANT jsonb := request -> 'results';
  result     jsonb := app.summary_of_entries(t, request - '{group,second}'::text[], reach);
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
    UNION ALL SELECT request #>> '{second,field}'), reach);
  request := request - 'results';
  IF EXISTS (SELECT 1 FROM unnest(linked) l WHERE l.aggregation = 'formula' AND l.type <> 'hidden'
                AND (results ? l.field_id::text) IS NOT TRUE) THEN
    RAISE EXCEPTION 'the results of a formula are missing' USING ERRCODE = 'check_violation';
  END IF;
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, request, linked) b;
  IF (reach).entries IS NOT NULL THEN
    conditions := ' AND e.id = ANY ($6)' || conditions;
  END IF;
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
    IF (g.link).field_id IS NOT NULL AND (reach).base_id IS NULL THEN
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
             g.link, app.base_link_name_sql(((g.link).link).other_table_id, (g.link).target_id), true))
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
    INTO drawn USING request, t, docs, options, results, (reach).entries;
  RETURN result || drawn || jsonb_build_object('hidden', hidden);
END;
$$;

CREATE OR REPLACE FUNCTION app.base_entry_chart(t uuid, request jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  RETURN app.chart_of_entries(t, request, NULL);
END;
$$;

-- The same for app.base_formula_values and app.base_formula_links, what formulas read that are calculated while reading.
CREATE FUNCTION app.values_for_formulas(t uuid, fields uuid[], entries uuid[], request jsonb, most bigint)
  RETURNS TABLE (id uuid, waits boolean, errors jsonb, "values" jsonb, pending uuid[])
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  revision   integer;
  columns    text;
  unready    text;
  source     text := 'app.base_entry e';
  conditions text := ' AND e.id = ANY ($4)';
  docs       jsonb[];
  linked     app.base_linked[];
BEGIN
  SELECT bt.formula_revision INTO revision FROM app.base_table bt WHERE bt.id = t;
  SELECT string_agg(CASE WHEN f.type IN ('created_at', 'updated_at', 'created_by', 'updated_by')
                         THEN format('to_jsonb(e.%I)', f.type)
                         ELSE app.base_converted_sql(f.conversion_id, 'e', format('e.doc -> %L', f.id)) END,
                    ', ' ORDER BY a.n),
         format('array_remove(ARRAY[%s]::uuid[], NULL)', string_agg(
           format('CASE WHEN e.doc ? %1$L AND (e.converted @> ARRAY[%2$L]::uuid[]) IS NOT TRUE THEN %1$L END',
                  f.id, f.conversion_id), ', ') FILTER (WHERE f.conversion_id IS NOT NULL))
    INTO columns, unready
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
       SELECT e.id, e.formula_revision < $5 AS waits, e.formula_errors AS errors, to_jsonb(ARRAY[%s]::jsonb[]) AS held,
              %s AS pending
         FROM %s WHERE e.table_id = $2%s),
     size AS MATERIALIZED (SELECT COALESCE(sum(pg_column_size(f.held)), 0) > $6 AS is_over FROM found f)
     SELECT f.id, f.waits, f.errors, f.held, f.pending FROM found f WHERE NOT (SELECT s.is_over FROM size s)
      UNION ALL SELECT NULL, NULL, NULL, NULL, NULL FROM size s WHERE s.is_over',
    columns, unready, source, conditions)
    USING request, t, docs, entries, revision, most;
END;
$$;

CREATE OR REPLACE FUNCTION app.base_formula_values(t uuid, fields uuid[], entries uuid[], request jsonb, most bigint)
  RETURNS TABLE (id uuid, waits boolean, errors jsonb, "values" jsonb, pending uuid[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v.* FROM app.values_for_formulas(t, fields, entries, request, most) v;
END;
$$;

CREATE FUNCTION app.links_for_formulas(t uuid, field uuid, entries uuid[], reach app.base_reach)
  RETURNS TABLE (entry_id uuid, targets jsonb, names jsonb, hidden integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  l app.base_linked;
BEGIN
  -- These entries are named already.
  reach.entries := NULL;
  l := (app.base_linked_fields(t, ARRAY[field::text], reach))[1];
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

CREATE OR REPLACE FUNCTION app.base_formula_links(t uuid, field uuid, entries uuid[])
  RETURNS TABLE (entry_id uuid, targets jsonb, names jsonb, hidden integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT l.* FROM app.links_for_formulas(t, field, entries, NULL) l;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.page_of_entries(uuid, jsonb, app.base_reach),
  app.summary_of_entries(uuid, jsonb, app.base_reach), app.chart_of_entries(uuid, jsonb, app.base_reach),
  app.values_for_formulas(uuid, uuid[], uuid[], jsonb, bigint),
  app.links_for_formulas(uuid, uuid, uuid[], app.base_reach),
  app.links_of_entries(uuid, uuid[], uuid[], integer, app.base_reach),
  app.lookups_of_entries(uuid, uuid[], uuid[], integer, app.base_reach) FROM PUBLIC;

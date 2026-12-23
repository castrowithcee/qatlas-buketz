-- Values read through links: a field of type lookup names a link field of its table, and unless it
-- counts also a field of the linked one. Entries are filtered, ordered, grouped and summarized by
-- both types. Everything is computed while reading, with the rights of who reads, and nothing kept.
--
-- To every one of these functions a target that the account does not see is no target at all, except
-- for the number of those that are missing, which is told apart. The rights are asked once per call
-- and base, by app.base_link_ends and app.base_link_targets.

ALTER TABLE app.base_field
  DROP CONSTRAINT base_field_type_check,
  ADD CONSTRAINT base_field_type_check CHECK (type IN (
    'text', 'number', 'date', 'checkbox', 'single_select', 'multi_select', 'person',
    'long_text', 'url', 'email', 'created_at', 'updated_at', 'created_by', 'updated_by', 'link', 'lookup')),
  -- The link field that a lookup reads through.
  ADD COLUMN link_field_id uuid,
  ADD CHECK ((type = 'lookup') = (link_field_id IS NOT NULL)),
  ADD CHECK (type <> 'lookup' OR (NOT required AND default_value IS NULL)),
  ADD FOREIGN KEY (link_field_id, table_id, base_id, workspace_id)
    REFERENCES app.base_field (id, table_id, base_id, workspace_id);
CREATE INDEX base_field_link_idx ON app.base_field (link_field_id) WHERE link_field_id IS NOT NULL;

-- What a lookup reads. Apart from app.base_field like app.base_link, because it tells of the target.
CREATE TABLE app.base_lookup (
  field_id        uuid NOT NULL PRIMARY KEY,
  workspace_id    uuid NOT NULL,
  base_id         uuid NOT NULL,
  table_id        uuid NOT NULL,
  aggregation     text NOT NULL CHECK (aggregation IN ('count', 'sum', 'average', 'min', 'max', 'list')),
  -- All of them, or none to count.
  target_base_id  uuid,
  target_table_id uuid,
  target_field_id uuid,
  CHECK (num_nulls(target_base_id, target_table_id, target_field_id) = CASE aggregation WHEN 'count' THEN 3 ELSE 0 END),
  FOREIGN KEY (field_id, table_id, base_id, workspace_id)
    REFERENCES app.base_field (id, table_id, base_id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_field_id, target_table_id, target_base_id, workspace_id)
    REFERENCES app.base_field (id, table_id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_lookup_target_idx ON app.base_lookup (target_field_id);

REVOKE UPDATE, DELETE ON app.base_lookup FROM buketz_app;
ALTER TABLE app.base_lookup ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_lookup_select ON app.base_lookup FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
     AND (target_base_id IS NULL OR target_base_id IN (SELECT app.places_with_permission('project.view'))));
CREATE POLICY base_lookup_insert ON app.base_lookup FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.manage')
     AND (target_base_id IS NULL OR app.has_place_permission(target_base_id, 'project.view')));

-- ------------------------------------------------------------------------------------- the values

-- As before, at the entry with this alias. A link and a lookup have theirs from app.base_linked_fields.
DROP FUNCTION app.base_value_sql(uuid, text);
CREATE FUNCTION app.base_value_sql(field uuid, type text, entry text DEFAULT 'e') RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN type = 'number' THEN format('(%I.doc -> %L)::numeric', entry, field)
    WHEN type = 'checkbox' THEN format('(%I.doc -> %L)::boolean', entry, field)
    WHEN type = 'multi_select' THEN format('(%I.doc -> %L)', entry, field)
    WHEN type = 'date' THEN format('((%I.doc ->> %L) COLLATE "C")', entry, field)
    WHEN type IN ('created_at', 'updated_at') THEN format('date_trunc(''milliseconds'', %I.%I)', entry, type)
    WHEN type IN ('created_by', 'updated_by') THEN format('%I.%I', entry, type)
    ELSE format('(%I.doc ->> %L)', entry, field)
  END
$$;
REVOKE EXECUTE ON FUNCTION app.base_value_sql(uuid, text, text) FROM PUBLIC;

-- A field of type link or lookup, for the account that reads.
CREATE TYPE app.base_linked AS (
  field_id     uuid,
  workspace_id uuid,
  -- The link field, or the one a lookup reads through. Null when what it led to is gone.
  link         app.base_link_end,
  aggregation  text,
  target_id    uuid,
  target_type  text,
  -- What it is compared as: link, list, the type of a single value, or hidden for a lookup whose
  -- target the account does not see. That one is empty at every entry.
  type         text,
  -- That value at the entry e, once app.base_linked_joins has joined it. Of a link the name of the
  -- first target, of a list nothing.
  value        text
);

CREATE FUNCTION app.base_linked_fields(t uuid, named text[]) RETURNS app.base_linked[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.base_field f
                  WHERE f.table_id = t AND f.type IN ('link', 'lookup') AND f.id::text = ANY (named)) THEN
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
      LEFT JOIN app.base_field d ON d.id = k.target_field_id AND d.table_id = e.other_table_id AND e.visible
     CROSS JOIN LATERAL (
       SELECT CASE
         WHEN f.type = 'link' THEN 'link'
         WHEN k.aggregation = 'count' THEN 'number'
         WHEN k.aggregation = 'list' AND d.type NOT IN ('link', 'lookup') THEN 'list'
         WHEN k.aggregation IN ('sum', 'average') AND d.type = 'number' THEN 'number'
         WHEN k.aggregation IN ('min', 'max') AND d.type IN ('number', 'date', 'created_at', 'updated_at') THEN d.type
         ELSE 'hidden' END AS type) r
     WHERE f.table_id = t AND f.type IN ('link', 'lookup') AND f.id::text = ANY (named));
END;
$$;
REVOKE EXECUTE ON FUNCTION app.base_linked_fields(uuid, text[]) FROM PUBLIC;

-- The links of a field as (entry_id, target_id, place, visible, name), without those to something in
-- the trash. name is that of a task, project or page. of_entries: only of the entries in $2. ids:
-- only to these targets, an array in SQL.
CREATE FUNCTION app.base_linked_rows_sql(l app.base_linked, of_entries boolean, ids text DEFAULT NULL) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  e app.base_link_end := l.link;
  -- The columns of both ends, of which each has its own index.
  own text := CASE WHEN e.outgoing THEN 'entry_id' ELSE 'target_entry_id' END;
  other text := CASE WHEN NOT e.outgoing THEN 'entry_id' ELSE format('target_%s_id', e.other_kind) END;
  chosen text;
BEGIN
  IF e.link_id IS NULL THEN
    RETURN 'SELECT NULL::uuid AS entry_id, NULL::uuid AS target_id, 0::bigint AS place, false AS visible,
                   NULL::text AS name WHERE false';
  END IF;
  chosen := format('l.field_id = %L', e.link_id)
    || CASE WHEN of_entries THEN format(' AND l.%I = ANY ($2)', own) ELSE '' END
    || CASE WHEN ids IS NOT NULL THEN format(' AND l.%I = ANY (%s)', other, ids) ELSE '' END;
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
REVOKE EXECUTE ON FUNCTION app.base_linked_rows_sql(app.base_linked, boolean, text) FROM PUBLIC;

-- The entries that a field links to as (id, value), to join with the links r. For all entries at once
-- every target is read once, for some entries each target by its id. OFFSET 0 keeps the documents out
-- of the join either way.
CREATE FUNCTION app.base_linked_targets_sql(l app.base_linked, value text, of_entries boolean) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN of_entries
    THEN format('LATERAL (SELECT x.id, %s AS value FROM app.base_entry x WHERE x.id = r.target_id OFFSET 0)', value)
    ELSE format('(SELECT x.id, %s AS value FROM app.base_entry x WHERE x.table_id = %L OFFSET 0)',
                value, (l.link).other_table_id) END
$$;
REVOKE EXECUTE ON FUNCTION app.base_linked_targets_sql(app.base_linked, text, boolean) FROM PUBLIC;

-- The value of a field at the entries that have links, as (entry_id, value), of a lookup also hidden,
-- the number of targets it lacks. A list has at most as many values as $3 and about 100,000
-- characters, and tells in more how many it leaves out.
CREATE FUNCTION app.base_linked_values_sql(l app.base_linked, of_entries boolean) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  linked text := app.base_linked_rows_sql(l, of_entries);
  target text := app.base_value_sql(l.target_id, l.target_type, 'x');
BEGIN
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
REVOKE EXECUTE ON FUNCTION app.base_linked_values_sql(app.base_linked, boolean) FROM PUBLIC;

-- The name of the entry x of the table, the same as from app.base_entry_name, which PostgreSQL would
-- call for every entry.
CREATE FUNCTION app.base_link_name_sql(t uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT format(CASE f.type
           WHEN 'single_select' THEN '(SELECT o.name FROM app.base_field_option o
                                        WHERE o.field_id = %1$L AND o.id::text = x.doc ->> %1$L)'
           ELSE '(x.doc ->> %1$L)' END, f.id)
    FROM app.base_field f WHERE f.table_id = t ORDER BY f.position, f.id LIMIT 1
$$;
REVOKE EXECUTE ON FUNCTION app.base_link_name_sql(uuid) FROM PUBLIC;

-- Joins the values of those fields to the entry e that the statement mentions: their alias is the id
-- of the field, which is nowhere else in double quotes.
CREATE FUNCTION app.base_linked_joins(linked app.base_linked[], statement text) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(string_agg(format(' LEFT JOIN (%s) %I ON %2$I.entry_id = e.id',
                                    app.base_linked_values_sql(l, false), l.field_id), ''), '')
    FROM unnest(linked) l WHERE strpos(statement, format('%I.', l.field_id)) > 0
$$;
REVOKE EXECUTE ON FUNCTION app.base_linked_joins(app.base_linked[], text) FROM PUBLIC;

-- Until the end of the calling function, joins of its statements are done by hash or merge. PostgreSQL
-- takes a condition on a document for one that hardly any entry meets, and would then go through all
-- values that are read through links once per entry. What is LATERAL still goes entry by entry.
CREATE FUNCTION app.join_without_loops() RETURNS void
  LANGUAGE sql VOLATILE
AS $$
  SELECT set_config('enable_nestloop', 'off', true)
$$;
REVOKE EXECUTE ON FUNCTION app.join_without_loops() FROM PUBLIC;

-- What the fields of type lookup have at entries of the table, without those that are empty and lack
-- nothing. hidden: targets that the account does not see. more: values beyond the first ones, which
-- are at most this many. Nothing without the right to see the table.
CREATE FUNCTION app.base_entry_lookups(t uuid, entries uuid[], fields uuid[], most integer)
  RETURNS TABLE (entry_id uuid, field_id uuid, value jsonb, hidden integer, more integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Restores it after app.join_without_loops.
  SET enable_nestloop = on
AS $$
DECLARE
  l app.base_linked;
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN;
  END IF;
  FOREACH l IN ARRAY app.base_linked_fields(t, fields::text[]) LOOP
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

-- ------------------------------------------------------------------------------------- the filter

-- Whether a value compares with one of those given, as in app.base_filter_sql. entry is the alias of
-- the entry whose field it is, null for a value that is read through links.
CREATE FUNCTION app.base_matching_sql(
  entry text, field uuid, type text, value text, op text, given jsonb, path text, INOUT docs jsonb[], OUT matching text
)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  symbol CONSTANT text := CASE op WHEN 'lt' THEN '<' WHEN 'lte' THEN '<=' WHEN 'gt' THEN '>' WHEN 'gte' THEN '>='
                                  ELSE '=' END;
  known integer;
BEGIN
  IF type = 'hidden' THEN
    NULL;
  ELSIF op = 'contains' THEN
    SELECT string_agg(format('strpos(lower(%s), lower($1 #>> ''{%s,%s}'')) > 0', value, path, v.n - 1), ' OR ')
      INTO matching
      FROM jsonb_array_elements(given) WITH ORDINALITY v(item, n);
  ELSIF type IN ('created_at', 'updated_at') THEN
    SELECT string_agg(
             CASE WHEN v.item ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                  THEN format('(%s AT TIME ZONE ''UTC'')::date %s ($1 #>> ''{%s,%s}'')::date',
                              CASE WHEN entry IS NULL THEN value ELSE format('%I.%I', entry, type) END,
                              symbol, path, v.n - 1)
                  ELSE format('%s %s ($1 #>> ''{%s,%s}'')::timestamptz', value, symbol, path, v.n - 1)
             END, ' OR ')
      INTO matching
      FROM jsonb_array_elements_text(given) WITH ORDINALITY v(item, n) WHERE v.item IS NOT NULL;
  ELSIF op NOT IN ('eq', 'ne') THEN
    matching := format('%s %s ($1 #>> ''{%s,0}'')::%s', value, symbol, path,
                       CASE type WHEN 'number' THEN 'numeric' ELSE 'text' END);
  ELSIF entry IS NULL OR type IN ('created_by', 'updated_by') THEN
    matching := format('%s = ANY (ARRAY(SELECT v.item::%s FROM jsonb_array_elements_text($1 #> ''{%s}'') v(item)))',
                       value, CASE type WHEN 'number' THEN 'numeric' WHEN 'date' THEN 'text' ELSE 'uuid' END, path);
  ELSE
    -- As documents, because these are what the index knows.
    known := cardinality(docs);
    docs := docs || ARRAY(
      SELECT jsonb_build_object(field, CASE type WHEN 'multi_select' THEN jsonb_build_array(v.item) ELSE v.item END)
        FROM jsonb_array_elements(given) v(item) WHERE v.item <> 'null'::jsonb);
    matching := format('%I.doc @> ANY ($3[%s:%s])', entry, known + 1, cardinality(docs));
  END IF;
  matching := COALESCE(matching, 'false');
END;
$$;
REVOKE EXECUTE ON FUNCTION app.base_matching_sql(text, uuid, text, text, text, jsonb, text, jsonb[]) FROM PUBLIC;

-- As before, with the fields of app.base_linked_fields. A link is compared by the ids it leads to and a
-- list by its values, with eq and ne alone, and one of them is enough to match. A lookup that is
-- hidden takes every comparison and has the empty value.
--
-- source is where the entry e comes from: the table, or what has one of the links asked for, each
-- looked up by its id. That is far less than the table as a rule and no worse if not.
DROP FUNCTION app.base_filter_sql(uuid, jsonb);
CREATE FUNCTION app.base_filter_sql(
  t uuid, filter jsonb, linked app.base_linked[], OUT source text, OUT conditions text, OUT docs jsonb[]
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
BEGIN
  source := 'app.base_entry e';
  conditions := '';
  docs := '{}';
  FOR c IN
    SELECT f.id, COALESCE(l.type, f.type) AS type, COALESCE(l.value, app.base_value_sql(f.id, f.type)) AS value, l AS link,
           CASE WHEN l.field_id IS NULL THEN 'e' END AS entry, a.entry ->> 'op' AS op,
           a.entry -> 'values' AS given, format('filter,%s,values', a.n - 1) AS path
      FROM jsonb_array_elements(filter) WITH ORDINALITY a(entry, n)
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
      -- None of them under an OR, where PostgreSQL could not make a join of it.
      IF c.op = 'ne' THEN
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
    conditions := conditions || format(CASE c.op WHEN 'ne' THEN ' AND (%s) IS NOT TRUE' ELSE ' AND (%s)' END, matching);
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.base_filter_sql(uuid, jsonb, app.base_linked[]) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- the reading

-- As before, with links and lookups. A link is ordered by the name of its first target that the account
-- sees, a list not at all.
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
    SELECT a.entry ->> 'field'
      FROM jsonb_array_elements(COALESCE(request -> 'filter', '[]') || COALESCE(request -> 'sort', '[]')) a(entry)));
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, COALESCE(request -> 'filter', '[]'), linked) b;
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
       WHERE %5$s ORDER BY %6$sh.position, h.id LIMIT ($1 ->> 'limit')::integer)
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
    array_to_string(keys, ', '), source)
    USING request, t, docs, options;
END;
$$;

-- As before, with links and lookups. The summary of a lookup has in hidden how many targets the values
-- of the entries lack. An entry counts in the group of each target of a link, whose group also has its
-- name, and hidden next to the groups is what they lack.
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
  result     jsonb;
  groups     jsonb;
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.view') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  linked := app.base_linked_fields(t, ARRAY(
    SELECT a.entry ->> 'field' FROM jsonb_array_elements(COALESCE(request -> 'filter', '[]')) a(entry)
    UNION ALL SELECT a.id FROM jsonb_array_elements_text(COALESCE(request -> 'fields', '[]')) a(id)
    UNION ALL SELECT request #>> '{group,field}'));
  SELECT b.source, b.conditions, b.docs INTO source, conditions, docs
    FROM app.base_filter_sql(t, COALESCE(request -> 'filter', '[]'), linked) b;
  FOR f IN
    SELECT bf.id, COALESCE(l.type, bf.type) AS type, COALESCE(l.value, app.base_value_sql(bf.id, bf.type)) AS value, a.n,
           l.field_id IS NOT NULL AS linked
      FROM jsonb_array_elements_text(COALESCE(request -> 'fields', '[]')) WITH ORDINALITY a(id, n)
      LEFT JOIN app.base_field bf ON bf.table_id = t AND bf.id::text = a.id
      LEFT JOIN unnest(linked) l ON l.field_id = bf.id
     ORDER BY a.n
  LOOP
    IF (f.type IN ('number', 'date', 'created_at', 'updated_at', 'hidden')) IS NOT TRUE THEN
      RAISE EXCEPTION 'not a field of the table that has a summary' USING ERRCODE = 'check_violation';
    END IF;
    columns := columns || format(', %s AS v%s', f.value, f.n);
    results := results || format(
      CASE f.type WHEN 'number'
        THEN '%1$L, jsonb_build_object(''sum'', sum(e.v%2$s), ''average'', avg(e.v%2$s),
                                       ''min'', min(e.v%2$s), ''max'', max(e.v%2$s))'
        ELSE '%1$L, jsonb_build_object(''min'', min(e.v%2$s), ''max'', max(e.v%2$s))' END
      || CASE WHEN f.linked THEN ' || jsonb_build_object(''hidden'', COALESCE(sum(e.h%2$s), 0))' ELSE '' END, f.id, f.n);
    IF f.linked THEN
      columns := columns || format(', %I.hidden AS h%s', f.id, f.n);
    END IF;
  END LOOP;

  IF cardinality(linked) > 0 THEN
    PERFORM app.join_without_loops();
  END IF;

  -- OFFSET 0 has every value read once per entry.
  EXECUTE format($q$
    SELECT jsonb_build_object('count', count(*), 'summary', jsonb_build_object(%s), 'groups', '[]'::jsonb)
      FROM (SELECT 1%s FROM %s%s WHERE e.table_id = $2%s OFFSET 0) e$q$,
    array_to_string(results, ', '), columns, source, app.base_linked_joins(linked, conditions || columns), conditions)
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
    app.base_linked_joins(linked, conditions || columns || key) || joins, conditions);
  IF grouped.type = 'link' AND ((grouped.link).link).other_kind = 'entry' THEN
    grouping_sql := format(
      'SELECT g.key, g.count, g.summary, n.value AS name FROM (%s) g LEFT JOIN %s n ON n.id = g.key', grouping_sql,
      app.base_linked_targets_sql(grouped.link, app.base_link_name_sql(((grouped.link).link).other_table_id), false));
  END IF;
  EXECUTE format($q$
    SELECT jsonb_agg(jsonb_build_object('value', r.key, 'count', r.count, 'summary', r.summary)%s ORDER BY r.rank)
      FROM (SELECT g.*, row_number() OVER (ORDER BY g.key IS NOT NULL, %s, g.key) AS rank
              FROM (%s) g
             ORDER BY rank LIMIT ($1 #>> '{group,limit}')::integer) r$q$,
    CASE grouped.type WHEN 'link' THEN ' || jsonb_build_object(''name'', r.name)' ELSE '' END, ranking, grouping_sql)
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

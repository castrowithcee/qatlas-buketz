-- Results of formulas: one that depends on nothing but its entry has its value in the document under the id
-- of the field, a time as ISO 8601 in UTC, a list as an array, and an empty one is missing. Only the app can
-- calculate it, src/lib/bases/formula-results.ts, right after writing or in the worker. An entry whose
-- formula_revision is below that of its table waits for it, and nobody has to remember that: every
-- other update of an entry takes its number away.

-- { field id: { code, message } } of the formulas that have an error instead of a value.
ALTER TABLE app.base_entry ADD COLUMN formula_errors jsonb CHECK (jsonb_typeof(formula_errors) = 'object');
-- Finds and counts the entries that wait.
CREATE INDEX base_entry_formula_idx ON app.base_entry (table_id, formula_revision, id);

CREATE FUNCTION app.outdate_base_entry() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.formula_revision := 0;
  RETURN NEW;
END;
$$;
CREATE TRIGGER base_entry_outdated BEFORE UPDATE ON app.base_entry
  FOR EACH ROW WHEN (OLD.formula_revision > 0 AND NEW.formula_revision = OLD.formula_revision
                     AND OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION app.outdate_base_entry();

-- How many entries of the table wait, none for who does not see it.
CREATE FUNCTION app.base_pending_count(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((
    SELECT (SELECT count(*)::integer FROM app.base_entry e
             WHERE e.table_id = bt.id AND e.formula_revision < bt.formula_revision)
      FROM app.base_table bt
     WHERE bt.id = t AND bt.formula_revision > 0 AND app.has_place_permission(bt.base_id, 'project.view')), 0)
$$;

-- ------------------------------------------------------------------------------------- calculating

-- What it takes to calculate the kept formulas of these entries, one object for each of their tables that
-- keeps or kept any: { tableId, revision, timeZone, fields, options, accounts, entries }, where fields are
-- those of app.base_formula_fields that matter, options and accounts names by id, and entries
-- { id, values, createdAt, updatedAt, createdBy, updatedBy }. For the worker and for who sees the base,
-- which is all that these formulas depend on.
--
-- The revision is read before anything it counts. held: the names of the accounts stay as they are until
-- the end of the transaction. Whoever changes one afterwards finds the entries as they were written.
CREATE FUNCTION app.base_formula_sources(entries uuid[], held boolean) RETURNS SETOF jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  tab record;
  used uuid[];
  named jsonb;
  accounts uuid[];
BEGIN
  FOR tab IN
    SELECT bt.id, bt.formula_revision, b.time_zone
      FROM app.base_table bt JOIN app.base b ON b.id = bt.base_id
     WHERE bt.id IN (SELECT e.table_id FROM app.base_entry e WHERE e.id = ANY (entries)) AND bt.formula_revision > 0
       AND (app.acting_account() IS NULL OR app.has_place_permission(bt.base_id, 'project.view'))
     ORDER BY bt.id
  LOOP
    used := ARRAY(SELECT DISTINCT u.used_field_id
                    FROM app.base_formula m JOIN app.base_formula_use u ON u.field_id = m.field_id
                   WHERE m.table_id = tab.id AND m.stored);
    accounts := ARRAY(
      SELECT DISTINCT a.id
        FROM app.base_field f
        JOIN app.base_entry e ON e.table_id = tab.id AND e.id = ANY (entries)
       CROSS JOIN LATERAL (SELECT CASE f.type WHEN 'person' THEN (e.doc ->> f.id::text)::uuid
                                              WHEN 'created_by' THEN e.created_by ELSE e.updated_by END AS id) a
       WHERE f.id = ANY (used) AND f.type IN ('person', 'created_by', 'updated_by') AND a.id IS NOT NULL);
    IF held THEN
      PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (accounts) ORDER BY u.id FOR SHARE;
    END IF;
    named := (SELECT COALESCE(jsonb_object_agg(u.id, u.name), '{}') FROM app.auth_user u WHERE u.id = ANY (accounts));
    RETURN QUERY SELECT jsonb_build_object(
      'tableId', tab.id, 'revision', tab.formula_revision, 'timeZone', tab.time_zone, 'accounts', named,
      'fields', (SELECT COALESCE(jsonb_agg(f.field), '[]') FROM app.base_formula_fields(ARRAY[tab.id]) f (field)
                  WHERE (f.field ->> 'id')::uuid = ANY (used) OR (f.field #>> '{formula,stored}')::boolean),
      'options', (SELECT COALESCE(jsonb_object_agg(o.id, o.name), '{}') FROM app.base_field_option o
                   WHERE o.field_id = ANY (used)),
      'entries', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                           'id', e.id,
                           'values', (SELECT COALESCE(jsonb_object_agg(k.id, e.doc -> k.id), '{}')
                                        FROM unnest(used::text[]) k (id) WHERE e.doc ? k.id),
                           'createdAt', e.created_at, 'updatedAt', e.updated_at,
                           'createdBy', e.created_by, 'updatedBy', e.updated_by) ORDER BY e.id), '[]')
                    FROM app.base_entry e WHERE e.table_id = tab.id AND e.id = ANY (entries)));
  END LOOP;
END;
$$;

-- Keeps results that were calculated with this revision, [{ id, values, errors }], values by the id of the
-- field and errors null without any. What an entry has of other formulas goes, such as of one that is no
-- longer kept. Nothing happens when the table has another revision by now, and to an entry that does
-- not wait. Counts neither as a change of the entry nor of its table.
CREATE FUNCTION app.keep_base_results(t uuid, revision integer, results jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place uuid;
  current integer;
  written integer;
BEGIN
  SELECT bt.base_id, bt.formula_revision INTO place, current FROM app.base_table bt WHERE bt.id = t;
  IF app.acting_account() IS NOT NULL AND app.has_place_permission(place, 'project.view') IS NOT TRUE THEN
    RAISE EXCEPTION 'the account does not see the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current IS DISTINCT FROM revision THEN
    RETURN 0;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(results) r(entry)
     CROSS JOIN LATERAL jsonb_each(r.entry -> 'values') v(field, value)
      LEFT JOIN app.base_formula m ON m.table_id = t AND m.stored AND m.field_id::text = v.field
      LEFT JOIN LATERAL (SELECT m.result ->> 'kind' = 'list' AS list,
                                CASE m.result ->> 'kind' WHEN 'list' THEN m.result -> 'of' ELSE m.result END AS item) k ON true
     WHERE (jsonb_typeof(v.value) = 'array') IS DISTINCT FROM k.list OR v.value = '[]'
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(
                                   CASE jsonb_typeof(v.value) WHEN 'array' THEN v.value ELSE jsonb_build_array(v.value) END) i(value)
                    WHERE (jsonb_typeof(i.value) = CASE k.item ->> 'kind' WHEN 'number' THEN 'number'
                                                     WHEN 'boolean' THEN 'boolean' ELSE 'string' END
                           AND (k.item ->> 'kind' <> 'date' OR (i.value #>> '{}') ~ CASE WHEN (k.item ->> 'time')::boolean
                             THEN '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
                             ELSE '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' END)) IS NOT TRUE)) THEN
    RAISE EXCEPTION 'a result does not fit the formulas of the table' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE app.base_entry b
     SET doc = (b.doc - ARRAY(SELECT f.id::text FROM app.base_field f WHERE f.table_id = t AND f.type = 'formula'))
               || (r.entry -> 'values'),
         formula_errors = NULLIF(r.entry -> 'errors', 'null'), formula_revision = revision
    FROM jsonb_array_elements(results) r(entry)
   WHERE b.id = (r.entry ->> 'id')::uuid AND b.table_id = t AND b.formula_revision < revision;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END;
$$;

-- For the worker: locks the next entries of the table that wait, behind a place in the order of what
-- they were calculated with. It leaves out those that somebody changes right now, who calculates them as
-- well, and thereby waits for nobody but who changes fields of the base. Null while another worker
-- does the same.
CREATE FUNCTION app.hold_pending_base_entries(t uuid, after_revision integer, after_id uuid, most integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  revision integer;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker calculates tables' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('base_calculation ' || t, 0)) THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM app.base b WHERE b.id = (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t) FOR SHARE;
  revision := (SELECT bt.formula_revision FROM app.base_table bt WHERE bt.id = t);
  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', h.id, 'revision', h.formula_revision)
                              ORDER BY h.formula_revision, h.id), '[]')
      FROM (SELECT e.id, e.formula_revision FROM app.base_entry e
             WHERE e.table_id = t AND e.formula_revision < revision
               AND (e.formula_revision, e.id) > (after_revision, after_id)
             ORDER BY e.formula_revision, e.id LIMIT most FOR NO KEY UPDATE SKIP LOCKED) h);
END;
$$;

-- For the worker: tells open pages and other readers to look at the table again. Without a version, because
-- it has the same as before.
CREATE FUNCTION app.tell_base_calculation(t uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker calculates tables' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.append_change(bt.workspace_id, bt.base_id, 'base_table', bt.id, 'upsert', NULL, NULL)
     FROM app.base_table bt WHERE bt.id = t;
END;
$$;

-- For the worker: whether no entry of the table waits any more. It waits for everybody who writes entries
-- of the base: they may have read the formulas and names before a change and would leave entries behind
-- that nobody calculates.
CREATE FUNCTION app.is_base_calculated(t uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker calculates tables' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM app.base b WHERE b.id = (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t) FOR NO KEY UPDATE;
  RETURN NOT EXISTS (SELECT 1 FROM app.base_table bt JOIN app.base_entry e
                                ON e.table_id = bt.id AND e.formula_revision < bt.formula_revision
                      WHERE bt.id = t);
END;
$$;

-- The name of an account goes into the results of formulas that read fields with people. Whoever renames
-- it needs no right in the bases with its name and learns nothing about them. app.delete_account empties
-- the values that name it in the same transaction.
CREATE FUNCTION app.outdate_account_name() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.outdate_base_tables(ARRAY(
    SELECT DISTINCT f.table_id
      FROM app.base_formula m
      JOIN app.base_formula_use u ON u.field_id = m.field_id
      JOIN app.base_field f ON f.id = u.used_field_id
     WHERE m.stored AND CASE f.type
       -- Without the table, see app.base_values_of_account.
       WHEN 'person' THEN EXISTS (SELECT 1 FROM app.base_entry b WHERE b.doc @> jsonb_build_object(f.id, NEW.id))
       WHEN 'created_by' THEN EXISTS (SELECT 1 FROM app.base_entry b
                                       WHERE b.table_id = f.table_id AND b.created_by = NEW.id)
       WHEN 'updated_by' THEN EXISTS (SELECT 1 FROM app.base_entry b
                                       WHERE b.table_id = f.table_id AND b.updated_by = NEW.id)
       ELSE false END));
  IF NEW.deleted_at IS NOT NULL THEN
    PERFORM app.queue_base_formulas(ARRAY(
      SELECT bt.id FROM app.base_values_of_account(NEW.id) v
        JOIN app.base_entry b ON b.id = v.entry_id
        JOIN app.base_table bt ON bt.id = b.table_id AND bt.formula_revision > 0));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_base_formulas AFTER UPDATE OF name, deleted_at ON app.auth_user
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION app.outdate_account_name();

-- ------------------------------------------------------------------------------------- reading

-- The type of a field whose values are compared, ordered and summarized like those of a formula. A list is
-- like several options: one of its values is enough.
CREATE FUNCTION app.base_formula_type(result jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE result ->> 'kind'
    WHEN 'list' THEN 'multi_select'
    WHEN 'number' THEN 'number'
    WHEN 'boolean' THEN 'checkbox'
    WHEN 'date' THEN CASE WHEN (result ->> 'time')::boolean THEN 'created_at' ELSE 'date' END
    WHEN 'text' THEN 'text'
  END
$$;

-- As before. A kept result counts from the revision on since which the formula has this type, given as that
-- of app.base_formula_type.
CREATE OR REPLACE FUNCTION app.base_value_sql(field uuid, type text, entry text DEFAULT 'e') RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN m.field_id IS NOT NULL THEN
      format(CASE type WHEN 'date' THEN '(CASE WHEN %1$I.formula_revision >= %2$s THEN %3$s END COLLATE "C")'
                       ELSE '(CASE WHEN %1$I.formula_revision >= %2$s THEN %3$s END)' END,
             entry, m.since,
             format(CASE type WHEN 'number' THEN '(%I.doc -> %L)::numeric'
                              WHEN 'checkbox' THEN '(%I.doc -> %L)::boolean'
                              WHEN 'multi_select' THEN '(%I.doc -> %L)'
                              WHEN 'created_at' THEN '(%I.doc ->> %L)::timestamptz'
                              ELSE '(%I.doc ->> %L)' END, entry, m.field_id))
    WHEN type = 'number' THEN format('(%I.doc -> %L)::numeric', entry, field)
    WHEN type = 'checkbox' THEN format('(%I.doc -> %L)::boolean', entry, field)
    WHEN type = 'multi_select' THEN format('(%I.doc -> %L)', entry, field)
    WHEN type = 'date' THEN format('((%I.doc ->> %L) COLLATE "C")', entry, field)
    WHEN type IN ('created_at', 'updated_at') THEN format('date_trunc(''milliseconds'', %I.%I)', entry, type)
    WHEN type IN ('created_by', 'updated_by') THEN format('%I.%I', entry, type)
    ELSE format('(%I.doc ->> %L)', entry, field)
  END
    FROM (SELECT 1) one LEFT JOIN app.base_formula m ON m.field_id = field
$$;

-- As before, also with formulas, and with lookups that read one. A formula has nothing but its type and
-- its value, which is in the entry itself. One whose results are not kept is refused.
CREATE OR REPLACE FUNCTION app.base_linked_fields(t uuid, named text[]) RETURNS app.base_linked[]
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.base_field f
                  WHERE f.table_id = t AND f.type IN ('link', 'lookup', 'formula') AND f.id::text = ANY (named)) THEN
    RETURN '{}';
  END IF;
  IF EXISTS (SELECT 1 FROM app.base_field f
              WHERE f.table_id = t AND f.type = 'formula' AND f.id::text = ANY (named)
                AND NOT EXISTS (SELECT 1 FROM app.base_formula m WHERE m.field_id = f.id AND m.stored)) THEN
    RAISE EXCEPTION 'the results of the formula are not kept' USING ERRCODE = 'check_violation';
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
    SELECT ROW(f.id, f.workspace_id, NULL::app.base_link_end, NULL, NULL, NULL, x.type,
               app.base_value_sql(f.id, x.type))::app.base_linked
      FROM app.base_field f JOIN app.base_formula m ON m.field_id = f.id
     CROSS JOIN LATERAL (SELECT app.base_formula_type(m.result) AS type) x
     WHERE f.table_id = t AND f.id::text = ANY (named));
END;
$$;

-- As before, and field can be a formula. Its value is in the document of the entry even without an alias.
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
  -- The entry with the document that has the value.
  own CONSTANT text := COALESCE(entry, CASE WHEN result IS NOT NULL THEN 'e' END);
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
  ELSIF own IS NULL OR type IN ('created_by', 'updated_by') THEN
    matching := format('%s = ANY (ARRAY(SELECT v.item::%s FROM jsonb_array_elements_text($1 #> ''{%s}'') v(item)))',
                       value, CASE type WHEN 'number' THEN 'numeric' WHEN 'date' THEN 'text' ELSE 'uuid' END, path);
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

-- As before, but a formula has a value of the entry itself and nothing that is hidden.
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
           CASE WHEN bf.type <> 'formula' THEN l END AS link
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
         CASE WHEN l.field_id IS NULL THEN format('e.%I', bf.type) ELSE l.value END AS moment,
         CASE WHEN bf.type <> 'formula' THEN l END AS link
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

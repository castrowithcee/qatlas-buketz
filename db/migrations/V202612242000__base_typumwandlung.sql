-- Changing the type of a field of a base. The field has its new type at once, its values follow in parts by the
-- worker, those of entries in the trash too. Until then a value of the former type stays where it is, but
-- everything that reads takes it for not there. Which values those are does not show in their form: a text and
-- the id of an option are both strings. So every entry names the conversions that are done with it.

-- Ids of conversions. Everything that writes a value of the new type adds the running one, see
-- app.mark_base_converted. Those of conversions that are over mean nothing.
ALTER TABLE app.base_entry_with_trash ADD COLUMN converted uuid[];
-- Of app.base_conversion, null while none runs.
ALTER TABLE app.base_field_with_trash ADD COLUMN conversion_id uuid;

CREATE OR REPLACE VIEW app.base_entry WITH (security_invoker = true) AS
  SELECT x.id, x.workspace_id, x.base_id, x.table_id, x.doc, x.position, x.version, x.changed,
         x.created_at, x.created_by, x.updated_at, x.updated_by, x.formula_revision, x.formula_errors, x.converted
    FROM app.base_entry_with_trash x WHERE x.deleted_at IS NULL;
CREATE OR REPLACE VIEW app.base_field WITH (security_invoker = true) AS
  SELECT x.id, x.workspace_id, x.base_id, x.table_id, x.name, x.description, x.type, x.number_format, x.currency,
         x.required, x.default_value, x.position, x.version, x.created_at, x.multiple, x.link_field_id, x.lacks,
         x.conversion_id
    FROM app.base_field_with_trash x WHERE NOT x.away;

CREATE TABLE app.base_conversion (
  id           uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  field_id     uuid        NOT NULL UNIQUE,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  table_id     uuid        NOT NULL,
  from_type    text        NOT NULL,
  -- All options of the field as { id, name, active } when it began, so that a new name changes no result.
  options      jsonb       NOT NULL,
  -- The entries that had a value then, and those that the worker is done with.
  total        integer     NOT NULL,
  done         integer     NOT NULL DEFAULT 0,
  -- How many values may be lost, as somebody has confirmed, and how many were.
  may_empty    integer     NOT NULL,
  emptied      integer     NOT NULL DEFAULT 0,
  -- Only values are left that would be lost beyond that. Goes on when somebody writes them.
  blocked      boolean     NOT NULL DEFAULT false,
  -- Who changes the entries by it.
  account_id   uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (field_id, table_id, base_id, workspace_id)
    REFERENCES app.base_field_with_trash (id, table_id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_conversion_table_idx ON app.base_conversion (table_id);
CREATE INDEX base_conversion_account_idx ON app.base_conversion (account_id) WHERE account_id IS NOT NULL;
REVOKE INSERT, UPDATE, DELETE ON app.base_conversion FROM buketz_app;
ALTER TABLE app.base_conversion ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_conversion_select ON app.base_conversion FOR SELECT
  USING (field_id IN (SELECT f.id FROM app.base_field f));

-- ------------------------------------------------------------------------------------- reading

-- SQL of a value in the document of an entry, null as long as it has the former type.
CREATE FUNCTION app.base_converted_sql(conversion uuid, entry text, value text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN conversion IS NULL THEN value
    ELSE format('(CASE WHEN %I.converted @> ARRAY[%L]::uuid[] THEN %s END)', entry, conversion, value) END
$$;
REVOKE EXECUTE ON FUNCTION app.base_converted_sql(uuid, text, text) FROM PUBLIC;

ALTER FUNCTION app.base_value_sql(uuid, text, text) RENAME TO base_stored_value_sql;
-- As before, but without a value that is still to be converted, whose form would not even fit.
CREATE FUNCTION app.base_value_sql(field uuid, type text, entry text DEFAULT 'e') RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.base_converted_sql((SELECT f.conversion_id FROM app.base_field_with_trash f WHERE f.id = field), entry,
                                app.base_stored_value_sql(field, type, entry))
$$;
REVOKE EXECUTE ON FUNCTION app.base_value_sql(uuid, text, text) FROM PUBLIC;

-- The name of an entry, null while it is still to be converted: conversion is that of the field,
-- converted what the entry is done with.
CREATE FUNCTION app.base_entry_name(first uuid, type text, doc jsonb, conversion uuid, converted uuid[]) RETURNS jsonb
  LANGUAGE sql STABLE
AS $$
  SELECT CASE WHEN conversion IS NULL OR converted @> ARRAY[conversion] THEN app.base_entry_name(first, type, doc) END
$$;

-- As before, but a document that is found by a value of the former type does not count.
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
    IF result IS NOT NULL OR EXISTS (SELECT 1 FROM app.base_field_with_trash f
                                      WHERE f.id = field AND f.conversion_id IS NOT NULL) THEN
      matching := format('%s AND %s IS NOT NULL', matching, value);
    END IF;
  END IF;
  matching := COALESCE(matching, 'false');
END;
$$;

-- As before, without a name that is still to be converted.
CREATE OR REPLACE FUNCTION app.base_link_name_sql(t uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((
    SELECT app.base_converted_sql(f.conversion_id, 'x', format(CASE f.type
             WHEN 'single_select' THEN '(SELECT o.name FROM app.base_field_option o
                                          WHERE o.field_id = %1$L AND o.id::text = x.doc ->> %1$L)'
             ELSE '(x.doc ->> %1$L)' END, f.id))
      FROM app.base_field f WHERE f.table_id = t ORDER BY f.position, f.id LIMIT 1), 'NULL::text')
$$;

-- As before, without the name of an entry that is still to be converted.
CREATE OR REPLACE FUNCTION app.base_entry_links(t uuid, entries uuid[], fields uuid[], names integer)
  RETURNS TABLE (entry_id uuid, field_id uuid, targets jsonb, named jsonb, hidden integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  WITH ends AS MATERIALIZED (
    SELECT bt.workspace_id, e.*
      FROM app.base_table bt CROSS JOIN LATERAL app.base_link_ends(bt.id) e
     WHERE bt.id = t AND app.has_place_permission(bt.base_id, 'project.view')
       AND (fields IS NULL OR e.field_id = ANY (fields))
  )
  SELECT b.id, e.field_id, COALESCE(o.targets, '[]'), COALESCE(n.named, '[]'),
         CASE WHEN e.visible THEN 0 ELSE o.total END
    FROM ends e
   CROSS JOIN LATERAL (
     SELECT f.id, f.type, f.conversion_id FROM app.base_field f
      WHERE f.table_id = e.other_table_id ORDER BY f.position, f.id LIMIT 1) first
    JOIN app.base_entry b ON b.id = ANY (entries) AND b.table_id = t
   CROSS JOIN LATERAL (
     SELECT count(*)::integer AS total, jsonb_agg(l.id ORDER BY l.place, l.id) FILTER (WHERE e.visible) AS targets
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

-- As before. pending names by entry the fields whose value is still to be converted, null while none runs.
CREATE OR REPLACE FUNCTION app.base_formula_sources(entries uuid[], held boolean) RETURNS SETOF jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  tab record;
  used uuid[];
  named jsonb;
  accounts uuid[];
  -- The running conversions by the field that they convert.
  conversions jsonb;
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
    conversions := (SELECT jsonb_object_agg(f.id, f.conversion_id) FROM app.base_field f
                     WHERE f.id = ANY (used) AND f.conversion_id IS NOT NULL);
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
                                        FROM unnest(used::text[]) k (id)
                                       WHERE e.doc ? k.id AND (conversions IS NULL OR NOT conversions ? k.id
                                         OR e.converted @> ARRAY[(conversions ->> k.id)::uuid])),
                           'createdAt', e.created_at, 'updatedAt', e.updated_at,
                           'createdBy', e.created_by, 'updatedBy', e.updated_by) ORDER BY e.id), '[]')
                    FROM app.base_entry e WHERE e.table_id = tab.id AND e.id = ANY (entries)),
      'pending', CASE WHEN conversions IS NOT NULL THEN (
        SELECT COALESCE(jsonb_object_agg(p.id, p.fields), '{}')
          FROM (SELECT e.id, jsonb_agg(k.key) AS fields
                  FROM app.base_entry e JOIN jsonb_each_text(conversions) k
                    ON e.doc ? k.key AND (e.converted @> ARRAY[k.value::uuid]) IS NOT TRUE
                 WHERE e.table_id = tab.id AND e.id = ANY (entries) GROUP BY e.id) p) END);
  END LOOP;
END;
$$;

-- As before. pending: those of the fields whose value is still to be converted.
DROP FUNCTION app.base_formula_values(uuid, uuid[], uuid[], jsonb, bigint);
CREATE FUNCTION app.base_formula_values(t uuid, fields uuid[], entries uuid[], request jsonb, most bigint)
  RETURNS TABLE (id uuid, waits boolean, errors jsonb, "values" jsonb, pending uuid[])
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
  unready    text;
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

-- As before, without what is still to be converted. The entry comes again with the converted value.
CREATE OR REPLACE FUNCTION app.search_source_base_entry(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  SELECT e.id, e.workspace_id, ARRAY[e.base_id], 'base_table', e.table_id, coalesce(t.title, ''), coalesce(t.body, ''),
         e.created_by, NULL, false, e.updated_at, NULL::uuid, '{}'::uuid[], false, t.starts, t.headings
    FROM app.base_entry e
   -- Entry by entry, because the planner knows nothing of how many there are.
   CROSS JOIN LATERAL (
     SELECT max(p.text) FILTER (WHERE p.n = 1) AS title,
            string_agg(p.text, E'\n' ORDER BY p.n) FILTER (WHERE p.n > 1) AS body,
            array_agg(p.start::integer ORDER BY p.n) FILTER (WHERE p.n > 1) AS starts,
            array_agg(p.key ORDER BY p.n) FILTER (WHERE p.n > 1) AS headings
       FROM (
         SELECT l.*, 1 + coalesce(sum(length(l.text) + 1) FILTER (WHERE l.n > 1) OVER (
                           ORDER BY l.n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS start
           FROM (
             SELECT f.n, f.key, normalize(CASE f.type
                      WHEN 'single_select' THEN (
                        SELECT o.name FROM app.base_field_option o
                         WHERE o.id = (e.doc ->> f.key)::uuid AND o.field_id = f.id)
                      WHEN 'multi_select' THEN (
                        SELECT string_agg(o.name, ', ' ORDER BY v.n)
                          FROM jsonb_array_elements_text(e.doc -> f.key) WITH ORDINALITY v (id, n)
                          JOIN app.base_field_option o ON o.id = v.id::uuid AND o.field_id = f.id)
                      -- The search takes both signs for the end of a word, so 1234.5 is found as well.
                      WHEN 'number' THEN replace(e.doc ->> f.key, '.', ',')
                      -- Only as the name.
                      WHEN 'date' THEN to_char((e.doc ->> f.key)::date, 'DD.MM.YYYY')
                      ELSE e.doc ->> f.key END, NFC) AS text
               FROM (
                 -- Those of a deleted table count, only app.base_field is without them.
                 SELECT x.id, x.id::text AS key, x.type, x.conversion_id,
                        row_number() OVER (ORDER BY x.position, x.id) AS n
                   FROM app.base_field_with_trash x
                  WHERE x.table_id = e.table_id AND x.deleted_at IS NULL AND x.deleted_with IS NULL) f
              WHERE e.doc ? f.key AND (f.conversion_id IS NULL OR e.converted @> ARRAY[f.conversion_id])
                AND (f.n = 1 OR f.type IN ('text', 'long_text', 'url', 'email', 'single_select', 'multi_select', 'number'))
             UNION ALL
             SELECT 1000000, 'description', normalize(d.text, NFC)
               FROM app.base_entry_description d WHERE d.entry_id = e.id) l
          WHERE l.text <> '') p) t
   WHERE ids IS NULL OR e.id = ANY (ids)
$$;

-- As before, but waits for the conversion of a field, which changes every entry.
CREATE OR REPLACE FUNCTION app.hold_pending_base_entries(t uuid, after_revision integer, after_id uuid, most integer) RETURNS jsonb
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
  -- That calculates as well, and the rest is queued when it ends.
  IF EXISTS (SELECT 1 FROM app.base_conversion c WHERE c.table_id = t AND NOT c.blocked) THEN
    RETURN NULL;
  END IF;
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

-- ------------------------------------------------------------------------------------- the conversion

-- The worker converts the values of the field. Tried until it succeeds.
CREATE FUNCTION app.queue_base_conversion(f uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.job AS j (type, key, payload, max_attempts)
  VALUES ('bases.convert', f::text, jsonb_build_object('fieldId', f), 2147483647)
  ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL
  DO UPDATE SET run_at = LEAST(j.run_at, now())
$$;
REVOKE EXECUTE ON FUNCTION app.queue_base_conversion(uuid) FROM PUBLIC;

-- The next values of a field with their entries, those in the trash too, behind a place in the order of the
-- index. For who manages the base: what becomes of a value only the app can tell.
CREATE FUNCTION app.base_conversion_values(f uuid, after_revision integer, after_id uuid, most integer)
  RETURNS TABLE (id uuid, revision integer, value jsonb, trashed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  SELECT e.id, e.formula_revision, e.doc -> f::text, e.deleted_at IS NOT NULL
    FROM app.base_entry_with_trash e
   WHERE e.table_id = (SELECT b.table_id FROM app.base_field b JOIN app.base_table t ON t.id = b.table_id
                        WHERE b.id = f AND app.has_place_permission(b.base_id, 'project.manage'))
     AND (e.formula_revision, e.id) > (after_revision, after_id) AND e.doc ? f::text
   ORDER BY e.formula_revision, e.id LIMIT most
$$;

-- The saved views that name one of these fields, of all tables in the workspace of a table: also personal ones, whose
-- number is all that others may learn of them. For who manages the base of that table, and only of tables that
-- it sees.
CREATE FUNCTION app.base_views_naming(t uuid, fields uuid[])
  RETURNS TABLE (id uuid, table_id uuid, options jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT v.id, v.table_id, v.options
    FROM app.base_table own
    JOIN app.base_table x ON x.workspace_id = own.workspace_id AND app.has_place_permission(x.base_id, 'project.view')
    JOIN app.base_view v ON v.table_id = x.id
   WHERE own.id = t AND app.has_place_permission(own.base_id, 'project.manage')
     AND x.id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (fields))
     AND EXISTS (SELECT 1 FROM unnest(fields) n (id) WHERE strpos(v.options::text, n.id::text) > 0)
   ORDER BY v.table_id, v.position, v.id
$$;

-- Gives the field its new type and default, adds new options as { id, name }, chooses those of an earlier type
-- again and has the worker convert the values, of which there are total. Returns the options that it
-- changed. Whoever calls it has checked everything else and holds the lock of the base, see
-- src/lib/bases/conversion.ts.
CREATE FUNCTION app.begin_base_conversion(
  f uuid, to_type text, preset jsonb, new_options jsonb, chosen uuid[], total integer, may_empty integer
) RETURNS TABLE (option_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.base_field_with_trash;
  running uuid;
  switched uuid[];
BEGIN
  SELECT s.* INTO target FROM app.base_field_with_trash s
    JOIN app.base_table bt ON bt.id = s.table_id
    JOIN app.base b ON b.id = s.base_id AND b.archived_at IS NULL
   WHERE s.id = f AND NOT s.away AND app.has_place_permission(s.base_id, 'project.manage');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'may not convert the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF target.conversion_id IS NOT NULL OR target.type = to_type
     OR NOT ARRAY[target.type, to_type] <@ ARRAY['text', 'long_text', 'url', 'email', 'number', 'date', 'checkbox',
                                                 'single_select', 'multi_select'] THEN
    RAISE EXCEPTION 'not a field that can be converted to this type' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position)
  SELECT (n.option ->> 'id')::uuid, target.workspace_id, target.base_id, target.table_id, f, n.option ->> 'name', 'gray',
         COALESCE((SELECT max(o.position) FROM app.base_field_option o WHERE o.field_id = f), 0) + n.number
    FROM jsonb_array_elements(new_options) WITH ORDINALITY n (option, number);
  WITH turned AS (
    UPDATE app.base_field_option o SET active = NOT o.active
     WHERE o.field_id = f AND CASE WHEN to_type IN ('single_select', 'multi_select')
             THEN NOT o.active AND o.id = ANY (chosen) ELSE o.active END
    RETURNING o.id)
  SELECT array_agg(d.id) INTO switched FROM turned d;
  -- Without a value there is nothing to wait for.
  IF total > 0 THEN
    INSERT INTO app.base_conversion AS c (field_id, workspace_id, base_id, table_id, from_type, options, total, may_empty,
                                          account_id)
    SELECT f, target.workspace_id, target.base_id, target.table_id, target.type,
           (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'active', o.active)
                                      ORDER BY o.active DESC, o.position, o.id), '[]')
              FROM app.base_field_option o WHERE o.field_id = f),
           begin_base_conversion.total, begin_base_conversion.may_empty, app.acting_account()
    RETURNING c.id INTO running;
    PERFORM app.queue_base_conversion(f);
  END IF;
  UPDATE app.base_field_with_trash s
     SET type = to_type, default_value = preset, currency = NULL,
         number_format = CASE to_type WHEN 'number' THEN 'plain' END, conversion_id = running
   WHERE s.id = f;
  RETURN QUERY SELECT o.id, o.version FROM app.base_field_option o
                WHERE o.id = ANY (switched) OR o.id IN (SELECT (n.option ->> 'id')::uuid FROM jsonb_array_elements(new_options) n (option));
END;
$$;

-- The conversions that an entry is done with, without those that are over, and with another one.
CREATE FUNCTION app.with_base_conversion(t uuid, former uuid[], another uuid[]) RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ARRAY(SELECT c.id FROM app.base_conversion c WHERE c.table_id = t AND c.id = ANY (former || another))
$$;
REVOKE EXECUTE ON FUNCTION app.with_base_conversion(uuid, uuid[], uuid[]) FROM PUBLIC;

-- After writing entries as { id, fields }: what they have now in these fields has the new type, so the worker
-- leaves it alone. The account edits the entries of the table.
CREATE FUNCTION app.mark_base_converted(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.edit') IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write entries of the table' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.base_entry_with_trash e SET converted = app.with_base_conversion(t, e.converted, n.ids)
    FROM (SELECT (x.entry ->> 'id')::uuid AS id, array_agg(f.conversion_id) AS ids
            FROM jsonb_array_elements(entries) x (entry)
           CROSS JOIN LATERAL jsonb_array_elements_text(x.entry -> 'fields') k (id)
            JOIN app.base_field f ON f.id = k.id::uuid AND f.table_id = t AND f.conversion_id IS NOT NULL
           GROUP BY 1) n
   WHERE e.id = n.id AND e.table_id = t AND (e.converted @> n.ids) IS NOT TRUE;
  PERFORM app.queue_base_conversion(c.field_id) FROM app.base_conversion c WHERE c.table_id = t AND c.blocked;
END;
$$;

-- For the worker: locks the next entries of a field that is converted whose value still has the former type,
-- as { from, to, options, mayEmpty, entries }. Leaves out those that somebody changes right now. Null while
-- another worker does the same, and without entries when there is nothing to convert any more.
CREATE FUNCTION app.hold_base_conversion(f uuid, after_revision integer, after_id uuid, most integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  running app.base_conversion;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker converts values' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('base_conversion ' || f, 0)) THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM app.base b WHERE b.id = (SELECT s.base_id FROM app.base_field_with_trash s WHERE s.id = f) FOR SHARE;
  SELECT c.* INTO running FROM app.base_conversion c
    JOIN app.base_field_with_trash s ON s.id = c.field_id AND s.purge_started_at IS NULL WHERE c.field_id = f;
  IF NOT FOUND THEN
    RETURN '{}';
  END IF;
  RETURN jsonb_build_object(
    'from', running.from_type, 'to', (SELECT s.type FROM app.base_field_with_trash s WHERE s.id = f),
    'options', running.options, 'mayEmpty', running.may_empty - running.emptied, 'entries', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', h.id, 'revision', h.formula_revision, 'value', h.value)
                                ORDER BY h.formula_revision, h.id), '[]')
        FROM (SELECT e.id, e.formula_revision, e.doc -> f::text AS value FROM app.base_entry_with_trash e
               WHERE e.table_id = running.table_id AND (e.formula_revision, e.id) > (after_revision, after_id)
                 AND e.doc ? f::text AND (e.converted @> ARRAY[running.id]) IS NOT TRUE
               ORDER BY e.formula_revision, e.id LIMIT most FOR NO KEY UPDATE SKIP LOCKED) h));
END;
$$;

-- For the worker: puts the converted values as { id, value } in the place of the former ones in entries that it
-- holds. A value that is null is lost.
CREATE FUNCTION app.keep_base_conversion(f uuid, results jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  running app.base_conversion;
  unindexed uuid[];
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker converts values' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.base_conversion c
     SET done = c.done + jsonb_array_length(results), blocked = false,
         emptied = c.emptied + (SELECT count(*) FROM jsonb_array_elements(results) x (entry) WHERE x.entry -> 'value' = 'null')
   WHERE c.field_id = f RETURNING c.* INTO STRICT running;
  IF running.emptied > running.may_empty THEN
    RAISE EXCEPTION 'more values would be lost than confirmed' USING ERRCODE = 'check_violation';
  END IF;
  -- The trigger takes only what changes in an entry that is not deleted.
  unindexed := ARRAY(SELECT e.id FROM jsonb_array_elements(results) x (entry)
                       JOIN app.base_entry_with_trash e ON e.id = (x.entry ->> 'id')::uuid
                      WHERE e.deleted_at IS NOT NULL OR e.doc -> f::text = x.entry -> 'value');
  UPDATE app.base_entry_with_trash e
     SET doc = CASE x.entry -> 'value' WHEN 'null' THEN e.doc - f::text
                    ELSE e.doc || jsonb_build_object(f, x.entry -> 'value') END,
         version = e.version + 1, updated_at = now(), updated_by = COALESCE(running.account_id, e.updated_by),
         changed = e.changed || jsonb_build_object(f, e.version + 1),
         converted = app.with_base_conversion(running.table_id, e.converted, ARRAY[running.id])
    FROM jsonb_array_elements(results) x (entry)
   WHERE e.id = (x.entry ->> 'id')::uuid AND e.table_id = running.table_id AND (e.converted @> ARRAY[running.id]) IS NOT TRUE;
  IF cardinality(unindexed) > 0 THEN
    PERFORM app.search_index('base_entry', unindexed);
  END IF;
END;
$$;

-- For the worker: records entries that it has just converted, and without any how far it is. Call it last,
-- because everything that changes in the workspace waits from here on.
CREATE FUNCTION app.record_base_conversion(f uuid, entries uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker converts values' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Nobody sees what is deleted.
  IF cardinality(entries) = 0 THEN
    PERFORM app.append_change(s.workspace_id, s.base_id, 'base_field', s.id, 'upsert', s.version, NULL)
       FROM app.base_field s JOIN app.base_table t ON t.id = s.table_id WHERE s.id = f;
  ELSE
    PERFORM app.append_changes(g.workspace_id, g.base_id, 'base_entry', 'upsert', g.ids, g.versions)
       FROM (SELECT e.workspace_id, e.base_id, array_agg(e.id ORDER BY e.id) AS ids,
                    array_agg(e.version ORDER BY e.id) AS versions
               FROM app.base_entry e JOIN app.base_table t ON t.id = e.table_id
              WHERE e.id = ANY (entries) GROUP BY e.workspace_id, e.base_id) g;
  END IF;
END;
$$;

-- For the worker: ends the conversion as soon as no entry has a value of the former type, and has the formulas
-- calculated that waited for it. Otherwise false, and with stuck it waits for somebody to write what is left.
CREATE FUNCTION app.end_base_conversion(f uuid, stuck boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  running app.base_conversion;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker converts values' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT c.* INTO running FROM app.base_conversion c WHERE c.field_id = f;
  IF NOT FOUND THEN
    RETURN true;
  END IF;
  -- Before the lock, because it takes its time: nobody writes the former type any more.
  IF EXISTS (SELECT 1 FROM app.base_entry_with_trash e
              WHERE e.table_id = running.table_id AND e.doc ? f::text AND (e.converted @> ARRAY[running.id]) IS NOT TRUE) THEN
    UPDATE app.base_conversion c SET blocked = true WHERE c.id = running.id AND stuck AND NOT c.blocked;
    IF FOUND THEN
      PERFORM app.record_base_conversion(f, '{}');
    END IF;
    RETURN false;
  END IF;
  PERFORM 1 FROM app.base b WHERE b.id = running.base_id FOR NO KEY UPDATE;
  UPDATE app.base_field_with_trash s SET conversion_id = NULL WHERE s.id = f AND s.conversion_id = running.id;
  DELETE FROM app.base_conversion c WHERE c.id = running.id;
  PERFORM app.queue_base_formulas(ARRAY(
    SELECT t.id FROM app.base_table t WHERE t.id = running.table_id AND t.formula_revision > 0));
  PERFORM app.record_base_conversion(f, '{}');
  RETURN true;
END;
$$;

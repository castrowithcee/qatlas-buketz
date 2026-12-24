-- Formulas: a field of type formula is calculated from other fields. Its text names them by their id.
-- One that depends on nothing but its entry is kept in there, which only the app can calculate, all
-- others are calculated while reading, with the rights of who reads.
--
-- Whoever does not see all that a formula depends on learns neither its text nor its type.

ALTER TABLE app.base_field
  DROP CONSTRAINT base_field_type_check,
  ADD CONSTRAINT base_field_type_check CHECK (type IN (
    'text', 'number', 'date', 'checkbox', 'single_select', 'multi_select', 'person',
    'long_text', 'url', 'email', 'created_at', 'updated_at', 'created_by', 'updated_by', 'link', 'lookup',
    'formula')),
  ADD CHECK (type <> 'formula' OR (NOT required AND default_value IS NULL)),
  -- That a number always has a format and no other type has one. A formula has one that takes the place
  -- of the one it is calculated with, which only fits numbers.
  DROP CONSTRAINT base_field_check,
  ADD CHECK (CASE type WHEN 'number' THEN number_format IS NOT NULL
                       WHEN 'formula' THEN true ELSE number_format IS NULL END);

-- What times in the formulas of the base read as, the same for everybody.
ALTER TABLE app.base ADD COLUMN time_zone text NOT NULL DEFAULT 'Europe/Berlin' CHECK (btrim(time_zone) <> '');

-- Counts what makes kept results outdated, from 1 on as soon as a table keeps any. The number of an entry
-- is the one that its results were calculated with, 0 when it changed since. One below that of its
-- table waits to be calculated again.
ALTER TABLE app.base_table ADD COLUMN formula_revision integer NOT NULL DEFAULT 0;
ALTER TABLE app.base_entry ADD COLUMN formula_revision integer NOT NULL DEFAULT 0;

-- As before, but the count is no change of the table that somebody made.
DROP TRIGGER base_table_touch ON app.base_table;
CREATE TRIGGER base_table_touch BEFORE UPDATE ON app.base_table
  FOR EACH ROW WHEN (OLD.formula_revision = NEW.formula_revision AND OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION app.touch_task();
DROP TRIGGER base_table_version ON app.base_table;
CREATE TRIGGER base_table_version BEFORE UPDATE ON app.base_table
  FOR EACH ROW WHEN (OLD.formula_revision = NEW.formula_revision AND OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION app.count_version();

-- Apart from app.base_field, whose rows everybody reads who sees its base.
CREATE TABLE app.base_formula (
  field_id     uuid    NOT NULL PRIMARY KEY,
  workspace_id uuid    NOT NULL,
  base_id      uuid    NOT NULL,
  table_id     uuid    NOT NULL,
  -- With {#id} for every field.
  source       text    NOT NULL CHECK (source <> ''),
  -- The type of its values with the rights to see everything, whoever wrote it.
  result       jsonb   CHECK (jsonb_typeof(result) = 'object'),
  -- Whether its values are kept in the entries.
  stored       boolean NOT NULL,
  -- The revision of the table since which kept values are of this type.
  since        integer NOT NULL DEFAULT 0,
  -- The bases of all that it depends on, also through other formulas and lookups.
  bases        uuid[]  NOT NULL,
  FOREIGN KEY (field_id, table_id, base_id, workspace_id)
    REFERENCES app.base_field (id, table_id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_formula_table_idx ON app.base_formula (table_id);

-- The fields that a formula names, the links on the way included.
CREATE TABLE app.base_formula_use (
  field_id      uuid NOT NULL REFERENCES app.base_formula (field_id) ON DELETE CASCADE,
  used_field_id uuid NOT NULL REFERENCES app.base_field (id) ON DELETE CASCADE,
  PRIMARY KEY (field_id, used_field_id)
);
CREATE INDEX base_formula_use_used_idx ON app.base_formula_use (used_field_id, field_id);

-- Only written by app.set_base_formulas.
REVOKE INSERT, UPDATE, DELETE ON app.base_formula, app.base_formula_use FROM buketz_app;

ALTER TABLE app.base_formula ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_formula_select ON app.base_formula FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view'))
     AND bases <@ ARRAY(SELECT app.places_with_permission('project.view')));
ALTER TABLE app.base_formula_use ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_formula_use_select ON app.base_formula_use FOR SELECT
  USING (field_id IN (SELECT m.field_id FROM app.base_formula m));

-- ------------------------------------------------------------------------------------- the fields

-- These tables and all that links to entries lead to from there, for the caller.
CREATE FUNCTION app.base_linked_tables(tables uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE reached (id) AS (
    SELECT unnest(tables)
    UNION
    SELECT n.id FROM reached r CROSS JOIN LATERAL (
      SELECT l.target_table_id AS id FROM app.base_link l WHERE l.table_id = r.id AND l.target_table_id IS NOT NULL
      UNION ALL
      SELECT l.table_id FROM app.base_link l WHERE l.target_table_id = r.id AND l.target_field_id IS NOT NULL) n)
  SELECT r.id FROM reached r
$$;

-- The fields of these tables as PlannedField in src/lib/bases/formula-plan.ts, for the caller: what the
-- account does not see is missing under the rights of the runtime role.
CREATE FUNCTION app.base_formula_fields(tables uuid[]) RETURNS SETOF jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
           'id', f.id, 'tableId', f.table_id, 'baseId', f.base_id, 'name', f.name, 'type', f.type,
           'version', f.version,
           'format', CASE WHEN f.number_format IS NOT NULL THEN
             jsonb_strip_nulls(jsonb_build_object('kind', f.number_format, 'currency', f.currency)) END,
           -- Only a link to a base can be hidden, so one that is missing leads to entries.
           'link', CASE WHEN f.type = 'link' THEN jsonb_build_object(
             'kind', COALESCE((SELECT l.target_kind FROM app.base_link l WHERE l.field_id = f.id), 'entry'),
             'multiple', f.multiple,
             'target', (
               SELECT CASE WHEN l.target_kind <> 'entry' THEN NULL
                           WHEN l.field_id = f.id
                             THEN jsonb_build_object('baseId', l.target_base_id, 'tableId', l.target_table_id,
                                                     'fieldId', l.target_field_id)
                           ELSE jsonb_build_object('baseId', l.base_id, 'tableId', l.table_id,
                                                   'fieldId', l.field_id) END
                 FROM app.base_link l WHERE f.id IN (l.field_id, l.target_field_id))) END,
           'lookup', CASE WHEN f.type = 'lookup' THEN jsonb_build_object(
             'linkFieldId', f.link_field_id,
             'aggregation', (SELECT k.aggregation FROM app.base_lookup k WHERE k.field_id = f.id),
             'target', (
               SELECT jsonb_build_object('baseId', t.base_id, 'tableId', t.table_id, 'fieldId', t.id, 'type', t.type)
                 FROM app.base_lookup k JOIN app.base_field t ON t.id = k.target_field_id
                WHERE k.field_id = f.id)) END,
           'formula', (
             SELECT jsonb_build_object(
                      'source', m.source, 'result', m.result, 'stored', m.stored, 'bases', to_jsonb(m.bases),
                      'uses', (SELECT COALESCE(jsonb_agg(u.used_field_id), '[]') FROM app.base_formula_use u
                                WHERE u.field_id = m.field_id))
               FROM app.base_formula m WHERE m.field_id = f.id))
    FROM app.base_field f WHERE f.table_id = ANY (tables)
   ORDER BY f.table_id, f.position, f.id
$$;

-- These fields and all formulas and lookups that depend on them.
CREATE FUNCTION app.base_formula_dependents(fields uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE dependent (id) AS (
    SELECT unnest(fields)
    UNION
    SELECT n.id FROM dependent d CROSS JOIN LATERAL (
      SELECT u.field_id AS id FROM app.base_formula_use u WHERE u.used_field_id = d.id
      UNION ALL
      SELECT k.field_id FROM app.base_lookup k WHERE k.target_field_id = d.id) n)
  SELECT d.id FROM dependent d
$$;
REVOKE EXECUTE ON FUNCTION app.base_formula_dependents(uuid[]) FROM PUBLIC;

-- Everything that the formulas of the table can reach, and with a changed field of it also what
-- everything reaches that depends on that, whether the account sees it or not. The type of a formula
-- does not depend on who writes it. Only for who manages the base, and the app passes on nothing that
-- app.base_formula_fields does not tell as well.
CREATE FUNCTION app.all_base_formula_fields(t uuid, changed uuid) RETURNS SETOF jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.field
    FROM app.base_formula_fields(ARRAY(SELECT r.id FROM app.base_linked_tables(ARRAY(
           SELECT t
           UNION
           SELECT f.table_id
             FROM app.base_formula_dependents(ARRAY(
                    SELECT c.id FROM app.base_field c WHERE c.id = changed AND c.table_id = t)) d (id)
             JOIN app.base_field f ON f.id = d.id)) r (id))) f (field)
   WHERE app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.manage')
$$;

-- ------------------------------------------------------------------------------------- writing

-- What a formula results in, without the format of numbers.
CREATE FUNCTION app.base_formula_kind(result jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT concat_ws(' ', result ->> 'kind', result ->> 'time', result #>> '{of,kind}', result #>> '{of,time}')
$$;

-- Writes formulas of the table, [{ id, version, source, result, stored, bases, uses }]. Of one of another
-- table, which has to depend on a field of this one, only the result follows. Returns all of them. Their
-- fields get a new version, because the formula is a part of them, but one of this table only if it still
-- has the version given.
CREATE FUNCTION app.set_base_formulas(t uuid, formulas jsonb)
  RETURNS TABLE (written_id uuid, place_id uuid, now_version integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(SELECT (x.d ->> 'id')::uuid FROM jsonb_array_elements(formulas) x (d));
  own uuid[] := ARRAY(SELECT f.id FROM app.base_field f WHERE f.id = ANY (ids) AND f.table_id = t AND f.type = 'formula');
  others uuid[] := ARRAY(SELECT i.id FROM unnest(ids) i (id) WHERE i.id <> ALL (own));
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t), 'project.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not manage the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF cardinality(others) > 0 AND EXISTS (
       SELECT 1 FROM unnest(others) o (id)
        WHERE NOT EXISTS (SELECT 1 FROM app.base_formula m WHERE m.field_id = o.id)
           OR o.id NOT IN (SELECT app.base_formula_dependents(ARRAY(SELECT f.id FROM app.base_field f WHERE f.table_id = t)))) THEN
    RAISE EXCEPTION 'not a formula that depends on the table' USING ERRCODE = 'check_violation';
  END IF;

  -- Values of another type count from the next revision on, which app.outdate_base_formulas begins.
  INSERT INTO app.base_formula AS m (field_id, workspace_id, base_id, table_id, source, result, stored, bases, since)
  SELECT f.id, f.workspace_id, f.base_id, f.table_id, x.d ->> 'source', NULLIF(x.d -> 'result', 'null'),
         (x.d ->> 'stored')::boolean, ARRAY(SELECT b.id::uuid FROM jsonb_array_elements_text(x.d -> 'bases') b (id)),
         bt.formula_revision + 1
    FROM jsonb_array_elements(formulas) x (d)
    JOIN app.base_field f ON f.id = (x.d ->> 'id')::uuid
    JOIN app.base_table bt ON bt.id = f.table_id
   WHERE f.id = ANY (own)
  ON CONFLICT (field_id) DO UPDATE
    SET source = excluded.source, result = excluded.result, stored = excluded.stored, bases = excluded.bases,
        since = CASE WHEN m.stored AND app.base_formula_kind(m.result) = app.base_formula_kind(excluded.result)
                     THEN m.since ELSE excluded.since END;
  DELETE FROM app.base_formula_use u WHERE u.field_id = ANY (own);
  INSERT INTO app.base_formula_use (field_id, used_field_id)
  SELECT DISTINCT f.id, n.id
    FROM jsonb_array_elements(formulas) x (d)
    JOIN app.base_field f ON f.id = (x.d ->> 'id')::uuid
   CROSS JOIN LATERAL jsonb_array_elements_text(x.d -> 'uses') u (id)
    JOIN app.base_field n ON n.id = u.id::uuid AND n.workspace_id = f.workspace_id
   WHERE f.id = ANY (own);

  UPDATE app.base_formula m SET result = NULLIF(x.d -> 'result', 'null')
    FROM jsonb_array_elements(formulas) x (d)
   WHERE m.field_id = (x.d ->> 'id')::uuid AND m.field_id = ANY (others);

  -- This only wakes the trigger, which sets the version.
  UPDATE app.base_field f SET version = f.version + 1
    FROM jsonb_array_elements(formulas) x (d)
   WHERE f.id = (x.d ->> 'id')::uuid AND (f.id = ANY (others) OR f.version = (x.d ->> 'version')::integer);
  RETURN QUERY SELECT f.id, f.base_id, f.version FROM app.base_field f WHERE f.id = ANY (ids);
END;
$$;

-- Has the worker calculate the entries of these tables that wait for it, see src/lib/bases/formula-job.ts.
-- One job waits per table. One that runs already may have missed the change, so then another waits.
CREATE FUNCTION app.queue_base_formulas(tables uuid[]) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.job AS j (type, key, payload, max_attempts)
  SELECT 'bases.calculate', t.id::text, jsonb_build_object('tableId', t.id), 2147483647
    FROM (SELECT DISTINCT unnest(tables)) t (id) ORDER BY t.id
  ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL
  DO UPDATE SET run_at = LEAST(j.run_at, now())
$$;
REVOKE EXECUTE ON FUNCTION app.queue_base_formulas(uuid[]) FROM PUBLIC;

-- The kept results of these tables no longer count, as far as they keep any or have some left.
CREATE FUNCTION app.outdate_base_tables(tables uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(
    SELECT bt.id FROM app.base_table bt
     WHERE bt.id = ANY (tables)
       AND (bt.formula_revision > 0 OR EXISTS (SELECT 1 FROM app.base_formula m WHERE m.table_id = bt.id AND m.stored))
     ORDER BY bt.id FOR NO KEY UPDATE);
BEGIN
  UPDATE app.base_table bt SET formula_revision = bt.formula_revision + 1 WHERE bt.id = ANY (ids);
  PERFORM app.queue_base_formulas(ids);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.outdate_base_tables(uuid[]) FROM PUBLIC;

-- The same for who manages their base.
CREATE FUNCTION app.outdate_base_formulas(tables uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.outdate_base_tables(ARRAY(
    SELECT bt.id FROM app.base_table bt
     WHERE bt.id = ANY (tables) AND app.has_place_permission(bt.base_id, 'project.manage')))
$$;

-- How many formulas name the field whose text the account does not see, asked by somebody who sees the
-- field. The same condition as in the policy base_formula_select.
CREATE FUNCTION app.count_hidden_base_formulas(field uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v (id))
  SELECT count(*)::integer
    FROM app.base_formula_use u JOIN app.base_formula m ON m.field_id = u.field_id
   WHERE u.used_field_id = field
     AND (SELECT f.base_id FROM app.base_field f WHERE f.id = field) IN (SELECT p.id FROM places p)
     AND NOT (m.base_id IN (SELECT p.id FROM places p) AND m.bases <@ ARRAY(SELECT p.id FROM places p))
$$;

-- As before. What a formula results in is never written by hand either.
CREATE OR REPLACE FUNCTION app.check_base_values(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id_form CONSTANT text := '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  accounts uuid[];
BEGIN
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field
     WHERE NOT CASE
       WHEN f.id IS NULL OR f.type IN ('created_at', 'updated_at', 'created_by', 'updated_by', 'link', 'lookup', 'formula')
         THEN false
       WHEN v.value = 'null'::jsonb THEN true
       WHEN f.type = 'number' THEN jsonb_typeof(v.value) = 'number'
       WHEN f.type = 'checkbox' THEN jsonb_typeof(v.value) = 'boolean'
       WHEN f.type = 'multi_select' THEN
         CASE WHEN jsonb_typeof(v.value) = 'array' THEN
           jsonb_array_length(v.value) > 0
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v.value) o(id)
                            WHERE jsonb_typeof(o.id) <> 'string' OR (o.id #>> '{}') !~ id_form)
         ELSE false END
       WHEN jsonb_typeof(v.value) <> 'string' THEN false
       WHEN f.type IN ('single_select', 'person') THEN (v.value #>> '{}') ~ id_form
       WHEN f.type = 'date' THEN (v.value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       ELSE (v.value #>> '{}') ~ '\S'
     END) THEN
    RAISE EXCEPTION 'a value does not fit the fields of the table' USING ERRCODE = 'check_violation';
  END IF;
  accounts := ARRAY(
    SELECT DISTINCT (v.value #>> '{}')::uuid
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field AND f.type = 'person'
     WHERE v.value <> 'null'::jsonb);
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (accounts) ORDER BY u.id FOR SHARE;
  IF EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = ANY (accounts) AND u.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the account is locked or deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_open';
  END IF;
END;
$$;

-- What happens to the entries of bases, told once in one form: app.follow_base_changes gets every change with
-- the values before and after it, whatever wrote them. Rules arise there. Whoever else wants to know of changes
-- adds to that function and to app.is_base_followed, which decides whether anybody does, so that writing costs next
-- to nothing in all other tables.

-- before and after hold the values that differ by the id of their field, an empty one is missing. Of links and
-- files they hold the ids that went and those that came, with what the acting account does not see.
CREATE TYPE app.base_change AS (
  -- Of this change of this entry.
  id            uuid,
  -- created, changed, deleted, restored, or withdrawn: created by the same transaction and taken back by it.
  kind          text,
  workspace_id  uuid,
  base_id       uuid,
  table_id      uuid,
  entry_id      uuid,
  before        jsonb,
  after         jsonb,
  -- It belongs to the creation of the entry, like its links and the first results of its formulas.
  is_new        boolean,
  -- NULL when somebody did it. import. automation: a rule did. calculated: a result of a formula that is not known
  -- to follow from what somebody changed in the entry.
  quiet         text,
  happened_at   timestamptz,
  -- NULL for results of formulas from the worker.
  account_id    uuid,
  token_id      uuid,
  automation_id uuid,
  -- The same for everything that belongs together.
  operation_id  uuid
);

-- What the acting transaction belongs to: one of its own, unless it names one before in buketz.operation.
CREATE FUNCTION app.current_operation() RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF COALESCE(current_setting('buketz.operation', true), '') = '' THEN
    PERFORM set_config('buketz.operation', gen_random_uuid()::text, true);
  END IF;
  RETURN current_setting('buketz.operation')::uuid;
END;
$$;

-- Why nothing arises from what the transaction does, NULL when it does. See app.base_change.
CREATE FUNCTION app.quiet_change() RETURNS text
  LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN current_setting('buketz.webhooks', true) = 'off' THEN 'import'
              WHEN current_setting('buketz.automation', true) <> '' THEN 'automation' END
$$;

-- Whether anybody follows the changes of entries of the table, or without one of any. What is quiet only
-- matters to rules that wait for a day.
CREATE FUNCTION app.is_base_followed(t uuid, quiet text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.automation r
                  WHERE r.table_id IS NOT NULL AND (t IS NULL OR r.table_id = t) AND r.paused_at IS NULL
                    AND (quiet IS NULL OR r.trigger_type = 'entry.date_reached'))
$$;

-- ------------------------------------------------------------------------------------- setting off rules

-- Whether a value is as the comparison wants it. Numbers and days alone, an empty one never is.
CREATE FUNCTION app.meets_base_condition(comparison text, wanted jsonb, value jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(CASE comparison WHEN 'lt' THEN d.sign < 0 WHEN 'lte' THEN d.sign <= 0
                                  WHEN 'gt' THEN d.sign > 0 WHEN 'gte' THEN d.sign >= 0 END, false)
    FROM (SELECT CASE
            WHEN jsonb_typeof(value) = 'number' AND jsonb_typeof(wanted) = 'number' THEN
              sign(value::numeric - wanted::numeric)
            WHEN jsonb_typeof(value) = 'string' AND jsonb_typeof(wanted) = 'string' THEN CASE
              WHEN (value #>> '{}') COLLATE "C" < (wanted #>> '{}') THEN -1
              WHEN (value #>> '{}') COLLATE "C" > (wanted #>> '{}') THEN 1 ELSE 0 END
          END AS sign) d
$$;

-- Whether a change is one the rule waits for: only one after which the value is as wanted and was not before.
CREATE FUNCTION app.is_base_automation_value(comparison text, wanted jsonb, before jsonb, after jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN comparison IS NULL THEN true
              WHEN comparison = 'eq' THEN app.is_automation_value(wanted, before, after)
              ELSE app.meets_base_condition(comparison, wanted, after)
                   AND NOT app.meets_base_condition(comparison, wanted, before) END
$$;

-- The one place that is told of what happens to entries. The worker finds out whether a rule may act.
CREATE FUNCTION app.follow_base_changes(changes app.base_change[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  WITH rule AS MATERIALIZED (
    SELECT r.* FROM app.automation r
     WHERE r.table_id IN (SELECT c.table_id FROM unnest(changes) c) AND r.paused_at IS NULL
       AND NOT app.is_automation_at_rest(r)
  )
  INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at)
  SELECT r.id, r.workspace_id, 'base_entry', c.entry_id, 'event:' || c.id, c.happened_at
    FROM unnest(changes) WITH ORDINALITY c JOIN rule r ON r.table_id = c.table_id
   WHERE c.quiet IS NULL
     AND CASE WHEN r.trigger_type = 'entry.created' THEN c.kind = 'created'
              WHEN r.trigger_type IN ('entry.field_changed', 'entry.choice_changed') THEN
                c.kind = 'changed' AND NOT c.is_new AND (c.before ? r.trigger_field OR c.after ? r.trigger_field)
                AND app.is_base_automation_value(r.trigger_comparison, r.trigger_value,
                                                 c.before -> r.trigger_field, c.after -> r.trigger_field)
              ELSE false END
   ORDER BY c.ordinality, r.id;

  -- Days that are over when an import brings them count as done, or they would be due with the next minute. One
  -- that a rule sets counts as done even before it comes: rules set off no rules.
  INSERT INTO app.automation_run
    (automation_id, workspace_id, object_type, object_id, occasion, happened_at, status, reason, finished_at)
  SELECT r.id, r.workspace_id, 'base_entry', c.entry_id, 'day:' || d.day, d.reached, 'canceled', c.quiet, now()
    FROM unnest(changes) c
    JOIN app.automation r ON r.table_id = c.table_id AND r.paused_at IS NULL AND r.trigger_type = 'entry.date_reached'
    JOIN app.base b ON b.id = r.place_id
   CROSS JOIN LATERAL (
     SELECT v.day, v.day::date::timestamp AT TIME ZONE app.zone_or_default(b.time_zone) AS reached
       FROM (SELECT c.after ->> r.trigger_field AS day) v WHERE v.day ~ '^\d{4}-\d{2}-\d{2}$') d
   WHERE c.quiet IS NOT NULL AND d.reached > now() - interval '3 days'
     AND (c.quiet = 'automation' OR d.reached > r.active_since AND d.reached <= now())
  ON CONFLICT (automation_id, object_id, occasion) DO NOTHING;

  DELETE FROM app.automation_run w
   USING unnest(changes) c JOIN app.automation r ON r.table_id = c.table_id
   WHERE c.kind = 'withdrawn' AND w.automation_id = r.id AND w.object_id = c.entry_id;
END;
$$;

-- The days that have come by the moment in the entries of tables with a rule for them, and that it has not run
-- for yet, in the time zone of the base. See app.due_automations. Asks for each day by itself, because only that
-- goes through the index on the documents.
CREATE FUNCTION app.due_base_automations(moment timestamptz)
  RETURNS TABLE (automation_id uuid, workspace_id uuid, entry_id uuid, occasion text, reached timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
  WITH rule AS MATERIALIZED (
    SELECT r.id, r.workspace_id, r.table_id, r.trigger_field AS field, z.zone,
           GREATEST(r.active_since, moment - interval '3 days') AS since,
           -- An entry whose results are outdated is asked again once the worker has calculated it.
           CASE WHEN f.type = 'formula' THEN t.formula_revision ELSE 0 END AS revision
      FROM app.automation r
      JOIN app.base b ON b.id = r.place_id
      JOIN app.base_table t ON t.id = r.table_id
      JOIN app.base_field f ON f.table_id = t.id AND f.id::text = r.trigger_field
     CROSS JOIN LATERAL (SELECT app.zone_or_default(b.time_zone) AS zone) z
     WHERE r.paused_at IS NULL AND r.trigger_type = 'entry.date_reached' AND NOT app.is_automation_at_rest(r)
       AND app.automation_field_type(t.id, f.id) IN ('date', 'formula date')
  ), wanted AS MATERIALIZED (
    SELECT r.*, to_char(d.day, 'YYYY-MM-DD') AS day, d.day AT TIME ZONE r.zone AS reached
      FROM rule r
     CROSS JOIN LATERAL generate_series(date_trunc('day', r.since AT TIME ZONE r.zone), moment AT TIME ZONE r.zone,
                                        interval '1 day') d (day)
     WHERE d.day AT TIME ZONE r.zone > r.since AND d.day AT TIME ZONE r.zone <= moment
  )
  SELECT w.id, w.workspace_id, e.id, 'day:' || w.day, w.reached
    FROM wanted w
   CROSS JOIN LATERAL (
     SELECT b.id, b.table_id, b.deleted_at, b.formula_revision FROM app.base_entry_with_trash b
      WHERE b.doc @> jsonb_build_object(w.field, w.day) OFFSET 0) e
   WHERE e.table_id = w.table_id AND e.deleted_at IS NULL AND e.formula_revision >= w.revision
     -- A day that is moved back is nothing new. One that a rule set and that is still to come tells nothing of others.
     AND NOT EXISTS (
       SELECT 1 FROM app.automation_run x
        WHERE x.automation_id = w.id AND x.object_id = e.id
          AND (x.occasion = 'day:' || w.day
            OR x.occasion LIKE 'day:%' AND x.occasion COLLATE "C" > 'day:' || w.day AND x.happened_at <= moment))
$$;

-- As before, and for the entries of bases.
CREATE OR REPLACE FUNCTION app.raise_due_automations(moment timestamptz) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker looks for dates' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at)
  SELECT d.automation_id, d.workspace_id, d.object_type, d.object_id, d.occasion, d.reached
    FROM (SELECT t.automation_id, t.workspace_id, 'task' AS object_type, t.task_id AS object_id, t.occasion, t.reached
            FROM app.due_automations(moment, NULL) t
          UNION ALL
          SELECT e.automation_id, e.workspace_id, 'base_entry', e.entry_id, e.occasion, e.reached
            FROM app.due_base_automations(moment) e) d
   -- The same order in every call, so that two of them cannot deadlock.
   ORDER BY d.automation_id, d.object_id, d.occasion
  ON CONFLICT (automation_id, object_id, occasion) DO NOTHING;
END;
$$;

-- ------------------------------------------------------------------------------------- the entries

-- What the next results of the entry are compared with: the revision of the kept ones when somebody changed the
-- entry last, 0 when somebody created it, and NULL after an import or a rule. Results with the same revision
-- differ only by what was changed in the entry. All others also by another formula, and nobody can tell apart then
-- what was the reason. Nobody but the triggers here reads it, so it is not in the view.
ALTER TABLE app.base_entry_with_trash ADD COLUMN results_before integer;
ALTER TABLE app.base_entry_with_trash ALTER COLUMN results_before SET DEFAULT
  CASE WHEN current_setting('buketz.webhooks', true) IS DISTINCT FROM 'off'
        AND COALESCE(current_setting('buketz.automation', true), '') = '' THEN 0 END;

CREATE FUNCTION app.remember_base_results() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.results_before := CASE WHEN app.quiet_change() IS NULL THEN OLD.formula_revision END;
  RETURN NEW;
END;
$$;
-- By its name after base_entry_outdated, which takes the revision away. While an entry waits for its results
-- already, only what is quiet changes anything.
CREATE TRIGGER base_entry_results_before BEFORE UPDATE ON app.base_entry_with_trash
  FOR EACH ROW WHEN (NEW.formula_revision = 0 AND (OLD.formula_revision > 0 OR OLD.results_before IS NOT NULL
                     AND (current_setting('buketz.webhooks', true) = 'off'
                       OR current_setting('buketz.automation', true) <> '')))
  EXECUTE FUNCTION app.remember_base_results();

-- What follows from another change, such as an end for good, and clearing out a field that is deleted for good are
-- no changes of entries.
CREATE FUNCTION app.is_base_change_told(quiet text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pg_trigger_depth() = 1 AND current_setting('buketz.base_purge', true) IS DISTINCT FROM 'on'
     AND app.is_base_followed(NULL, quiet)
$$;

-- Nobody follows most tables, and then this is over before it reads the rows. With the document of an entry as
-- it is, a change of its text or place tells nothing.
CREATE FUNCTION app.tell_base_entries() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  quiet    CONSTANT text := app.quiet_change();
  followed uuid[];
  changes  app.base_change[];
BEGIN
  IF NOT app.is_base_change_told(quiet) THEN
    RETURN NULL;
  END IF;
  followed := ARRAY(SELECT d.table_id FROM (SELECT DISTINCT c.table_id FROM changed c) d
                     WHERE app.is_base_followed(d.table_id, quiet));
  IF cardinality(followed) = 0 THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(ROW(gen_random_uuid(), 'created', c.workspace_id, c.base_id, c.table_id, c.id, '{}', c.doc, true, quiet,
                         clock_timestamp(), app.acting_account(), app.acting_token(),
                         NULLIF(current_setting('buketz.automation', true), '')::uuid, o.id)::app.base_change)
      INTO changes
      FROM changed c CROSS JOIN (SELECT app.current_operation() AS id) o
     WHERE c.table_id = ANY (followed) AND c.deleted_at IS NULL;
  ELSIF TG_OP = 'DELETE' THEN
    -- Creating an entry takes it back when one of its links is refused.
    SELECT array_agg(ROW(gen_random_uuid(), 'withdrawn', c.workspace_id, c.base_id, c.table_id, c.id, '{}', '{}', true, quiet,
                         clock_timestamp(), app.acting_account(), app.acting_token(),
                         NULLIF(current_setting('buketz.automation', true), '')::uuid, o.id)::app.base_change)
      INTO changes
      FROM changed c CROSS JOIN (SELECT app.current_operation() AS id) o
     WHERE c.table_id = ANY (followed) AND c.created_at = now() AND app.acting_account() IS NOT NULL;
  ELSE
    -- Planned anew each time, see app.search_base_entries_changed.
    EXECUTE $sql$
      WITH pair AS MATERIALIZED (
        SELECT n.workspace_id, n.base_id, n.table_id, n.id, o.doc AS old_doc, n.doc AS new_doc,
               CASE WHEN n.deleted_at IS NOT NULL THEN 'deleted' WHEN o.deleted_at IS NOT NULL THEN 'restored'
                    ELSE 'changed' END AS kind,
               -- Somebody created it, and these are its first results.
               n.formula_revision > 0 AND o.formula_revision = 0 AND o.results_before = 0 AS is_first,
               o.formula_revision < n.formula_revision
                 AND (o.formula_revision > 0 OR COALESCE(o.results_before NOT IN (0, n.formula_revision), true)) AS is_calculated
          FROM changed n JOIN before o ON o.id = n.id
         WHERE n.table_id = ANY ($1)
           AND CASE WHEN n.deleted_at IS NOT NULL THEN o.deleted_at IS NULL
                    ELSE o.deleted_at IS NOT NULL OR o.doc <> n.doc END
      )
      SELECT array_agg(ROW(gen_random_uuid(), p.kind, p.workspace_id, p.base_id, p.table_id, p.id,
                           COALESCE(d.before, '{}'), COALESCE(d.after, '{}'), COALESCE(p.is_first, false),
                           COALESCE($2, CASE WHEN p.is_calculated THEN 'calculated' END),
                           clock_timestamp(), app.acting_account(), app.acting_token(),
                           NULLIF(current_setting('buketz.automation', true), '')::uuid, o.id)::app.base_change)
        FROM pair p CROSS JOIN (SELECT app.current_operation() AS id) o
       CROSS JOIN LATERAL (
         SELECT jsonb_object_agg(k.key, p.old_doc -> k.key) FILTER (WHERE p.old_doc ? k.key) AS before,
                jsonb_object_agg(k.key, p.new_doc -> k.key) FILTER (WHERE p.new_doc ? k.key) AS after
           FROM jsonb_object_keys(p.old_doc || p.new_doc) k (key)
          WHERE p.kind = 'changed' AND p.old_doc -> k.key IS DISTINCT FROM p.new_doc -> k.key) d
    $sql$ INTO changes USING followed, quiet;
  END IF;
  IF changes IS NOT NULL THEN
    PERFORM app.follow_base_changes(changes);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_entry_told_added AFTER INSERT ON app.base_entry_with_trash REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tell_base_entries();
CREATE TRIGGER base_entry_told_changed AFTER UPDATE ON app.base_entry_with_trash
  REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tell_base_entries();
CREATE TRIGGER base_entry_told_removed AFTER DELETE ON app.base_entry_with_trash REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tell_base_entries();

-- Links, from both ends, and files. What only goes into the trash or comes back with another object changes
-- nothing here. The order in a list is not told, nor a file attached to the entry itself.
CREATE FUNCTION app.tell_base_entry_lists() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  quiet    CONSTANT text := app.quiet_change();
  -- By table, entry and field what came or went there.
  listed   jsonb;
  followed uuid[];
  changes  app.base_change[];
BEGIN
  IF NOT app.is_base_change_told(quiet) THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'base_entry_file' THEN
    listed := (SELECT jsonb_agg(jsonb_build_array(e.table_id, c.entry_id, c.field_id, c.file_id))
                 FROM changed c JOIN app.base_entry e ON e.id = c.entry_id WHERE c.field_id IS NOT NULL);
  ELSE
    listed := (
      SELECT jsonb_agg(jsonb_build_array(e.table_id, e.entry_id, e.field_id, e.target_id))
        FROM changed c
        JOIN app.base_link_with_trash k ON k.field_id = c.field_id
       CROSS JOIN LATERAL (VALUES (k.table_id, c.entry_id, c.field_id, c.target_id),
                                  (k.target_table_id, c.target_entry_id, k.target_field_id, c.entry_id))
             e (table_id, entry_id, field_id, target_id)
       WHERE NOT c.entry_gone AND NOT c.target_gone AND e.field_id IS NOT NULL);
  END IF;
  followed := ARRAY(SELECT d.table_id FROM (SELECT DISTINCT (x.one ->> 0)::uuid AS table_id
                                              FROM jsonb_array_elements(listed) x (one)) d
                     WHERE app.is_base_followed(d.table_id, quiet));
  IF cardinality(followed) = 0 THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(ROW(gen_random_uuid(), 'changed', e.workspace_id, e.base_id, e.table_id, e.id,
                       CASE TG_OP WHEN 'DELETE' THEN l.ids ELSE '{}' END, CASE TG_OP WHEN 'DELETE' THEN '{}' ELSE l.ids END,
                       e.created_at = now(), quiet, clock_timestamp(), app.acting_account(), app.acting_token(),
                       NULLIF(current_setting('buketz.automation', true), '')::uuid, o.id)::app.base_change)
    INTO changes
    FROM (SELECT f.entry_id, jsonb_object_agg(f.field_id, f.ids) AS ids
            FROM (SELECT (x.one ->> 1)::uuid AS entry_id, x.one ->> 2 AS field_id, jsonb_agg(x.one -> 3) AS ids
                    FROM jsonb_array_elements(listed) x (one)
                   WHERE (x.one ->> 0)::uuid = ANY (followed) GROUP BY 1, 2) f
           GROUP BY f.entry_id) l
    JOIN app.base_entry e ON e.id = l.entry_id
   CROSS JOIN (SELECT app.current_operation() AS id) o;
  IF changes IS NOT NULL THEN
    PERFORM app.follow_base_changes(changes);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_entry_link_told_added AFTER INSERT ON app.base_entry_link_with_trash REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tell_base_entry_lists();
CREATE TRIGGER base_entry_link_told_removed AFTER DELETE ON app.base_entry_link_with_trash REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tell_base_entry_lists();
CREATE TRIGGER base_entry_file_told_added AFTER INSERT ON app.base_entry_file REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tell_base_entry_lists();
CREATE TRIGGER base_entry_file_told_removed AFTER DELETE ON app.base_entry_file REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tell_base_entry_lists();

REVOKE EXECUTE ON FUNCTION
  app.is_base_followed(uuid, text), app.follow_base_changes(app.base_change[]), app.due_base_automations(timestamptz),
  app.is_base_change_told(text)
  FROM PUBLIC;

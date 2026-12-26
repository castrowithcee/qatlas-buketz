-- What somebody without an account adds to a table through a public app stays marked as that. The mark is a row beside the
-- entry: it goes into the trash and comes back with it, and a copy of the entry has none.

CREATE TABLE app.base_entry_without_account (
  entry_id     uuid        NOT NULL PRIMARY KEY REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  table_id     uuid        NOT NULL,
  -- Where it was filled in, null once that app is gone for good.
  app_id       uuid        REFERENCES app.base_app (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (table_id, base_id, workspace_id)
    REFERENCES app.base_table_with_trash (id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_entry_without_account_table_idx
  ON app.base_entry_without_account (table_id, base_id, workspace_id, created_at, entry_id);
CREATE INDEX base_entry_without_account_app_idx ON app.base_entry_without_account (app_id);
REVOKE INSERT, UPDATE, DELETE ON app.base_entry_without_account FROM buketz_app;
ALTER TABLE app.base_entry_without_account ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_entry_without_account_select ON app.base_entry_without_account FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.view')));

-- As before, and with withoutAccount in the request only such entries.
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
  conditions := CASE WHEN request -> 'withoutAccount' = 'true' THEN format(
    ' AND EXISTS (SELECT 1 FROM app.base_entry_without_account u WHERE u.table_id = %L AND u.entry_id = e.id)', t) ELSE '' END;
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

-- ------------------------------------------------------------------------------------- history, rules and webhooks

-- Set by the functions that write for somebody without an account. For every other change without one it is the worker
-- that acts, which nothing here follows.
CREATE FUNCTION app.acts_without_account() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_account() IS NULL AND COALESCE(current_setting('buketz.without_account', true) = 'on', false)
$$;
CREATE FUNCTION app.somebody_acts() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT app.acting_account() IS NOT NULL OR app.acts_without_account() $$;
REVOKE EXECUTE ON FUNCTION app.acts_without_account(), app.somebody_acts() FROM PUBLIC;

-- The next four as before, but also for whoever has no account.
CREATE OR REPLACE FUNCTION app.is_base_history_kept() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (app.somebody_acts() OR COALESCE(current_setting('buketz.operation_kind', true) = 'conversion', false))
     AND current_setting('buketz.entry_history', true) IS DISTINCT FROM 'off'
$$;

-- All of those without an account are one actor.
CREATE OR REPLACE FUNCTION app.base_history_actor() RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.acts_without_account() THEN 'without account' ELSE
    concat_ws(' ', COALESCE(app.acting_account()::text, '-'), COALESCE(app.acting_token()::text, '-'),
              COALESCE(NULLIF(current_setting('buketz.automation', true), ''), '-')) END
$$;

CREATE OR REPLACE FUNCTION app.is_base_watched(t uuid, quiet text) RETURNS boolean
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.automation r
                  WHERE r.table_id IS NOT NULL AND (t IS NULL OR r.table_id = t) AND r.paused_at IS NULL
                    AND (r.trigger_type = 'entry.date_reached'
                      OR quiet IS NULL AND r.trigger_type <> 'entry.button_pressed'))
      OR quiet IS DISTINCT FROM 'import' AND app.somebody_acts() AND app.has_entry_webhook(t)
$$;

CREATE OR REPLACE FUNCTION app.follow_base_changes(changes app.base_change[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  told uuid[];
BEGIN
  IF app.is_base_history_kept() THEN
    PERFORM app.keep_base_history(changes);
  END IF;
  changes := ARRAY(SELECT c::app.base_change FROM unnest(changes) c WHERE c.quiet IS DISTINCT FROM 'history');
  IF NOT EXISTS (SELECT 1 FROM (SELECT DISTINCT c.table_id FROM unnest(changes) c OFFSET 0) d
                  WHERE app.is_base_watched(d.table_id, app.quiet_change())) THEN
    RETURN;
  END IF;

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

  IF NOT app.somebody_acts() OR current_setting('buketz.webhooks', true) = 'off' THEN
    RETURN;
  END IF;
  told := ARRAY(SELECT d.table_id FROM (SELECT DISTINCT c.table_id FROM unnest(changes) c OFFSET 0) d
                 WHERE app.has_entry_webhook(d.table_id));
  IF cardinality(told) > 0 THEN
    INSERT INTO app.base_webhook_change (change, is_first)
    SELECT c.one, c.n = 1 AND COALESCE(current_setting('buketz.entry_events', true), '') = ''
      FROM (SELECT x::app.base_change AS one, row_number() OVER () AS n
              FROM unnest(changes) x WHERE x.table_id = ANY (told)) c
     ORDER BY c.n;
    PERFORM set_config('buketz.entry_events', 'collected', true);
  END IF;
END;
$$;

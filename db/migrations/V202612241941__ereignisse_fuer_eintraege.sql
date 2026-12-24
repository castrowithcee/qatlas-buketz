-- What webhooks tell of the entries of a base. The changes come from app.follow_base_changes. One change of
-- somebody arrives there in several parts: the document, links that went and that came, files, results of formulas.
-- They are collected and become messages when the transaction commits, one for each webhook and entry.

-- Never holds a row that is committed. Without a log: a crash loses nothing but what was not committed.
CREATE UNLOGGED TABLE app.base_webhook_change (
  transaction xid8           NOT NULL DEFAULT pg_current_xact_id(),
  seq         bigint         NOT NULL GENERATED ALWAYS AS IDENTITY,
  change      app.base_change NOT NULL,
  -- The first one of the transaction, which has all of them told at its end.
  is_first    boolean        NOT NULL
);
CREATE INDEX base_webhook_change_transaction_idx ON app.base_webhook_change (transaction);
REVOKE ALL ON app.base_webhook_change FROM buketz_app;
ALTER TABLE app.base_webhook_change ENABLE ROW LEVEL SECURITY;

-- Whether a webhook wants to know of changes of the entries of the table, or without one of any.
CREATE FUNCTION app.has_entry_webhook(t uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.webhook w
     WHERE w.base_id IS NOT NULL AND w.paused_at IS NULL
       AND w.events && ARRAY['entry.created', 'entry.changed', 'entry.deleted', 'entry.restored']
       AND (t IS NULL OR (w.table_ids IS NULL OR t = ANY (w.table_ids))
                     AND w.base_id = (SELECT x.base_id FROM app.base_table_with_trash x WHERE x.id = t)))
$$;

-- As before (V202612241931), without the rules of buttons, which wait for no change, and with webhooks. These
-- also hear what a rule does, but nothing of an import or of what the worker calculates. VOLATILE only so that a
-- query asks after its DISTINCT, once for each table instead of once for each row.
CREATE OR REPLACE FUNCTION app.is_base_followed(t uuid, quiet text) RETURNS boolean
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.automation r
                  WHERE r.table_id IS NOT NULL AND (t IS NULL OR r.table_id = t) AND r.paused_at IS NULL
                    AND (r.trigger_type = 'entry.date_reached'
                      OR quiet IS NULL AND r.trigger_type <> 'entry.button_pressed'))
      OR quiet IS DISTINCT FROM 'import' AND app.acting_account() IS NOT NULL AND app.has_entry_webhook(t)
$$;

-- As before (V202612241931), and collects what webhooks tell.
CREATE OR REPLACE FUNCTION app.follow_base_changes(changes app.base_change[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  told uuid[];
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

  IF app.acting_account() IS NULL OR current_setting('buketz.webhooks', true) = 'off' THEN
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

-- What the transaction did to one entry, all in all. changes has for each field { field, oldValue, newValue },
-- and for links and files { field, kind, added, removed } with ids, before anybody's rights are looked at.
CREATE TYPE app.entry_event AS (
  type          text,
  base_id       uuid,
  table_id      uuid,
  entry_id      uuid,
  happened_at   timestamptz,
  account_id    uuid,
  token_name    text,
  automation_id uuid,
  changes       jsonb
);

-- Takes what was collected. What an entry is afterwards decides: created and changed is created, created and
-- deleted is nothing, and so is a value that is the same again.
CREATE FUNCTION app.take_entry_events() RETURNS app.entry_event[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- The sizes of the parts below are not known, and they would be gone through for every entry.
  SET enable_nestloop = off
AS $$
DECLARE
  parts app.base_change[];
BEGIN
  WITH taken AS (
    DELETE FROM app.base_webhook_change x WHERE x.transaction = pg_current_xact_id() RETURNING x.seq, x.change
  )
  SELECT array_agg(t.change ORDER BY t.seq) INTO parts FROM taken t;
  RETURN (
    WITH part AS MATERIALIZED (
      SELECT p.* FROM unnest(parts) WITH ORDINALITY p
    ), entry AS MATERIALIZED (
      SELECT p.entry_id, (array_agg(p.base_id))[1] AS base_id, (array_agg(p.table_id))[1] AS table_id,
             min(p.ordinality) AS place, max(p.happened_at) AS happened_at, (array_agg(p.account_id))[1] AS account_id,
             (array_agg(p.token_id))[1] AS token_id, (array_agg(p.automation_id))[1] AS automation_id,
             (array_agg(p.kind ORDER BY p.ordinality) FILTER (WHERE p.kind <> 'changed'))[1] AS began,
             (array_agg(p.kind ORDER BY p.ordinality DESC) FILTER (WHERE p.kind <> 'changed'))[1] AS ended,
             -- Results that nobody caused, or the first ones of an entry from before, are no change of it.
             bool_or(p.kind <> 'changed' OR NOT p.is_new AND p.quiet IS DISTINCT FROM 'calculated') AS is_told
        FROM part p GROUP BY p.entry_id
    ), event AS MATERIALIZED (
      SELECT e.*, CASE WHEN e.ended = 'withdrawn' OR (e.began, e.ended) IN (('created', 'deleted'), ('restored', 'deleted'))
                         THEN NULL
                       WHEN e.ended = 'deleted' OR e.began IN ('created', 'restored') THEN 'entry.' || e.began
                       ELSE 'entry.changed' END AS type
        FROM entry e WHERE e.is_told
    ), named AS (
      SELECT p.entry_id, k.key, p.ordinality, p.before -> k.key AS before, p.after -> k.key AS after
        FROM event e JOIN part p ON p.entry_id = e.entry_id
       CROSS JOIN LATERAL jsonb_object_keys(p.before || p.after) k (key)
       WHERE e.type = 'entry.changed' AND p.kind = 'changed'
    ), field AS MATERIALIZED (
      SELECT f.id::text AS key, f.name, f.position,
             CASE f.type WHEN 'file' THEN 'file' WHEN 'link' THEN COALESCE(l.target_kind, 'entry') END AS kind
        FROM app.base_field f LEFT JOIN app.base_link_with_trash l ON l.field_id = f.id
       WHERE f.table_id IN (SELECT e.table_id FROM event e)
    ), single AS (
      SELECT n.entry_id, f.key, f.position, jsonb_build_object(
               'oldValue', COALESCE((array_agg(n.before ORDER BY n.ordinality))[1], 'null'),
               'newValue', COALESCE((array_agg(n.after ORDER BY n.ordinality DESC))[1], 'null')) AS change
        FROM named n JOIN field f ON f.key = n.key WHERE f.kind IS NULL GROUP BY n.entry_id, f.key, f.position
    ), listed AS (
      SELECT i.entry_id, i.key, i.position, jsonb_build_object(
               'kind', i.kind, 'added', COALESCE(jsonb_agg(i.id) FILTER (WHERE i.came > 0), '[]'),
               'removed', COALESCE(jsonb_agg(i.id) FILTER (WHERE i.came < 0), '[]')) AS change
        FROM (SELECT n.entry_id, f.key, f.position, f.kind, v.id, sum(v.step) AS came
                FROM named n JOIN field f ON f.key = n.key
               CROSS JOIN LATERAL (
                 SELECT x.id, 1 AS step FROM jsonb_array_elements(COALESCE(n.after, '[]')) x (id)
                 UNION ALL
                 SELECT x.id, -1 FROM jsonb_array_elements(COALESCE(n.before, '[]')) x (id)) v
               WHERE f.kind IS NOT NULL
               GROUP BY n.entry_id, f.key, f.position, f.kind, v.id) i
       WHERE i.came <> 0 GROUP BY i.entry_id, i.key, i.position, i.kind
    ), changes AS (
      SELECT c.entry_id, jsonb_agg(jsonb_build_object('field', jsonb_build_object('id', c.key, 'name', f.name)) || c.change
                                   ORDER BY c.position, c.key) AS changes
        FROM (SELECT * FROM single s WHERE s.change -> 'oldValue' <> s.change -> 'newValue'
              UNION ALL SELECT * FROM listed) c
        JOIN field f ON f.key = c.key
       GROUP BY c.entry_id
    )
    SELECT array_agg(ROW(e.type, e.base_id, e.table_id, e.entry_id, e.happened_at, e.account_id,
                         (SELECT a.name FROM app.api_token a WHERE a.id = e.token_id), e.automation_id,
                         COALESCE(c.changes, '[]'))::app.entry_event ORDER BY e.place)
      FROM event e LEFT JOIN changes c ON c.entry_id = e.entry_id
     WHERE e.type <> 'entry.changed' OR c.entry_id IS NOT NULL);
END;
$$;

-- Which of the links and files that the changes name the account sees now.
CREATE FUNCTION app.seen_in_entry_events(account uuid, ws uuid, changes jsonb) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor CONSTANT text := COALESCE(current_setting('buketz.acting_account', true), '');
  token CONSTANT text := COALESCE(current_setting('buketz.acting_token', true), '');
  named jsonb;
  seen  uuid[];
BEGIN
  named := (
    SELECT jsonb_object_agg(k.kind, k.ids)
      FROM (SELECT c.one ->> 'kind' AS kind, jsonb_agg(DISTINCT i.id) AS ids
              FROM jsonb_array_elements(changes) c (one)
             CROSS JOIN LATERAL jsonb_array_elements((c.one -> 'added') || (c.one -> 'removed')) i (id)
             WHERE c.one ? 'kind' GROUP BY 1) k);
  IF named IS NULL THEN
    RETURN '{}';
  END IF;
  PERFORM set_config('buketz.acting_account', account::text, true), set_config('buketz.acting_token', '', true);
  seen := ARRAY(
    SELECT e.id FROM app.base_entry e
     WHERE e.id IN (SELECT i::uuid FROM jsonb_array_elements_text(named -> 'entry') i)
       AND e.base_id IN (SELECT app.places_with_permission('project.view'))
    UNION ALL
    SELECT t.id FROM (VALUES ('task'), ('project'), ('page')) k (kind)
     CROSS JOIN LATERAL app.base_link_targets(ws, k.kind, ARRAY(
       SELECT i::uuid FROM jsonb_array_elements_text(named -> k.kind) i)) t
     WHERE named ? k.kind AND t.visible
    UNION ALL
    SELECT f.id FROM app.entry_file_states(ARRAY(
      SELECT i::uuid FROM jsonb_array_elements_text(named -> 'file') i)) f WHERE f.state = 'shown');
  PERFORM set_config('buketz.acting_account', actor, true), set_config('buketz.acting_token', token, true);
  RETURN seen;
END;
$$;

-- The changes as somebody who sees only these links and files may know them.
CREATE FUNCTION app.shown_entry_changes(changes jsonb, seen uuid[]) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(CASE WHEN c.one ? 'kind' THEN jsonb_build_object(
           'field', c.one -> 'field', 'added', a.ids, 'removed', r.ids,
           'hidden', jsonb_build_object('added', jsonb_array_length(c.one -> 'added') - jsonb_array_length(a.ids),
                                        'removed', jsonb_array_length(c.one -> 'removed') - jsonb_array_length(r.ids)))
           ELSE c.one END ORDER BY c.n), '[]')
    FROM jsonb_array_elements(changes) WITH ORDINALITY c (one, n)
   CROSS JOIN LATERAL (SELECT COALESCE(jsonb_agg(i.id), '[]') AS ids
                         FROM jsonb_array_elements_text(c.one -> 'added') i (id) WHERE i.id::uuid = ANY (seen)) a
   CROSS JOIN LATERAL (SELECT COALESCE(jsonb_agg(i.id), '[]') AS ids
                         FROM jsonb_array_elements_text(c.one -> 'removed') i (id) WHERE i.id::uuid = ANY (seen)) r
$$;

-- Once per transaction, at its end. As app.raise_task_events.
CREATE FUNCTION app.raise_entry_events() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  happened CONSTANT app.entry_event[] := app.take_entry_events();
  hook     record;
  seen     uuid[];
BEGIN
  PERFORM set_config('buketz.entry_events', '', true);
  FOR hook IN
    SELECT w.id, w.workspace_id, w.base_id, w.account_id, w.events, w.table_ids FROM app.webhook w
     WHERE w.paused_at IS NULL AND EXISTS (
       SELECT 1 FROM unnest(happened) e WHERE e.base_id = w.base_id AND e.type = ANY (w.events)
                                        AND (w.table_ids IS NULL OR e.table_id = ANY (w.table_ids)))
     ORDER BY w.id FOR KEY SHARE OF w
  LOOP
    IF app.may_run_webhook(hook.account_id, hook.base_id) THEN
      seen := app.seen_in_entry_events(hook.account_id, hook.workspace_id, (
        SELECT jsonb_agg(c.one) FROM unnest(happened) e CROSS JOIN LATERAL jsonb_array_elements(e.changes) c (one)
         WHERE e.base_id = hook.base_id AND c.one ? 'kind'));
      INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
      SELECT e.id, hook.id, hook.workspace_id, e.type,
             app.base_webhook_payload(e.id, e.type, e.happened_at, hook.base_id, e.table_id, e.entry_id, e.account_id,
                                      e.token_name, jsonb_build_object(
               'automation', CASE WHEN e.automation_id IS NOT NULL THEN jsonb_build_object('id', e.automation_id) END,
               'changes', CASE WHEN e.changes @? '$[*].kind' THEN app.shown_entry_changes(e.changes, seen)
                               ELSE e.changes END))
        FROM (SELECT gen_random_uuid() AS id, x.* FROM unnest(happened) x OFFSET 0) e
       WHERE e.base_id = hook.base_id AND e.type = ANY (hook.events)
         AND (hook.table_ids IS NULL OR e.table_id = ANY (hook.table_ids));
    END IF;
    PERFORM app.call_webhook(hook.id, now());
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER base_webhook_change_told AFTER INSERT ON app.base_webhook_change
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.is_first) EXECUTE FUNCTION app.raise_entry_events();

-- As before (V202612231658), but the messages are made before the sequence of the workspace is locked, or everybody
-- else who writes there would wait for them. All that writes entries records its changes last.
CREATE OR REPLACE FUNCTION app.record_changes(
  ws uuid, project uuid, type text, change_kind text, objects uuid[], versions integer[]
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_workspace_member(ws) THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM app.place p WHERE p.id = record_changes.project AND p.workspace_id <> ws) THEN
    RAISE EXCEPTION 'the place belongs to another workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF current_setting('buketz.entry_events', true) <> '' THEN
    SET CONSTRAINTS app.base_webhook_change_told IMMEDIATE;
    SET CONSTRAINTS app.base_webhook_change_told DEFERRED;
  END IF;
  PERFORM app.append_changes(ws, project, type, change_kind, objects, versions);
END;
$$;

REVOKE EXECUTE ON FUNCTION
  app.has_entry_webhook(uuid), app.take_entry_events(), app.seen_in_entry_events(uuid, uuid, jsonb),
  app.shown_entry_changes(jsonb, uuid[]), app.raise_entry_events()
  FROM PUBLIC;

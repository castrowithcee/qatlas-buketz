-- Rules of a project: when something happens to a task, or its date comes, do one thing.
--
-- What sets a rule off leaves a row in app.automation_run, in the transaction of the change or, for dates,
-- once a minute from the worker. These rows are the queue as well as the log: the worker takes the waiting
-- ones and acts for the account of the rule, never with more rights than that one has at that moment.
--
-- Whoever locks both takes the rule first and then its runs.

CREATE TABLE app.automation (
  id            uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id  uuid        NOT NULL,
  -- A place and not a project: a base can carry rules as well.
  place_id      uuid        NOT NULL,
  -- Whoever created the rule or changed it last. It acts with the rights of this account.
  account_id    uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  trigger_type  text        NOT NULL CHECK (trigger_type IN (
    'task.created', 'task.status_changed', 'task.field_changed', 'task.planned_reached', 'task.deadline_reached')),
  -- As in the history of a task.
  trigger_field text        CHECK (trigger_field ~ '^([a-z]+|customFields\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$'),
  -- Only a change to this value counts, for several values to one that has it. The JSON null is no value
  -- at all, NULL is any change.
  trigger_value jsonb,
  -- The entry in the history of a task that sets the rule off, NULL for dates.
  watches       text        GENERATED ALWAYS AS (CASE trigger_type
    WHEN 'task.created' THEN 'created'
    WHEN 'task.status_changed' THEN 'status'
    WHEN 'task.field_changed' THEN trigger_field END) STORED,
  -- See src/lib/automations/rules.ts.
  action        jsonb       NOT NULL CHECK (
    action ->> 'type' IS NOT NULL AND action ->> 'type' IN ('set_field', 'create_task', 'notify', 'call_webhook')),
  paused_at     timestamptz,
  pause_reason  text        CHECK (pause_reason IN (
    'manual', 'access_lost', 'field_unavailable', 'project_unavailable', 'webhook_unavailable')),
  -- Dates that came before are over for the rule.
  active_since  timestamptz NOT NULL DEFAULT now(),
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (place_id, workspace_id) REFERENCES app.place (id, workspace_id) ON DELETE CASCADE,
  CHECK ((paused_at IS NULL) = (pause_reason IS NULL)),
  CHECK ((trigger_field IS NOT NULL) = (trigger_type = 'task.field_changed')),
  CHECK (trigger_value IS NULL OR trigger_type IN ('task.status_changed', 'task.field_changed'))
);
CREATE INDEX automation_place_id_idx ON app.automation (place_id, created_at, id);
CREATE INDEX automation_watches_idx ON app.automation (place_id, watches) WHERE paused_at IS NULL;
CREATE INDEX automation_account_id_idx ON app.automation (account_id);
CREATE TRIGGER automation_version BEFORE UPDATE ON app.automation
  FOR EACH ROW WHEN ((OLD.account_id, OLD.trigger_type, OLD.trigger_field, OLD.trigger_value, OLD.action,
                      OLD.paused_at, OLD.pause_reason)
    IS DISTINCT FROM (NEW.account_id, NEW.trigger_type, NEW.trigger_field, NEW.trigger_value, NEW.action,
                      NEW.paused_at, NEW.pause_reason))
  EXECUTE FUNCTION app.count_version();

-- One occasion for one rule: waiting for the worker, and afterwards the entry in the log.
CREATE TABLE app.automation_run (
  id              uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  seq             bigint      NOT NULL GENERATED ALWAYS AS IDENTITY,
  automation_id   uuid        NOT NULL,
  workspace_id    uuid        NOT NULL,
  -- What set the rule off. Without a foreign key: the log outlives a task.
  object_type     text        NOT NULL CHECK (object_type IN ('task')),
  object_id       uuid        NOT NULL,
  -- 'event:' and the entry in the history, or 'day:' and the date that came.
  occasion        text        NOT NULL CHECK (occasion ~ '^(event:[0-9a-f-]{36}|day:\d{4,}-\d{2}-\d{2})$'),
  -- When the change was, or from when on the date counts as reached.
  happened_at     timestamptz NOT NULL,
  -- canceled: not carried out, because the rule was paused, changed or at rest in the meantime.
  status          text        NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'done', 'failed', 'canceled')),
  -- Why it failed or was canceled, or why nothing was to do.
  reason          text,
  attempts        integer     NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  FOREIGN KEY (automation_id, workspace_id) REFERENCES app.automation (id, workspace_id) ON DELETE CASCADE,
  CHECK ((status = 'waiting') = (finished_at IS NULL)),
  UNIQUE (automation_id, object_id, occasion)
);
CREATE INDEX automation_run_list_idx ON app.automation_run (automation_id, seq);
CREATE INDEX automation_run_waiting_idx ON app.automation_run (automation_id, next_attempt_at, seq) WHERE status = 'waiting';
CREATE INDEX automation_run_created_at_idx ON app.automation_run (created_at);

-- As those of the deadline, for app.due_automations.
CREATE INDEX task_planned_date_idx ON app.task (planned_date) WHERE planned_date IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX task_planned_at_idx ON app.task (planned_at) WHERE planned_at IS NOT NULL AND deleted_at IS NULL;

-- Runs arise from what happened alone, and the rest is up to the functions for the worker.
REVOKE UPDATE ON app.automation FROM buketz_app;
REVOKE INSERT, UPDATE ON app.automation_run FROM buketz_app;
GRANT UPDATE (account_id, trigger_type, trigger_field, trigger_value, action, paused_at, pause_reason, active_since)
  ON app.automation TO buketz_app;
GRANT UPDATE (status, reason, finished_at) ON app.automation_run TO buketz_app;

ALTER TABLE app.automation ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.automation_run ENABLE ROW LEVEL SECURITY;

-- For managers. A token only reads: a rule goes on without the agent that made it.
CREATE POLICY automation_select ON app.automation FOR SELECT
  USING (place_id IN (SELECT app.places_with_permission('project.manage')));
CREATE POLICY automation_insert ON app.automation FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND account_id = app.acting_account()
              AND app.has_place_permission(place_id, 'project.manage'));
CREATE POLICY automation_update ON app.automation FOR UPDATE
  USING (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'))
  WITH CHECK (app.acting_token() IS NULL AND account_id = app.acting_account()
              AND app.has_place_permission(place_id, 'project.manage'));
CREATE POLICY automation_delete ON app.automation FOR DELETE
  USING (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'));

-- The subselects are subject to the policies of app.automation.
CREATE POLICY automation_run_select ON app.automation_run FOR SELECT
  USING (automation_id IN (SELECT r.id FROM app.automation r));
CREATE POLICY automation_run_cancel ON app.automation_run FOR UPDATE
  USING (app.acting_token() IS NULL AND status = 'waiting' AND automation_id IN (SELECT r.id FROM app.automation r))
  WITH CHECK (status = 'canceled');
-- The worker acts for no account when it cleans up. All it reaches are entries past their time.
CREATE POLICY automation_run_expired_select ON app.automation_run FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL AND created_at <= now() - interval '30 days');
CREATE POLICY automation_run_expired_delete ON app.automation_run FOR DELETE
  USING (app.acting_account() IS NULL AND created_at <= now() - interval '30 days');

-- Whether the rules of the place do nothing for now: it is in the trash or archived. They go on by
-- themselves afterwards, without what came in between.
CREATE FUNCTION app.is_automation_at_rest(place uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT app.is_place_trashed(place) OR app.project_is_archived(place) $$;

-- Why no rule like this can act for the account, NULL when it can. The reasons of app.automation, and never
-- which project or field it is about: another manager may not see that one.
CREATE FUNCTION app.automation_fault(account uuid, place uuid, field text, action jsonb) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.auth_user u
                  WHERE u.id = account AND u.locked_at IS NULL AND u.deleted_at IS NULL)
     OR NOT app.account_has_place_permission(account, place, 'project.manage') THEN
    RETURN 'access_lost';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY[field, CASE WHEN action ->> 'type' = 'set_field' THEN action ->> 'field' END]) AS n (name)
     WHERE n.name LIKE 'customFields.%' AND NOT EXISTS (
       SELECT 1 FROM app.project_field b JOIN app.field_definition d ON d.id = b.definition_id AND NOT d.archived
        WHERE b.project_id = place AND b.target = 'task' AND b.definition_id = substr(n.name, 14)::uuid)) THEN
    RETURN 'field_unavailable';
  END IF;
  IF action ->> 'type' = 'create_task'
     AND (app.project_is_archived((action ->> 'projectId')::uuid)
       OR NOT app.account_has_place_permission(account, (action ->> 'projectId')::uuid, 'project.edit')) THEN
    RETURN 'project_unavailable';
  END IF;
  IF action ->> 'type' = 'call_webhook' AND NOT EXISTS (
    SELECT 1 FROM app.webhook w WHERE w.id = (action ->> 'webhookId')::uuid AND w.project_id = place) THEN
    RETURN 'webhook_unavailable';
  END IF;
  RETURN NULL;
END;
$$;
-- The same for the acting account, before it saves a rule.
CREATE FUNCTION app.own_automation_fault(place uuid, field text, action jsonb) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT app.automation_fault(app.acting_account(), place, field, action) $$;

-- Whether a change is one the rule waits for, see app.automation.trigger_value.
CREATE FUNCTION app.is_automation_value(wanted jsonb, before jsonb, after jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN wanted IS NULL THEN true
    WHEN wanted = 'null' THEN COALESCE(after, 'null') IN ('null', '[]')
    WHEN jsonb_typeof(after) = 'array' THEN after @> wanted AND NOT COALESCE(before @> wanted, false)
    ELSE COALESCE(after = wanted, false) END
$$;

-- The dates of open tasks that have come by the moment and that no rule waiting for them has run for yet. The
-- account of the rule decides with its time zone when that is: a day at its beginning, a time at that time.
-- What came before the rule was switched on or more than three days ago is over. tasks narrows it to some.
CREATE FUNCTION app.due_automations(moment timestamptz, tasks uuid[])
  RETURNS TABLE (automation_id uuid, workspace_id uuid, task_id uuid, occasion text, reached timestamptz)
  LANGUAGE sql STABLE AS $$
  WITH rule AS MATERIALIZED (
    SELECT r.id, r.workspace_id, r.place_id, r.account_id, r.trigger_type,
           GREATEST(r.active_since, moment - interval '3 days') AS since, app.zone_or_default(z.time_zone) AS zone
      FROM app.automation r LEFT JOIN app.account_time_zone z ON z.account_id = r.account_id
     WHERE r.paused_at IS NULL AND r.trigger_type IN ('task.planned_reached', 'task.deadline_reached')
       AND NOT app.is_automation_at_rest(r.place_id)
  ), candidate AS (
    -- The bounds only narrow by the indexes. They are wider than any time zone needs.
    SELECT 'task.planned_reached' AS kind, t.id, t.status_id, t.planned_date AS day, t.planned_at AS at
      FROM app.task t
     WHERE t.planned_date BETWEEN (moment AT TIME ZONE 'UTC')::date - 5 AND (moment AT TIME ZONE 'UTC')::date + 2
       AND t.deleted_at IS NULL AND (tasks IS NULL OR t.id = ANY (tasks))
    UNION ALL
    SELECT 'task.planned_reached', t.id, t.status_id, t.planned_date, t.planned_at
      FROM app.task t
     WHERE t.planned_at BETWEEN moment - interval '3 days' AND moment
       AND t.deleted_at IS NULL AND (tasks IS NULL OR t.id = ANY (tasks))
    UNION ALL
    SELECT 'task.deadline_reached', t.id, t.status_id, t.deadline_date, t.deadline_at
      FROM app.task t
     WHERE t.deadline_date BETWEEN (moment AT TIME ZONE 'UTC')::date - 5 AND (moment AT TIME ZONE 'UTC')::date + 2
       AND t.deleted_at IS NULL AND (tasks IS NULL OR t.id = ANY (tasks))
    UNION ALL
    SELECT 'task.deadline_reached', t.id, t.status_id, t.deadline_date, t.deadline_at
      FROM app.task t
     WHERE t.deadline_at BETWEEN moment - interval '3 days' AND moment
       AND t.deleted_at IS NULL AND (tasks IS NULL OR t.id = ANY (tasks))
  ), due AS (
    SELECT r.*, c.id AS task, tp.grants, COALESCE(c.day, (c.at AT TIME ZONE r.zone)::date) AS due_day,
           COALESCE(c.at, c.day::timestamp AT TIME ZONE r.zone) AS reached
      FROM candidate c
      JOIN app.task_status s ON s.id = c.status_id AND s.category = 'open'
      JOIN app.task_project tp ON tp.task_id = c.id
      JOIN rule r ON r.place_id = tp.project_id AND r.trigger_type = c.kind
  )
  SELECT d.id, d.workspace_id, d.task, 'day:' || to_char(d.due_day, 'YYYY-MM-DD'), d.reached
    FROM due d
   WHERE d.reached > d.since AND d.reached <= moment
     -- A date that is moved back is nothing new, nor is one that is another day in another time zone.
     AND NOT EXISTS (
       SELECT 1 FROM app.automation_run x
        WHERE x.automation_id = d.id AND x.object_id = d.task AND x.occasion LIKE 'day:%'
          AND (x.occasion COLLATE "C" >= 'day:' || to_char(d.due_day, 'YYYY-MM-DD') OR x.happened_at = d.reached))
     AND (d.grants OR app.account_has_task_permission(d.account_id, d.task, 'project.view', NULL))
$$;

-- What happened to tasks, once per statement. Nothing arises from what a rule does itself, which names it in
-- buketz.automation for its transaction, and nothing from an import. The worker finds out whether the rule may
-- act, so that no change of a task waits for that.
CREATE FUNCTION app.raise_automations() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  silent CONSTANT text := CASE WHEN current_setting('buketz.webhooks', true) = 'off' THEN 'import'
                               WHEN current_setting('buketz.automation', true) <> '' THEN 'automation' END;
  dated  uuid[];
BEGIN
  IF silent IS NOT NULL THEN
    -- Dates that are over when an import brings them or a rule opens their task again count as done, or they
    -- would be due with the next minute.
    dated := ARRAY(
      SELECT DISTINCT a.task_id FROM added a
       WHERE a.field IN ('created', 'planned', 'deadline')
          OR (a.field = 'status' AND EXISTS (
            SELECT 1 FROM app.task_status s WHERE s.id = (a.old_value #>> '{}')::uuid AND s.category <> 'open')));
    IF EXISTS (SELECT 1 FROM app.task_project tp
                 JOIN app.automation r ON r.place_id = tp.project_id AND r.paused_at IS NULL
                  AND r.trigger_type IN ('task.planned_reached', 'task.deadline_reached')
                WHERE tp.task_id = ANY (dated)) THEN
      INSERT INTO app.automation_run
        (automation_id, workspace_id, object_type, object_id, occasion, happened_at, status, reason, finished_at)
      SELECT d.automation_id, d.workspace_id, 'task', d.task_id, d.occasion, d.reached, 'canceled', silent, now()
        FROM app.due_automations(now(), dated) d
      ON CONFLICT (automation_id, object_id, occasion) DO NOTHING;
    END IF;
  ELSE
    INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at)
    SELECT r.id, r.workspace_id, 'task', a.task_id, 'event:' || a.id, a.created_at
      FROM added a
      JOIN app.task_project tp ON tp.task_id = a.task_id
      JOIN app.automation r ON r.place_id = tp.project_id AND r.watches = a.field AND r.paused_at IS NULL
      JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
     WHERE (a.field = 'created' OR a.old_value IS DISTINCT FROM a.new_value)
       AND (a.project_id IS NULL OR a.project_id = r.place_id)
       AND app.is_automation_value(r.trigger_value, a.old_value, a.new_value)
       AND NOT app.is_automation_at_rest(r.place_id)
       -- A project in a personal area shows tasks to which it gives no right.
       AND (tp.grants OR app.account_has_task_permission(r.account_id, a.task_id, 'project.view', NULL))
     ORDER BY a.seq, r.id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_history_automations AFTER INSERT ON app.task_history
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION app.raise_automations();

-- The dates that have come. The worker asks once a minute, two at the same time do not double anything.
CREATE FUNCTION app.raise_due_automations(moment timestamptz) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker looks for dates' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at)
  SELECT d.automation_id, d.workspace_id, 'task', d.task_id, d.occasion, d.reached
    FROM app.due_automations(moment, NULL) d
   -- The same order in every call, so that two of them cannot deadlock.
   ORDER BY d.automation_id, d.task_id
  ON CONFLICT (automation_id, object_id, occasion) DO NOTHING;
END;
$$;

-- Ends what waits for a rule that is paused or at rest, and pauses it when it cannot act any more. Decides
-- once more behind the lock: somebody may have switched it on in the meantime.
CREATE FUNCTION app.check_automation(a uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  rule app.automation;
  why  text;
BEGIN
  SELECT r.* INTO rule FROM app.automation r WHERE r.id = a FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  ELSIF rule.paused_at IS NOT NULL THEN
    why := 'paused';
  ELSIF app.is_automation_at_rest(rule.place_id) THEN
    why := 'at_rest';
  ELSE
    why := app.automation_fault(rule.account_id, rule.place_id, rule.trigger_field, rule.action);
    IF why IS NULL THEN
      RETURN;
    END IF;
    UPDATE app.automation SET paused_at = now(), pause_reason = why WHERE id = a;
  END IF;
  UPDATE app.automation_run SET status = 'canceled', reason = why, finished_at = now()
   WHERE automation_id = a AND status = 'waiting';
END;
$$;

-- The run that is next and the account to act for. No row when none is due. A row without a run says to
-- ask again: a rule could not act, and what waited for it is over. Whoever carries a run out locks it, then the
-- others leave it out here.
CREATE FUNCTION app.next_automation_run() RETURNS TABLE (run uuid, account uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  taken uuid[] := '{}';
  pick  record;
  rule  app.automation;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker carries out rules' USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    -- The oldest one of any place, so that thousands in one do not hold up the others.
    WITH RECURSIVE queued AS (
      (SELECT w.automation_id FROM app.automation_run w WHERE w.status = 'waiting' ORDER BY w.automation_id LIMIT 1)
      UNION ALL
      SELECT (SELECT w.automation_id FROM app.automation_run w
               WHERE w.status = 'waiting' AND w.automation_id > q.automation_id ORDER BY w.automation_id LIMIT 1)
        FROM queued q WHERE q.automation_id IS NOT NULL
    ), oldest AS (
      SELECT DISTINCT ON (r.place_id) w.id, r.id AS automation_id
        FROM queued q
        JOIN app.automation r ON r.id = q.automation_id
       CROSS JOIN LATERAL (
         SELECT x.id, x.next_attempt_at, x.seq FROM app.automation_run x
          WHERE x.automation_id = r.id AND x.status = 'waiting' AND x.next_attempt_at <= clock_timestamp()
            AND x.id <> ALL (taken)
          ORDER BY x.next_attempt_at, x.seq LIMIT 1) w
       ORDER BY r.place_id, w.next_attempt_at, w.seq
    )
    SELECT o.id, o.automation_id INTO pick FROM oldest o ORDER BY random() LIMIT 1;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT r.* INTO rule FROM app.automation r WHERE r.id = pick.automation_id;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    IF rule.paused_at IS NOT NULL OR app.is_automation_at_rest(rule.place_id)
       OR app.automation_fault(rule.account_id, rule.place_id, rule.trigger_field, rule.action) IS NOT NULL THEN
      PERFORM app.check_automation(rule.id);
      RETURN QUERY SELECT NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
    PERFORM 1 FROM app.automation_run w WHERE w.id = pick.id AND w.status = 'waiting' FOR UPDATE SKIP LOCKED;
    IF FOUND THEN
      RETURN QUERY SELECT pick.id, rule.account_id;
      RETURN;
    END IF;
    taken := taken || pick.id;
  END LOOP;
END;
$$;

-- Once an hour: pauses rules that cannot act any more although nothing set them off since.
CREATE FUNCTION app.tend_automations() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.check_automation(l.id)
     FROM (SELECT r.id FROM app.automation r
            WHERE r.paused_at IS NULL AND NOT app.is_automation_at_rest(r.place_id)
              AND app.automation_fault(r.account_id, r.place_id, r.trigger_field, r.action) IS NOT NULL
            ORDER BY r.id) l;
END;
$$;

REVOKE EXECUTE ON FUNCTION
  app.is_automation_at_rest(uuid), app.automation_fault(uuid, uuid, text, jsonb),
  app.is_automation_value(jsonb, jsonb, jsonb), app.due_automations(timestamptz, uuid[]),
  app.check_automation(uuid) FROM PUBLIC;

-- The rules of a place go on after the trash or the archive, but not with what came in between.
CREATE FUNCTION app.resume_automations() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place CONSTANT uuid := CASE TG_TABLE_NAME WHEN 'project' THEN to_jsonb(NEW) ->> 'id'
                                            ELSE to_jsonb(OLD) ->> 'place_id' END;
BEGIN
  UPDATE app.automation SET active_since = now() WHERE place_id = place;
  UPDATE app.automation_run w SET status = 'canceled', reason = 'at_rest', finished_at = now()
    FROM app.automation r
   WHERE r.place_id = place AND w.automation_id = r.id AND w.status = 'waiting';
  RETURN NULL;
END;
$$;
CREATE TRIGGER trashed_place_automations AFTER DELETE ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.resume_automations();
CREATE TRIGGER project_automations AFTER UPDATE OF archived_at ON app.project
  FOR EACH ROW WHEN (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)
  EXECUTE FUNCTION app.resume_automations();

-- Carrying out. Everything a run does and its result are one transaction of the account of the rule, so that
-- a crash leaves both or nothing.

-- Which rule made the entry. Without a foreign key: that it was a rule stays true after its end. Whoever
-- does not see the rule learns nothing but that.
ALTER TABLE app.task_history ADD COLUMN automation_id uuid;
ALTER TABLE app.task_history ALTER COLUMN automation_id
  SET DEFAULT NULLIF(current_setting('buketz.automation', true), '')::uuid;

-- Begins a run for the acting account and names its rule to the rest of the transaction. No row when there is
-- nothing to do: somebody else has it, it is over, or the rule may not act now, which
-- app.next_automation_run then deals with. day is the one of the occasion where the account is.
CREATE FUNCTION app.begin_automation_run(run uuid)
  RETURNS TABLE (action jsonb, task_id uuid, task_title text, project_name text, day text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  rule    app.automation;
  pending app.automation_run;
BEGIN
  SELECT r.* INTO rule FROM app.automation r
   WHERE r.id = (SELECT w.automation_id FROM app.automation_run w WHERE w.id = run) FOR KEY SHARE;
  IF NOT FOUND OR rule.account_id IS DISTINCT FROM app.acting_account() OR app.acting_token() IS NOT NULL
     OR rule.paused_at IS NOT NULL OR app.is_automation_at_rest(rule.place_id)
     OR app.automation_fault(rule.account_id, rule.place_id, rule.trigger_field, rule.action) IS NOT NULL THEN
    RETURN;
  END IF;
  SELECT w.* INTO pending FROM app.automation_run w WHERE w.id = run AND w.status = 'waiting' FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM set_config('buketz.automation', rule.id::text, true);
  RETURN QUERY
  SELECT rule.action, t.id, t.title, p.name,
         to_char(pending.happened_at AT TIME ZONE app.zone_or_default(
           (SELECT z.time_zone FROM app.account_time_zone z WHERE z.account_id = rule.account_id)), 'DD.MM.YYYY')
    FROM app.task t
    JOIN app.task_project tp ON tp.task_id = t.id AND tp.project_id = rule.place_id
    JOIN app.project p ON p.id = tp.project_id
   WHERE t.id = pending.object_id AND t.deleted_at IS NULL
     AND (tp.grants OR app.account_has_task_permission(rule.account_id, t.id, 'project.view', NULL));
  IF NOT FOUND THEN
    UPDATE app.automation_run SET status = 'failed', reason = 'task_unavailable', attempts = attempts + 1,
                                  finished_at = now() WHERE id = run;
  END IF;
END;
$$;

-- The run that this transaction began, NULL for any other one.
CREATE FUNCTION app.begun_automation_run(run uuid) RETURNS app.automation_run
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w FROM app.automation_run w JOIN app.automation r ON r.id = w.automation_id
   WHERE w.id = run AND w.status = 'waiting' AND r.id::text = current_setting('buketz.automation', true)
     AND r.account_id = app.acting_account() AND app.acting_token() IS NULL
$$;

-- For a run that this transaction began: queues the notification or the message of its action. NULL, or why it
-- told nobody. It never tells whether somebody sees or muted the task: nobody else may know that.
CREATE FUNCTION app.tell_of_automation(run uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  begun     CONSTANT app.automation_run := app.begun_automation_run(run);
  rule      app.automation;
  recipient uuid;
  hook      app.webhook;
  message   CONSTANT uuid := gen_random_uuid();
BEGIN
  SELECT r.* INTO rule FROM app.automation r WHERE r.id = begun.automation_id;
  IF rule.action ->> 'type' = 'notify' THEN
    recipient := (rule.action ->> 'accountId')::uuid;
    IF recipient IS NULL THEN
      recipient := (SELECT t.assignee_id FROM app.task t WHERE t.id = begun.object_id);
      IF recipient IS NULL THEN
        RETURN 'no_recipient';
      END IF;
    ELSIF NOT app.account_has_place_permission(recipient, rule.place_id, 'project.view') THEN
      RETURN 'recipient_unavailable';
    END IF;
    PERFORM app.queue_notification('automation',
      jsonb_build_object('taskId', begun.object_id, 'recipientId', recipient));
  ELSIF rule.action ->> 'type' = 'call_webhook' THEN
    -- With the rights of the webhook, whatever events it is for.
    SELECT w.* INTO hook FROM app.webhook w
     WHERE w.id = (rule.action ->> 'webhookId')::uuid AND w.project_id = rule.place_id FOR KEY SHARE;
    IF hook.id IS NULL OR hook.paused_at IS NOT NULL OR NOT app.may_run_webhook(hook.account_id, hook.project_id)
       OR NOT EXISTS (
         SELECT 1 FROM app.task_project tp
          WHERE tp.task_id = begun.object_id AND tp.project_id = hook.project_id
            AND (tp.grants OR app.account_has_task_permission(hook.account_id, tp.task_id, 'project.view', NULL))) THEN
      RETURN 'webhook_paused';
    END IF;
    INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
    VALUES (message, hook.id, hook.workspace_id, 'automation.triggered',
            app.webhook_payload(message, 'automation.triggered', begun.happened_at, hook.project_id, begun.object_id,
                                rule.account_id, NULL,
                                jsonb_build_object('automation', jsonb_build_object('id', rule.id))));
    PERFORM app.call_webhook(hook.id, now());
  ELSE
    RAISE EXCEPTION 'no run to tell of' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NULL;
END;
$$;

-- Notes that a run is done, at the end of the transaction that began it. note: why nothing was to do.
CREATE FUNCTION app.finish_automation_run(run uuid, note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.automation_run SET status = 'done', reason = note, attempts = attempts + 1, finished_at = now()
   WHERE id = (app.begun_automation_run(run)).id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this run was not begun here' USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

-- Notes a failed attempt, after its transaction was rolled back. With a reason the run is over. Without one
-- it is tried again, up to five times within about 40 minutes.
CREATE FUNCTION app.fail_automation_run(run uuid, why text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  delays CONSTANT integer[] := '{10,60,300,1800}';
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker carries out rules' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.automation_run
     SET attempts = attempts + 1, next_attempt_at = now() + make_interval(secs => delays[attempts + 1])
   WHERE id = run AND status = 'waiting' AND why IS NULL AND attempts < cardinality(delays);
  IF NOT FOUND THEN
    UPDATE app.automation_run
       SET attempts = attempts + 1, status = 'failed', reason = COALESCE(why, 'error'), finished_at = now()
     WHERE id = run AND status = 'waiting';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.begun_automation_run(uuid) FROM PUBLIC;

-- The notification of a rule, for one account and with the defaults of an assignment.
ALTER TABLE app.notification
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation']
    AND event = ANY (events));

CREATE OR REPLACE FUNCTION app.notification_default(what text, OUT in_app boolean, OUT on_phone boolean)
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT true, what IN ('mention', 'assignment', 'deadline_near', 'automation')
$$;

-- As before, and for the notification of a rule: its recipient, also the account of the rule itself, unless
-- it muted the task.
CREATE OR REPLACE FUNCTION app.deliver_notification(happened jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  what        CONSTANT text := happened ->> 'event';
  of_task     CONSTANT uuid := (happened ->> 'taskId')::uuid;
  of_page     CONSTANT uuid := (happened ->> 'pageId')::uuid;
  of_project  CONSTANT uuid := (happened ->> 'projectId')::uuid;
  written     CONSTANT uuid := (happened ->> 'commentId')::uuid;
  actor       CONSTANT uuid := (happened ->> 'accountId')::uuid;
  token       CONSTANT uuid := (happened ->> 'tokenId')::uuid;
  happened_at CONSTANT timestamptz := (happened ->> 'at')::timestamptz;
  candidates  uuid[];
  recipient   uuid;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF of_page IS NOT NULL THEN
    PERFORM 1 FROM app.page p WHERE p.id = of_page AND p.deleted_at IS NULL FOR KEY SHARE;
  ELSE
    PERFORM 1 FROM app.task t WHERE t.id = of_task AND t.deleted_at IS NULL FOR KEY SHARE;
  END IF;
  IF NOT FOUND
     OR (what = 'comment' AND NOT EXISTS (
       SELECT 1 FROM app.task_comment c WHERE c.id = written AND c.deleted_at IS NULL))
     OR (what = 'new_task' AND NOT EXISTS (
       SELECT 1 FROM app.task_project tp WHERE tp.task_id = of_task AND tp.project_id = of_project)) THEN
    RETURN;
  END IF;

  candidates := CASE what
    WHEN 'assignment' THEN ARRAY[(happened ->> 'assigneeId')::uuid]
    WHEN 'automation' THEN ARRAY[(happened ->> 'recipientId')::uuid]
    WHEN 'new_task' THEN ARRAY(
      SELECT w.account_id FROM app.watch w
       WHERE w.project_id = of_project AND w.state = 'watching' AND w.since <= happened_at)
    WHEN 'page_change' THEN ARRAY(
      SELECT w.account_id FROM app.page_watchers(of_page) w WHERE w.since <= happened_at)
    ELSE ARRAY(
      SELECT t.assignee_id FROM app.task t WHERE t.id = of_task AND t.assignee_id IS NOT NULL
      UNION
      SELECT w.account_id FROM app.watch w
       WHERE w.task_id = of_task AND w.state = 'watching' AND w.since <= happened_at) END;
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (candidates || actor) ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM app.api_token a WHERE a.id = token FOR KEY SHARE;

  FOR recipient IN
    SELECT u.id FROM app.auth_user u
     WHERE u.id = ANY (candidates) AND u.locked_at IS NULL AND u.deleted_at IS NULL
       -- Nobody needs to hear what they did themselves, but what their agent did or their rule tells them.
       AND (u.id <> actor OR token IS NOT NULL OR what = 'automation')
       AND EXISTS (SELECT 1 FROM app.auth_user a WHERE a.id = actor)
       AND CASE what
         WHEN 'page_change' THEN true
         WHEN 'new_task' THEN app.account_has_place_permission(u.id, of_project, 'project.view')
           AND app.account_has_task_permission(u.id, of_task, 'project.view', NULL)
         WHEN 'assignment' THEN app.account_has_task_permission(u.id, of_task, 'project.view', NULL)
           AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = of_task AND t.assignee_id = u.id)
         ELSE app.hears_of_task(u.id, of_task)
           -- Whoever is mentioned in the comment knows already.
           AND NOT EXISTS (SELECT 1 FROM app.notification n WHERE n.comment_id = written AND n.account_id = u.id)
         END
     ORDER BY u.id
  LOOP
    PERFORM app.add_notification(recipient, what, CASE WHEN what <> 'new_task' THEN of_task END, of_page, of_project,
                                 actor, token, happened_at);
  END LOOP;
END;
$$;

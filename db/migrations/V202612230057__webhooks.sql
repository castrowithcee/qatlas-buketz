-- Outgoing webhooks of a project: signed messages about its tasks to an address outside.
--
-- Events arise in the database, from the entries in the history of the tasks and from comments, in the
-- transaction of the change. So no way to write a task leaves them out, and a change that fails tells
-- nothing. The worker sends them.

CREATE TABLE app.webhook (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  project_id   uuid        NOT NULL,
  -- Whose rights decide what a payload may hold: whoever created the webhook or changed it last. Else
  -- somebody could lead to an address of their own what only the creator may read.
  account_id   uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  url          text        NOT NULL CHECK (char_length(url) BETWEEN 1 AND 2000),
  events       text[]      NOT NULL CHECK (cardinality(events) > 0 AND events <@ ARRAY[
    'task.created', 'task.updated', 'task.deleted', 'task.restored', 'task.status_changed',
    'task.field_changed', 'comment.created']),
  -- Encrypted with BETTER_AUTH_SECRET, like the TOTP secrets (src/lib/webhooks/signature.ts).
  secret       text        NOT NULL,
  paused_at    timestamptz,
  pause_reason text        CHECK (pause_reason IN ('manual', 'failing', 'access_lost')),
  -- Attempts that failed since the last success. Until retry_at nothing is sent at all.
  failures     integer     NOT NULL DEFAULT 0,
  retry_at     timestamptz,
  -- The run of a worker that is sending, so that there is only one at a time.
  busy_by      uuid,
  busy_until   timestamptz,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  CHECK ((paused_at IS NULL) = (pause_reason IS NULL))
);
CREATE INDEX webhook_project_id_idx ON app.webhook (project_id, created_at, id);
CREATE INDEX webhook_active_idx ON app.webhook (project_id) WHERE paused_at IS NULL;
CREATE INDEX webhook_account_id_idx ON app.webhook (account_id);
-- What the worker notes about its attempts is no change of the webhook.
CREATE TRIGGER webhook_version BEFORE UPDATE ON app.webhook
  FOR EACH ROW WHEN ((OLD.account_id, OLD.url, OLD.events, OLD.secret, OLD.paused_at, OLD.pause_reason)
    IS DISTINCT FROM (NEW.account_id, NEW.url, NEW.events, NEW.secret, NEW.paused_at, NEW.pause_reason))
  EXECUTE FUNCTION app.count_version();

-- One event for one webhook, and at the same time the entry in its log.
CREATE TABLE app.webhook_delivery (
  -- Goes out with every attempt, so that the receiver recognizes a repetition.
  id              uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  seq             bigint      NOT NULL GENERATED ALWAYS AS IDENTITY,
  webhook_id      uuid        NOT NULL,
  workspace_id    uuid        NOT NULL,
  event           text        NOT NULL,
  -- canceled: the webhook was paused or passed to another account before it was sent.
  status          text        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'delivered', 'failed', 'canceled')),
  -- Only until the delivery is over.
  payload         jsonb,
  attempts        integer     NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- About the last attempt.
  attempted_at    timestamptz,
  response_status integer,
  duration_ms     integer,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (webhook_id, workspace_id) REFERENCES app.webhook (id, workspace_id) ON DELETE CASCADE,
  CHECK ((status = 'pending') = (payload IS NOT NULL))
);
CREATE INDEX webhook_delivery_list_idx ON app.webhook_delivery (webhook_id, seq);
CREATE INDEX webhook_delivery_pending_idx ON app.webhook_delivery (webhook_id) WHERE status = 'pending';
CREATE INDEX webhook_delivery_created_at_idx ON app.webhook_delivery (created_at);

-- The rest is up to the functions for the worker.
REVOKE UPDATE ON app.webhook, app.webhook_delivery FROM buketz_app;
GRANT UPDATE (account_id, url, events, paused_at, pause_reason, failures, retry_at) ON app.webhook TO buketz_app;
GRANT UPDATE (status, payload) ON app.webhook_delivery TO buketz_app;

ALTER TABLE app.webhook ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.webhook_delivery ENABLE ROW LEVEL SECURITY;

-- For managers in person, never for a token: an agent must not open a way out of the project.
CREATE POLICY webhook_select ON app.webhook FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL
         AND project_id IN (SELECT app.places_with_permission('project.manage')));
CREATE POLICY webhook_insert ON app.webhook FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND account_id = app.acting_account()
              AND app.has_place_permission(project_id, 'project.manage'));
CREATE POLICY webhook_update ON app.webhook FOR UPDATE
  USING (app.acting_token() IS NULL AND app.has_place_permission(project_id, 'project.manage'))
  WITH CHECK (app.acting_token() IS NULL AND account_id = app.acting_account()
              AND app.has_place_permission(project_id, 'project.manage'));
CREATE POLICY webhook_delete ON app.webhook FOR DELETE
  USING (app.acting_token() IS NULL AND app.has_place_permission(project_id, 'project.manage'));

-- The subselects are subject to the policies of app.webhook.
CREATE POLICY webhook_delivery_select ON app.webhook_delivery FOR SELECT
  USING (webhook_id IN (SELECT w.id FROM app.webhook w));
-- Every other event arises from what happened.
CREATE POLICY webhook_delivery_insert ON app.webhook_delivery FOR INSERT
  WITH CHECK (event = 'webhook.test' AND webhook_id IN (SELECT w.id FROM app.webhook w));
CREATE POLICY webhook_delivery_cancel ON app.webhook_delivery FOR UPDATE
  USING (webhook_id IN (SELECT w.id FROM app.webhook w))
  WITH CHECK (status = 'canceled');
-- The worker acts for no account when it cleans up. All it reaches are entries past their time.
CREATE POLICY webhook_delivery_expired_select ON app.webhook_delivery FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL AND created_at <= now() - interval '30 days');
CREATE POLICY webhook_delivery_expired_delete ON app.webhook_delivery FOR DELETE
  USING (app.acting_account() IS NULL AND created_at <= now() - interval '30 days');

-- Whether events of the project may go out for the account. The history, because payloads carry it.
CREATE FUNCTION app.may_run_webhook(account uuid, project uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_user u
                  WHERE u.id = account AND u.locked_at IS NULL AND u.deleted_at IS NULL)
     AND app.account_has_place_permission(account, project, 'project.manage')
     AND app.account_has_place_permission(account, project, 'project.history')
$$;

-- Whether an entry of the history of a task may go to a webhook of the project: nothing about other
-- projects, and no other task that the account does not see. A field that is not named here stays out
-- until somebody has decided about it. only_in is the project an entry is restricted to.
CREATE FUNCTION app.webhook_shows(account uuid, project uuid, field text, value jsonb, only_in uuid)
  RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF only_in <> project THEN
    RETURN false;
  ELSIF field IN ('created', 'deleted', 'restored', 'title', 'description', 'status', 'type', 'priority',
                  'milestone', 'labels', 'assignee', 'planned', 'deadline', 'claim') THEN
    RETURN true;
  ELSIF field = 'attachments' THEN
    -- Not app.file_is_withheld, which lets whoever uploaded the file pass.
    RETURN only_in IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.file f WHERE f.id = (value ->> 'file')::uuid AND f.only_for IS NOT NULL);
  ELSIF field LIKE 'customFields.%' THEN
    RETURN EXISTS (
      SELECT 1 FROM app.field_definition d
       WHERE d.id = substr(field, 14)::uuid
         AND (d.project_id IS NULL OR app.account_has_place_permission(account, d.project_id, 'project.view')));
  ELSIF field IN ('blockedBy', 'blocks', 'parent', 'subtasks') THEN
    RETURN EXISTS (
      SELECT 1 FROM app.task t
       WHERE t.id = (value #>> '{}')::uuid AND t.deleted_at IS NULL
         AND app.account_has_task_permission(account, t.id, 'project.view', NULL));
  ELSIF field IN ('section', 'position') THEN
    RETURN value ->> 'project' = project::text;
  ELSIF field = 'projects' THEN
    RETURN value #>> '{}' = project::text;
  END IF;
  RETURN false;
END;
$$;

-- Lets the worker look after the webhook.
CREATE FUNCTION app.call_webhook(w uuid, at timestamptz) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.job (type, payload, run_at) VALUES ('webhooks.deliver', jsonb_build_object('webhookId', w), at)
$$;

-- Version 1 of the format, see src/lib/webhooks/payload.ts. more is added to the data.
CREATE FUNCTION app.webhook_payload(
  id uuid, event text, happened timestamptz, project uuid, task uuid, actor uuid, token_name text, more jsonb
) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'version', 1,
    'id', id,
    'type', event,
    'timestamp', to_char(happened AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'data', jsonb_build_object(
      'project', (SELECT jsonb_build_object('id', p.id, 'name', p.name) FROM app.project p WHERE p.id = project),
      'task', (SELECT jsonb_build_object(
                        'id', t.id, 'title', t.title,
                        'status', jsonb_build_object('id', s.id, 'name', s.name, 'category', s.category))
                 FROM app.task t JOIN app.task_status s ON s.id = t.status_id WHERE t.id = task),
      'actor', jsonb_build_object(
        'type', CASE WHEN token_name IS NULL THEN 'account' ELSE 'agent' END,
        'tokenName', token_name,
        'account', (SELECT jsonb_build_object('id', u.id, 'name', u.name)
                      FROM app.auth_user u WHERE u.id = actor))
    ) || more)
$$;
REVOKE EXECUTE ON FUNCTION
  app.may_run_webhook(uuid, uuid), app.webhook_shows(uuid, uuid, text, jsonb, uuid),
  app.call_webhook(uuid, timestamptz),
  app.webhook_payload(uuid, text, timestamptz, uuid, uuid, uuid, text, jsonb)
  FROM PUBLIC;

-- What happened to tasks, once per statement. The entries of a task become one event per kind. The
-- webhook is locked against deletion and change, which wait for nothing a writer of a task holds.
-- Only the worker pauses a webhook whose account lost its rights, so that no change of a task waits.
CREATE FUNCTION app.raise_task_events() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  hook record;
BEGIN
  IF current_setting('buketz.webhooks', true) = 'off' THEN
    RETURN NULL;
  END IF;
  FOR hook IN
    SELECT w.id, w.workspace_id, w.project_id, w.account_id, w.events FROM app.webhook w
     WHERE w.paused_at IS NULL
       AND w.project_id IN (SELECT tp.project_id FROM added a JOIN app.task_project tp ON tp.task_id = a.task_id)
     ORDER BY w.id FOR KEY SHARE OF w
  LOOP
    IF NOT app.may_run_webhook(hook.account_id, hook.project_id) THEN
      PERFORM app.call_webhook(hook.id, now());
      CONTINUE;
    END IF;
    -- MATERIALIZED, so that no plan asks for the rights more than once per entry.
    WITH entry AS MATERIALIZED (
      SELECT k.event, a.seq, a.task_id, a.created_by, a.token_name, a.created_at, a.field, a.old_value, a.new_value
        FROM added a
       CROSS JOIN LATERAL (SELECT CASE
           WHEN a.field IN ('created', 'deleted', 'restored') THEN 'task.' || a.field
           WHEN a.field = 'status' THEN 'task.status_changed'
           WHEN a.field LIKE 'customFields.%' THEN 'task.field_changed'
           ELSE 'task.updated' END AS event) k
       WHERE k.event = ANY (hook.events)
         AND (a.field IN ('created', 'deleted', 'restored') OR a.old_value IS DISTINCT FROM a.new_value)
         AND app.webhook_shows(hook.account_id, hook.project_id, a.field, COALESCE(a.new_value, a.old_value),
                               a.project_id)
    ), happened AS MATERIALIZED (
      SELECT gen_random_uuid() AS id, e.event, e.task_id, e.created_by, e.token_name, e.created_at,
             min(e.seq) AS first,
             COALESCE(jsonb_agg(jsonb_build_object(
                        'field', e.field, 'oldValue', e.old_value, 'newValue', e.new_value) ORDER BY e.seq)
                      FILTER (WHERE e.field NOT IN ('created', 'deleted', 'restored')), '[]') AS changes
        FROM entry e
       WHERE EXISTS (SELECT 1 FROM app.task_project tp
                      WHERE tp.task_id = e.task_id AND tp.project_id = hook.project_id)
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = e.task_id AND t.deleted_at IS NULL)
       GROUP BY e.event, e.task_id, e.created_by, e.token_name, e.created_at
    )
    INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
    SELECT h.id, hook.id, hook.workspace_id, h.event,
           app.webhook_payload(h.id, h.event, h.created_at, hook.project_id, h.task_id, h.created_by, h.token_name,
                               jsonb_build_object('changes', h.changes))
      FROM happened h ORDER BY h.first;
    IF FOUND THEN
      PERFORM app.call_webhook(hook.id, now());
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_history_events AFTER INSERT ON app.task_history
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION app.raise_task_events();

CREATE FUNCTION app.raise_comment_events() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  hook record;
BEGIN
  IF current_setting('buketz.webhooks', true) = 'off' THEN
    RETURN NULL;
  END IF;
  FOR hook IN
    SELECT w.id, w.workspace_id, w.project_id, w.account_id FROM app.webhook w
     WHERE w.paused_at IS NULL AND 'comment.created' = ANY (w.events)
       AND w.project_id IN (SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = NEW.task_id)
     ORDER BY w.id FOR KEY SHARE OF w
  LOOP
    IF app.may_run_webhook(hook.account_id, hook.project_id) THEN
      INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
      SELECT e.id, hook.id, hook.workspace_id, 'comment.created',
             app.webhook_payload(e.id, 'comment.created', NEW.created_at, hook.project_id, NEW.task_id,
                                 NEW.created_by, NEW.token_name,
                                 jsonb_build_object('comment', jsonb_build_object('id', NEW.id, 'body', NEW.body)))
        FROM (SELECT gen_random_uuid() AS id OFFSET 0) e;
    END IF;
    PERFORM app.call_webhook(hook.id, now());
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_comment_events AFTER INSERT ON app.task_comment
  FOR EACH ROW EXECUTE FUNCTION app.raise_comment_events();

-- The rest is for the worker, which acts for no account and reads what it sends as the account of
-- the webhook. The functions hand out ids only.

-- What is waiting goes with the pause: events of a time without rights or a receiver come too late.
CREATE FUNCTION app.pause_webhook(w uuid, reason text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.webhook SET paused_at = now(), pause_reason = reason, failures = 0, retry_at = NULL
   WHERE id = w AND paused_at IS NULL;
  UPDATE app.webhook_delivery SET status = 'canceled', payload = NULL WHERE webhook_id = w AND status = 'pending';
$$;

-- When something is due for the webhook, NULL when nothing waits. Tests also go out while it is paused.
CREATE FUNCTION app.webhook_due_at(w uuid) RETURNS timestamptz
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT min(CASE WHEN d.event = 'webhook.test' THEN d.next_attempt_at
                  WHEN h.paused_at IS NULL THEN GREATEST(d.next_attempt_at, h.retry_at) END)
    FROM app.webhook h JOIN app.webhook_delivery d ON d.webhook_id = h.id AND d.status = 'pending'
   WHERE h.id = w
$$;

-- Calls the worker for what waits, unless a call at that time or before is waiting already.
CREATE FUNCTION app.schedule_webhook(w uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  due timestamptz := app.webhook_due_at(w);
BEGIN
  IF due IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.job j
     WHERE j.type = 'webhooks.deliver' AND j.status = 'queued' AND j.run_at <= GREATEST(due, now())
       AND j.payload ->> 'webhookId' = w::text) THEN
    PERFORM app.call_webhook(w, GREATEST(due, now()));
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION
  app.pause_webhook(uuid, text), app.webhook_due_at(uuid), app.schedule_webhook(uuid) FROM PUBLIC;

-- The next delivery for the run and the account to act for. Nothing when none is due or another run
-- is at it, which goes on with whatever came in the meantime. Keeps the webhook for the run for 30
-- seconds, longer than one attempt takes. Asked before each one, so it is also where the rights of the
-- account are checked.
CREATE FUNCTION app.next_webhook_delivery(w uuid, run uuid) RETURNS TABLE (delivery uuid, account uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  hook app.webhook;
BEGIN
  UPDATE app.webhook h SET busy_by = run, busy_until = now() + interval '30 seconds'
   WHERE h.id = w AND (h.busy_by = run OR h.busy_until IS NULL OR h.busy_until < now())
  RETURNING h.* INTO hook;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT app.may_run_webhook(hook.account_id, hook.project_id) THEN
    PERFORM app.pause_webhook(w, 'access_lost');
    RETURN;
  END IF;
  RETURN QUERY
  SELECT d.id, hook.account_id FROM app.webhook_delivery d
   WHERE d.webhook_id = w AND d.status = 'pending' AND d.next_attempt_at <= now()
     AND (d.event = 'webhook.test'
       OR (hook.paused_at IS NULL AND (hook.retry_at IS NULL OR hook.retry_at <= now())))
   -- One that keeps failing must not hold up the others.
   ORDER BY d.attempts, d.seq LIMIT 1;
END;
$$;

-- Notes an attempt. Without an error it succeeded. retry_in is when this delivery is tried again and
-- hold how long all of the webhook waits, both in seconds and NULL for never again. A test counts for
-- nothing but itself. A delivery that was canceled in the meantime stays so.
CREATE FUNCTION app.finish_webhook_attempt(
  delivery uuid, http_status integer, duration integer, failure text, retry_in integer, hold integer
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  done app.webhook_delivery;
BEGIN
  -- First, as everybody who pauses or changes a webhook: they go on to its deliveries.
  PERFORM 1 FROM app.webhook h
    WHERE h.id = (SELECT d.webhook_id FROM app.webhook_delivery d WHERE d.id = delivery) FOR NO KEY UPDATE;
  UPDATE app.webhook_delivery d
     SET attempts = d.attempts + 1, attempted_at = now(), response_status = http_status, duration_ms = duration,
         error = failure,
         status = CASE WHEN failure IS NULL THEN 'delivered' WHEN retry_in IS NULL THEN 'failed' ELSE 'pending' END,
         payload = CASE WHEN failure IS NOT NULL AND retry_in IS NOT NULL THEN d.payload END,
         next_attempt_at = CASE WHEN failure IS NOT NULL AND retry_in IS NOT NULL
                                THEN now() + make_interval(secs => retry_in) ELSE d.next_attempt_at END
   WHERE d.id = delivery AND d.status = 'pending'
  RETURNING d.* INTO done;
  IF NOT FOUND OR done.event = 'webhook.test' THEN
    RETURN;
  END IF;
  UPDATE app.webhook h
     SET failures = CASE WHEN failure IS NULL THEN 0 ELSE h.failures + 1 END,
         retry_at = CASE WHEN failure IS NOT NULL THEN now() + make_interval(secs => hold) END
   WHERE h.id = done.webhook_id;
  IF failure IS NOT NULL AND hold IS NULL THEN
    PERFORM app.pause_webhook(done.webhook_id, 'failing');
  END IF;
END;
$$;

-- The end of a run. The webhook is free before the question what waits, so either this run sees an
-- event that comes now, or the call that came with it finds the webhook free. Without going on after
-- a fault: the job is tried again then.
CREATE FUNCTION app.end_webhook_run(w uuid, run uuid, going_on boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.webhook SET busy_by = NULL, busy_until = NULL WHERE id = w AND busy_by = run;
  IF FOUND AND going_on THEN
    PERFORM app.schedule_webhook(w);
  END IF;
END;
$$;

-- Once an hour: pauses webhooks whose account lost its rights without an event since, cancels events
-- of changes that were still running when their webhook was paused, and calls the worker again for
-- what was left behind.
CREATE FUNCTION app.tend_webhooks() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.pause_webhook(l.id, 'access_lost')
     FROM (SELECT w.id FROM app.webhook w
            WHERE w.paused_at IS NULL AND NOT app.may_run_webhook(w.account_id, w.project_id) ORDER BY w.id) l;
  UPDATE app.webhook_delivery d SET status = 'canceled', payload = NULL
    FROM app.webhook w
   WHERE w.id = d.webhook_id AND w.paused_at IS NOT NULL AND d.status = 'pending' AND d.event <> 'webhook.test';
  PERFORM app.schedule_webhook(p.webhook_id)
     FROM (SELECT DISTINCT d.webhook_id FROM app.webhook_delivery d WHERE d.status = 'pending') p;
END;
$$;

-- With an account its webhooks end, and its name and those of its tokens go from what still waits.
CREATE FUNCTION app.forget_webhook_account() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.pause_webhook(l.id, 'access_lost')
     FROM (SELECT w.id FROM app.webhook w WHERE w.account_id = NEW.id ORDER BY w.id) l;
  UPDATE app.webhook_delivery d
     SET payload = jsonb_set(jsonb_set(d.payload, '{data,actor,account,name}', to_jsonb(NEW.name)),
                             '{data,actor,tokenName}',
                             CASE WHEN d.payload #>> '{data,actor,tokenName}' IS NULL THEN 'null'::jsonb
                                  ELSE to_jsonb('Gelöschtes Token'::text) END)
   WHERE d.status = 'pending' AND d.payload #>> '{data,actor,account,id}' = NEW.id::text;
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_webhooks AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.forget_webhook_account();

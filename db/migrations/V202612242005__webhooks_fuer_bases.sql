-- Webhooks of a base. They are rows of app.webhook and app.webhook_delivery like those of a project and are sent,
-- paused and logged by the same functions. Nothing changes for a webhook of a project.
--
-- What they tell of entries arises in V202612242006.

ALTER TABLE app.webhook
  ALTER COLUMN project_id DROP NOT NULL,
  ADD COLUMN base_id   uuid,
  -- Only what happens in these tables, NULL for all. One that is deleted for good leaves the list, and an empty
  -- list tells of nothing.
  ADD COLUMN table_ids uuid[],
  ADD FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE,
  ADD CONSTRAINT webhook_place_check CHECK (num_nonnulls(project_id, base_id) = 1),
  ADD CONSTRAINT webhook_tables_check CHECK (table_ids IS NULL OR base_id IS NOT NULL),
  DROP CONSTRAINT webhook_events_check,
  ADD CONSTRAINT webhook_events_check CHECK (cardinality(events) > 0 AND events <@ CASE WHEN base_id IS NULL
    THEN ARRAY['task.created', 'task.updated', 'task.deleted', 'task.restored', 'task.status_changed',
               'task.field_changed', 'comment.created']
    ELSE ARRAY['entry.created', 'entry.changed', 'entry.deleted', 'entry.restored', 'entry.commented'] END);
CREATE INDEX webhook_base_id_idx ON app.webhook (base_id, created_at, id) WHERE base_id IS NOT NULL;
CREATE INDEX webhook_base_active_idx ON app.webhook (base_id) WHERE base_id IS NOT NULL AND paused_at IS NULL;
GRANT UPDATE (table_ids) ON app.webhook TO buketz_app;

DROP TRIGGER webhook_version ON app.webhook;
CREATE TRIGGER webhook_version BEFORE UPDATE ON app.webhook
  FOR EACH ROW WHEN ((OLD.account_id, OLD.url, OLD.events, OLD.table_ids, OLD.secret, OLD.paused_at, OLD.pause_reason)
    IS DISTINCT FROM (NEW.account_id, NEW.url, NEW.events, NEW.table_ids, NEW.secret, NEW.paused_at, NEW.pause_reason))
  EXECUTE FUNCTION app.count_version();

ALTER POLICY webhook_select ON app.webhook
  USING ((SELECT app.acting_token()) IS NULL
         AND COALESCE(project_id, base_id) IN (SELECT app.places_with_permission('project.manage')));
ALTER POLICY webhook_insert ON app.webhook
  WITH CHECK (app.acting_token() IS NULL AND account_id = app.acting_account()
              AND app.has_place_permission(COALESCE(project_id, base_id), 'project.manage'));
ALTER POLICY webhook_update ON app.webhook
  USING (app.acting_token() IS NULL AND app.has_place_permission(COALESCE(project_id, base_id), 'project.manage'))
  WITH CHECK (app.acting_token() IS NULL AND account_id = app.acting_account()
              AND app.has_place_permission(COALESCE(project_id, base_id), 'project.manage'));
ALTER POLICY webhook_delete ON app.webhook
  USING (app.acting_token() IS NULL AND app.has_place_permission(COALESCE(project_id, base_id), 'project.manage'));

CREATE FUNCTION app.forget_webhook_table() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.webhook SET table_ids = array_remove(table_ids, OLD.id)
   WHERE base_id = OLD.base_id AND OLD.id = ANY (table_ids);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.forget_webhook_table() FROM PUBLIC;
CREATE TRIGGER base_table_webhooks AFTER DELETE ON app.base_table_with_trash
  FOR EACH ROW EXECUTE FUNCTION app.forget_webhook_table();

-- ------------------------------------------------------------------------------------- rights and sending

-- As before, also for a base, which has no right of its own for a history.
DROP FUNCTION app.may_run_webhook(uuid, uuid);
CREATE FUNCTION app.may_run_webhook(account uuid, place uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_user u
                  WHERE u.id = account AND u.locked_at IS NULL AND u.deleted_at IS NULL)
     AND app.account_has_place_permission(account, place, 'project.manage')
     AND (EXISTS (SELECT 1 FROM app.base b WHERE b.id = place)
       OR app.account_has_place_permission(account, place, 'project.history'))
$$;
REVOKE EXECUTE ON FUNCTION app.may_run_webhook(uuid, uuid) FROM PUBLIC;

-- These as before (V202612241131), for either place.

CREATE OR REPLACE FUNCTION app.next_webhook_delivery(w uuid, run uuid) RETURNS TABLE (delivery uuid, account uuid)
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
  IF NOT app.may_run_webhook(hook.account_id, COALESCE(hook.project_id, hook.base_id)) THEN
    IF NOT app.is_place_trashed(COALESCE(hook.project_id, hook.base_id)) THEN
      PERFORM app.pause_webhook(w, 'access_lost');
    END IF;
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

CREATE OR REPLACE FUNCTION app.webhook_due_at(w uuid) RETURNS timestamptz
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT min(CASE WHEN d.event = 'webhook.test' THEN d.next_attempt_at
                  WHEN h.paused_at IS NULL THEN GREATEST(d.next_attempt_at, h.retry_at) END)
    FROM app.webhook h JOIN app.webhook_delivery d ON d.webhook_id = h.id AND d.status = 'pending'
   WHERE h.id = w AND NOT app.is_place_trashed(COALESCE(h.project_id, h.base_id))
$$;

CREATE OR REPLACE FUNCTION app.tend_webhooks() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.pause_webhook(l.id, 'access_lost')
     FROM (SELECT w.id FROM app.webhook w
            WHERE w.paused_at IS NULL AND NOT app.is_place_trashed(COALESCE(w.project_id, w.base_id))
              AND NOT app.may_run_webhook(w.account_id, COALESCE(w.project_id, w.base_id)) ORDER BY w.id) l;
  UPDATE app.webhook_delivery d SET status = 'canceled', payload = NULL
    FROM app.webhook w
   WHERE w.id = d.webhook_id AND w.paused_at IS NOT NULL AND d.status = 'pending' AND d.event <> 'webhook.test';
  PERFORM app.schedule_webhook(p.webhook_id)
     FROM (SELECT DISTINCT d.webhook_id FROM app.webhook_delivery d WHERE d.status = 'pending') p;
END;
$$;

-- Whether the entry is still there, also in the trash: once it is deleted for good nothing more goes out about it.
CREATE FUNCTION app.is_base_entry_kept(entry uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.base_entry_with_trash e WHERE e.id = entry) $$;

-- As app.webhook_payload, about an entry of a base.
CREATE FUNCTION app.base_webhook_payload(
  id uuid, event text, happened timestamptz, base uuid, t uuid, entry uuid, actor uuid, token_name text, more jsonb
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
      'base', (SELECT jsonb_build_object('id', b.id, 'name', b.name) FROM app.base b WHERE b.id = base),
      'table', (SELECT jsonb_build_object('id', x.id, 'name', x.name) FROM app.base_table_with_trash x WHERE x.id = t),
      'entry', (SELECT jsonb_build_object('id', e.id, 'name', (
                         SELECT app.base_entry_name(f.id, f.type, e.doc, f.conversion_id, e.converted) #>> '{}'
                           FROM app.base_field f
                          WHERE f.table_id = e.table_id ORDER BY f.position, f.id LIMIT 1))
                  FROM app.base_entry_with_trash e WHERE e.id = entry),
      'actor', jsonb_build_object(
        'type', CASE WHEN token_name IS NULL THEN 'account' ELSE 'agent' END,
        'tokenName', token_name,
        'account', (SELECT jsonb_build_object('id', u.id, 'name', u.name)
                      FROM app.auth_user u WHERE u.id = actor))
    ) || more)
$$;
REVOKE EXECUTE ON FUNCTION
  app.base_webhook_payload(uuid, text, timestamptz, uuid, uuid, uuid, uuid, text, jsonb) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- comments

CREATE FUNCTION app.raise_entry_comment_events() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  t    CONSTANT uuid := (SELECT e.table_id FROM app.base_entry e WHERE e.id = NEW.entry_id);
  hook record;
BEGIN
  IF current_setting('buketz.webhooks', true) = 'off' THEN
    RETURN NULL;
  END IF;
  FOR hook IN
    SELECT w.id, w.workspace_id, w.base_id, w.account_id FROM app.webhook w
     WHERE w.base_id = NEW.base_id AND w.paused_at IS NULL AND 'entry.commented' = ANY (w.events)
       AND (w.table_ids IS NULL OR t = ANY (w.table_ids))
     ORDER BY w.id FOR KEY SHARE OF w
  LOOP
    IF app.may_run_webhook(hook.account_id, hook.base_id) THEN
      INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
      SELECT e.id, hook.id, hook.workspace_id, 'entry.commented',
             app.base_webhook_payload(e.id, 'entry.commented', NEW.created_at, hook.base_id, t, NEW.entry_id,
                                      NEW.created_by, NEW.token_name,
                                      jsonb_build_object('comment', jsonb_build_object('id', NEW.id, 'body', NEW.body)))
        FROM (SELECT gen_random_uuid() AS id OFFSET 0) e;
    END IF;
    PERFORM app.call_webhook(hook.id, now());
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.raise_entry_comment_events() FROM PUBLIC;
CREATE TRIGGER base_comment_events AFTER INSERT ON app.base_comment
  FOR EACH ROW EXECUTE FUNCTION app.raise_entry_comment_events();

-- ------------------------------------------------------------------------------------- rules that call a webhook

-- As before (V202612241210), a rule of a base calls a webhook of its base.
CREATE OR REPLACE FUNCTION app.automation_fault(account uuid, place uuid, field text, action jsonb) RETURNS text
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
    SELECT 1 FROM app.webhook w WHERE w.id = (action ->> 'webhookId')::uuid
                                  AND COALESCE(w.project_id, w.base_id) = place) THEN
    RETURN 'webhook_unavailable';
  END IF;
  RETURN NULL;
END;
$$;

-- As before (V202612242001), a webhook also hears of an entry, whatever tables it is for.
CREATE OR REPLACE FUNCTION app.tell_of_automation(run uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  begun     CONSTANT app.automation_run := app.begun_automation_run(run);
  rule      app.automation;
  recipient uuid;
  hook      app.webhook;
  message   CONSTANT uuid := gen_random_uuid();
  cause     jsonb;
BEGIN
  SELECT r.* INTO rule FROM app.automation r WHERE r.id = begun.automation_id;
  IF begun.object_type = 'base_entry' AND rule.action ->> 'type' = 'notify' THEN
    IF rule.action ? 'fieldId' THEN
      recipient := (SELECT (e.doc ->> (rule.action ->> 'fieldId'))::uuid FROM app.base_entry e WHERE e.id = begun.object_id);
      IF recipient IS NULL THEN
        RETURN 'no_recipient';
      END IF;
    ELSE
      recipient := (rule.action ->> 'accountId')::uuid;
      IF NOT app.account_has_place_permission(recipient, rule.place_id, 'project.view') THEN
        RETURN 'recipient_unavailable';
      END IF;
    END IF;
    PERFORM app.queue_notification('automation',
      jsonb_build_object('baseEntryId', begun.object_id, 'recipientId', recipient));
  ELSIF rule.action ->> 'type' = 'notify' THEN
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
     WHERE w.id = (rule.action ->> 'webhookId')::uuid AND COALESCE(w.project_id, w.base_id) = rule.place_id
       FOR KEY SHARE;
    IF hook.id IS NULL OR hook.paused_at IS NOT NULL OR NOT app.may_run_webhook(hook.account_id, rule.place_id)
       OR begun.object_type = 'task' AND NOT EXISTS (
         SELECT 1 FROM app.task_project tp
          WHERE tp.task_id = begun.object_id AND tp.project_id = hook.project_id
            AND (tp.grants OR app.account_has_task_permission(hook.account_id, tp.task_id, 'project.view', NULL))) THEN
      RETURN 'webhook_paused';
    END IF;
    cause := jsonb_build_object('automation', jsonb_build_object('id', rule.id));
    INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
    VALUES (message, hook.id, hook.workspace_id, 'automation.triggered',
            CASE begun.object_type
              WHEN 'base_entry' THEN
                app.base_webhook_payload(message, 'automation.triggered', begun.happened_at, hook.base_id, rule.table_id,
                                         begun.object_id, rule.account_id, NULL, cause)
              ELSE
                app.webhook_payload(message, 'automation.triggered', begun.happened_at, hook.project_id, begun.object_id,
                                    rule.account_id, NULL, cause) END);
    PERFORM app.call_webhook(hook.id, now());
  ELSE
    RAISE EXCEPTION 'no run to tell of' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NULL;
END;
$$;

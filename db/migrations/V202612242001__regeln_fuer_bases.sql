-- Rules of a base: when something happens to an entry of a table, or the day in one of its fields comes, do one
-- thing. They are rows of app.automation and app.automation_run like those of a project and are carried out by
-- the same functions. What sets them off is in V202612242002.
--
-- The rules of a table in the trash rest, like all of a base that is archived or in the trash. One that names a
-- field that is away, or that cannot be used like this any more, is halted.

ALTER TABLE app.automation
  -- The table whose entries it is about. Without one it is a rule of a project.
  ADD COLUMN table_id           uuid,
  -- How the value of the entry has to be to trigger_value, once it was not before.
  ADD COLUMN trigger_comparison text CHECK (trigger_comparison IN ('eq', 'lt', 'lte', 'gt', 'gte')),
  ADD FOREIGN KEY (table_id, place_id, workspace_id)
    REFERENCES app.base_table_with_trash (id, base_id, workspace_id) ON DELETE CASCADE,
  DROP CONSTRAINT automation_trigger_type_check,
  -- entry.button_pressed: by hand, for one entry alone.
  ADD CONSTRAINT automation_trigger_type_check CHECK (trigger_type IN (
    'task.created', 'task.status_changed', 'task.field_changed', 'task.planned_reached', 'task.deadline_reached',
    'entry.created', 'entry.field_changed', 'entry.choice_changed', 'entry.date_reached', 'entry.button_pressed')),
  ADD CONSTRAINT automation_table_check CHECK ((table_id IS NOT NULL) = (trigger_type LIKE 'entry.%')),
  DROP CONSTRAINT automation_trigger_field_check,
  -- As in the history of a task, or the id of a field of the table.
  ADD CONSTRAINT automation_trigger_field_check CHECK (CASE WHEN trigger_type LIKE 'entry.%'
    THEN trigger_field ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    ELSE trigger_field ~ '^([a-z]+|customFields\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$' END),
  DROP CONSTRAINT automation_check1,
  ADD CONSTRAINT automation_field_named_check CHECK ((trigger_field IS NOT NULL) = (trigger_type IN (
    'task.field_changed', 'entry.field_changed', 'entry.choice_changed', 'entry.date_reached', 'entry.button_pressed'))),
  DROP CONSTRAINT automation_check2,
  ADD CONSTRAINT automation_value_check CHECK (trigger_value IS NULL OR trigger_type IN (
    'task.status_changed', 'task.field_changed', 'entry.field_changed', 'entry.choice_changed')),
  ADD CONSTRAINT automation_comparison_check CHECK (
    (trigger_comparison IS NOT NULL) = (table_id IS NOT NULL AND trigger_value IS NOT NULL));
CREATE INDEX automation_table_id_idx ON app.automation (table_id) WHERE table_id IS NOT NULL;
GRANT UPDATE (table_id, trigger_comparison) ON app.automation TO buketz_app;

DROP TRIGGER automation_version ON app.automation;
CREATE TRIGGER automation_version BEFORE UPDATE ON app.automation
  FOR EACH ROW WHEN ((OLD.account_id, OLD.table_id, OLD.trigger_type, OLD.trigger_field, OLD.trigger_comparison,
                      OLD.trigger_value, OLD.action, OLD.paused_at, OLD.pause_reason)
    IS DISTINCT FROM (NEW.account_id, NEW.table_id, NEW.trigger_type, NEW.trigger_field, NEW.trigger_comparison,
                      NEW.trigger_value, NEW.action, NEW.paused_at, NEW.pause_reason))
  EXECUTE FUNCTION app.count_version();

ALTER TABLE app.automation_run
  DROP CONSTRAINT automation_run_object_type_check,
  ADD CONSTRAINT automation_run_object_type_check CHECK (object_type IN ('task', 'base_entry'));

-- ------------------------------------------------------------------------------------- whether a rule can act

-- Whether the rule does nothing for now, see the same for a place.
CREATE FUNCTION app.is_automation_at_rest(rule app.automation) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_automation_at_rest(rule.place_id)
      OR EXISTS (SELECT 1 FROM app.base b WHERE b.id = rule.place_id AND b.archived_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM app.base_table_with_trash t WHERE t.id = rule.table_id AND t.deleted_at IS NOT NULL)
$$;

-- The type of a field as a rule of its table sees it, 'formula ' in front of that of kept results. NULL when no
-- rule can use it: it is away, or its value is not in the entry itself, as that of a lookup and of a formula that
-- is calculated while reading.
CREATE FUNCTION app.automation_field_type(t uuid, field uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN f.type = 'formula' THEN 'formula ' || app.base_formula_type(m.result)
              WHEN f.type NOT IN ('lookup', 'created_at', 'updated_at', 'created_by', 'updated_by') THEN f.type END
    FROM app.base_field f LEFT JOIN app.base_formula m ON m.field_id = f.id AND m.stored
   WHERE f.id = field AND f.table_id = t AND NOT f.lacks
$$;

-- As the one with the parts of a rule, also for a rule of a base.
CREATE FUNCTION app.automation_fault(rule app.automation) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  fault text;
BEGIN
  IF rule.table_id IS NULL THEN
    RETURN app.automation_fault(rule.account_id, rule.place_id, rule.trigger_field, rule.action);
  END IF;
  -- The account and what the action leads to.
  fault := app.automation_fault(rule.account_id, rule.place_id, NULL, rule.action);
  IF fault IS NOT NULL THEN
    RETURN fault;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        (rule.trigger_field, CASE
           WHEN rule.trigger_type = 'entry.choice_changed' THEN ARRAY['single_select', 'multi_select']
           WHEN rule.trigger_type = 'entry.date_reached' THEN ARRAY['date', 'formula date']
           WHEN rule.trigger_comparison <> 'eq' THEN ARRAY['number', 'date', 'formula number', 'formula date'] END),
        (CASE rule.action ->> 'type' WHEN 'set_field' THEN rule.action ->> 'fieldId' END,
           ARRAY['text', 'long_text', 'url', 'email', 'number', 'date', 'checkbox', 'single_select', 'multi_select',
                 'person']),
        (CASE rule.action ->> 'type' WHEN 'notify' THEN rule.action ->> 'fieldId' END, ARRAY['person'])) n (id, types)
     CROSS JOIN LATERAL (SELECT app.automation_field_type(rule.table_id, n.id::uuid) AS type) f
     WHERE n.id IS NOT NULL AND (f.type IS NULL OR f.type <> ALL (n.types))) THEN
    RETURN 'field_unavailable';
  END IF;
  RETURN NULL;
END;
$$;
-- The same for a rule that the acting account is about to save, given as the columns of its row.
CREATE FUNCTION app.own_automation_fault(rule jsonb) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.automation_fault(jsonb_populate_record(NULL::app.automation,
                                                    rule || jsonb_build_object('account_id', app.acting_account())))
$$;
REVOKE EXECUTE ON FUNCTION
  app.is_automation_at_rest(app.automation), app.automation_field_type(uuid, uuid), app.automation_fault(app.automation)
  FROM PUBLIC;

-- ------------------------------------------------------------------------------------- the worker

-- These as before, with the rule as a whole.

CREATE OR REPLACE FUNCTION app.check_automation(a uuid) RETURNS void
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
  ELSIF app.is_automation_at_rest(rule) THEN
    why := 'at_rest';
  ELSE
    why := app.automation_fault(rule);
    IF why IS NULL THEN
      RETURN;
    END IF;
    UPDATE app.automation SET paused_at = now(), pause_reason = why WHERE id = a;
  END IF;
  UPDATE app.automation_run SET status = 'canceled', reason = why, finished_at = now()
   WHERE automation_id = a AND status = 'waiting';
END;
$$;

CREATE OR REPLACE FUNCTION app.next_automation_run() RETURNS TABLE (run uuid, account uuid)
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
    IF rule.paused_at IS NOT NULL OR app.is_automation_at_rest(rule)
       OR app.automation_fault(rule) IS NOT NULL THEN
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

CREATE OR REPLACE FUNCTION app.tend_automations() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.check_automation(l.id)
     FROM (SELECT r.id FROM app.automation r
            WHERE r.paused_at IS NULL AND NOT app.is_automation_at_rest(r)
              AND app.automation_fault(r) IS NOT NULL
            ORDER BY r.id) l;
END;
$$;

-- day is the one of the occasion where the account is, or in the time zone of the base.
DROP FUNCTION app.begin_automation_run(uuid);
CREATE FUNCTION app.begin_automation_run(run uuid)
  RETURNS TABLE (action jsonb, object_id uuid, title text, place_id uuid, place_name text, table_id uuid, table_name text, day text)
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
     OR rule.paused_at IS NOT NULL OR app.is_automation_at_rest(rule)
     OR app.automation_fault(rule) IS NOT NULL THEN
    RETURN;
  END IF;
  SELECT w.* INTO pending FROM app.automation_run w WHERE w.id = run AND w.status = 'waiting' FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM set_config('buketz.automation', rule.id::text, true);
  IF pending.object_type = 'base_entry' THEN
    RETURN QUERY
    SELECT rule.action, e.id,
           COALESCE(app.base_entry_name(f.id, f.type, e.doc, f.conversion_id, e.converted) #>> '{}', ''),
           b.id, b.name, t.id, t.name,
           to_char(pending.happened_at AT TIME ZONE app.zone_or_default(b.time_zone), 'DD.MM.YYYY')
      FROM app.base_entry e
      JOIN app.base_table t ON t.id = e.table_id
      JOIN app.base b ON b.id = e.base_id
      LEFT JOIN LATERAL (
        SELECT n.id, n.type, n.conversion_id FROM app.base_field n WHERE n.table_id = t.id ORDER BY n.position, n.id LIMIT 1) f ON true
     WHERE e.id = pending.object_id AND e.table_id = rule.table_id;
  ELSE
    RETURN QUERY
    SELECT rule.action, t.id, t.title, p.id, p.name, NULL::uuid, NULL::text,
           to_char(pending.happened_at AT TIME ZONE app.zone_or_default(
             (SELECT z.time_zone FROM app.account_time_zone z WHERE z.account_id = rule.account_id)), 'DD.MM.YYYY')
      FROM app.task t
      JOIN app.task_project tp ON tp.task_id = t.id AND tp.project_id = rule.place_id
      JOIN app.project p ON p.id = tp.project_id
     WHERE t.id = pending.object_id AND t.deleted_at IS NULL
       AND (tp.grants OR app.account_has_task_permission(rule.account_id, t.id, 'project.view', NULL));
  END IF;
  IF NOT FOUND THEN
    UPDATE app.automation_run
       SET status = 'failed', attempts = attempts + 1, finished_at = now(),
           reason = CASE pending.object_type WHEN 'task' THEN 'task_unavailable' ELSE 'entry_unavailable' END
     WHERE id = run;
  END IF;
END;
$$;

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

CREATE OR REPLACE FUNCTION app.resume_automations() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place CONSTANT uuid := CASE WHEN TG_TABLE_NAME IN ('project', 'base') THEN to_jsonb(NEW) ->> 'id'
                              WHEN TG_TABLE_NAME = 'base_table_with_trash' THEN to_jsonb(NEW) ->> 'base_id'
                              ELSE to_jsonb(OLD) ->> 'place_id' END;
  -- Only those of this table.
  t     CONSTANT uuid := CASE TG_TABLE_NAME WHEN 'base_table_with_trash' THEN to_jsonb(NEW) ->> 'id' END;
BEGIN
  UPDATE app.automation SET active_since = now() WHERE place_id = place AND (t IS NULL OR table_id = t);
  UPDATE app.automation_run w SET status = 'canceled', reason = 'at_rest', finished_at = now()
    FROM app.automation r
   WHERE r.place_id = place AND (t IS NULL OR r.table_id = t) AND w.automation_id = r.id AND w.status = 'waiting';
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_automations AFTER UPDATE OF archived_at ON app.base
  FOR EACH ROW WHEN (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)
  EXECUTE FUNCTION app.resume_automations();
CREATE TRIGGER base_table_automations AFTER UPDATE OF deleted_at ON app.base_table_with_trash
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.resume_automations();

-- ------------------------------------------------------------------------------------- notifications

-- Tells one account something about an entry, unless it does not see it or muted it. Adds to the unread
-- notification about the entry or makes a new one, see app.add_notification. When a rule tells it of very many
-- entries, one that is there already counts the rest.
CREATE FUNCTION app.add_entry_notification(
  recipient uuid, what text, entry uuid, actor uuid, token uuid, happened_at timestamptz
) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seen boolean;
BEGIN
  PERFORM set_config('buketz.acting_account', recipient::text, true);
  seen := app.sees_base_entry(entry);
  PERFORM set_config('buketz.acting_account', '', true);
  IF NOT seen OR EXISTS (SELECT 1 FROM app.watch m
                          WHERE m.account_id = recipient AND m.base_entry_id = entry AND m.state = 'muted') THEN
    RETURN;
  END IF;
  IF what = 'automation' AND NOT EXISTS (
       SELECT 1 FROM app.notification n WHERE n.account_id = recipient AND n.base_entry_id = entry AND n.read_at IS NULL)
     AND (SELECT count(*) FROM app.notification n
           WHERE n.account_id = recipient AND n.base_entry_id IS NOT NULL AND n.read_at IS NULL
             AND n.event <> 'mention' AND n.created_at > happened_at - interval '10 minutes') >= 20 THEN
    entry := COALESCE((
      SELECT n.base_entry_id FROM app.notification n JOIN app.base_entry e ON e.id = n.base_entry_id
       WHERE n.account_id = recipient AND n.read_at IS NULL AND n.event <> 'mention'
         AND e.table_id = (SELECT o.table_id FROM app.base_entry o WHERE o.id = entry)
       ORDER BY n.created_at DESC LIMIT 1), entry);
  END IF;
  INSERT INTO app.notification AS n (account_id, event, events, base_entry_id,
                                     actor_id, actor_token_id, token_name, created_at)
  SELECT recipient, what, ARRAY[what], entry, actor, token,
         (SELECT a.name FROM app.api_token a WHERE a.id = token), happened_at
   WHERE NOT EXISTS (
     SELECT 1 FROM app.notification d
      WHERE d.account_id = recipient AND d.base_entry_id = entry AND d.created_at = happened_at AND d.event = what)
  ON CONFLICT (account_id, base_entry_id)
    WHERE base_entry_id IS NOT NULL AND read_at IS NULL AND event <> 'mention'
  DO UPDATE SET
    count = n.count + 1,
    events = CASE WHEN excluded.event = ANY (n.events) THEN n.events ELSE n.events || excluded.event END,
    event = CASE WHEN excluded.created_at >= n.created_at THEN excluded.event ELSE n.event END,
    actor_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_id ELSE n.actor_id END,
    actor_token_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_token_id
                          ELSE n.actor_token_id END,
    token_name = CASE WHEN excluded.created_at >= n.created_at THEN excluded.token_name ELSE n.token_name END,
    created_at = GREATEST(n.created_at, excluded.created_at);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.add_entry_notification(uuid, text, uuid, uuid, uuid, timestamptz) FROM PUBLIC;

-- As before, through the function above.
CREATE OR REPLACE FUNCTION app.deliver_entry_comment(happened jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor       CONSTANT uuid := (happened ->> 'accountId')::uuid;
  token       CONSTANT uuid := (happened ->> 'tokenId')::uuid;
  happened_at CONSTANT timestamptz := (happened ->> 'at')::timestamptz;
  written     app.base_comment;
  candidates  uuid[];
  recipient   uuid;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM app.base_entry e WHERE e.id = (happened ->> 'baseEntryId')::uuid FOR KEY SHARE;
  SELECT c.* INTO written FROM app.base_comment c
   WHERE c.id = (happened ->> 'commentId')::uuid AND c.entry_id = (happened ->> 'baseEntryId')::uuid
     AND c.deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  candidates := ARRAY(SELECT app.entry_comment_audience(written));
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (candidates || actor) ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM app.api_token a WHERE a.id = token FOR KEY SHARE;

  FOR recipient IN
    SELECT u.id FROM app.auth_user u
     WHERE u.id = ANY (candidates) AND u.locked_at IS NULL AND u.deleted_at IS NULL
       AND (u.id <> actor OR token IS NOT NULL)
       AND EXISTS (SELECT 1 FROM app.auth_user a WHERE a.id = actor)
       -- Whoever is mentioned in the comment knows already.
       AND NOT EXISTS (SELECT 1 FROM app.notification n
                        WHERE n.base_comment_id = written.id AND n.account_id = u.id)
     ORDER BY u.id
  LOOP
    PERFORM app.add_entry_notification(recipient, 'comment', written.entry_id, actor, token, happened_at);
  END LOOP;
END;
$$;

-- The same for the notification of a rule: its recipient, also the account of the rule itself.
CREATE FUNCTION app.deliver_entry_automation(happened jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  entry     CONSTANT uuid := (happened ->> 'baseEntryId')::uuid;
  actor     CONSTANT uuid := (happened ->> 'accountId')::uuid;
  recipient CONSTANT uuid := (happened ->> 'recipientId')::uuid;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM app.base_entry e WHERE e.id = entry FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM 1 FROM app.auth_user u WHERE u.id IN (recipient, actor) ORDER BY u.id FOR KEY SHARE;
  IF EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = recipient AND u.locked_at IS NULL AND u.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = actor) THEN
    PERFORM app.add_entry_notification(recipient, 'automation', entry, actor, NULL, (happened ->> 'at')::timestamptz);
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------------- before a deletion

-- As before, with the number of rules that rest with the table, or that name the field or a formula that reads
-- it. Only of bases that the account manages: nobody else learns that there are rules.
CREATE OR REPLACE FUNCTION app.base_deletion_effect(t uuid, field uuid, entries uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  -- The fields that go themselves.
  going uuid[];
  linking uuid[];
  readers uuid[];
  found integer;
  links integer;
  comments integer := 0;
BEGIN
  IF app.has_place_permission((SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t),
                              CASE WHEN entries IS NULL THEN 'project.manage' ELSE 'project.edit' END) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  IF entries IS NOT NULL THEN
    going := '{}';
    entries := ARRAY(SELECT b.id FROM app.base_entry b WHERE b.table_id = t AND b.id = ANY (entries));
    found := cardinality(entries);
    comments := (SELECT count(*) FROM app.base_comment c WHERE c.entry_id = ANY (entries) AND c.deleted_at IS NULL);
    SELECT count(DISTINCT (LEAST(l.entry_id, l.other_id), GREATEST(l.entry_id, l.other_id), k.field_id)),
           array_agg(DISTINCT l.other_field_id) FILTER (WHERE l.other_id <> ALL (entries) AND l.other_field_id IS NOT NULL)
      INTO links, linking
      FROM app.base_links_at(entries) l JOIN app.base_link k ON k.field_id = COALESCE(l.field_id, l.other_field_id)
                                                             OR k.target_field_id = l.field_id
     WHERE NOT l.other_gone;
  ELSE
    going := ARRAY(SELECT f.id FROM app.base_field f WHERE f.table_id = t AND (field IS NULL OR f.id = field)
                   UNION SELECT f.id FROM app.base_field f WHERE f.id = app.other_base_side(field));
    IF field IS NULL THEN
      found := (SELECT count(*) FROM app.base_entry b WHERE b.table_id = t);
      comments := (SELECT count(*) FROM app.base_entry b JOIN app.base_comment c ON c.entry_id = b.id
                    WHERE b.table_id = t AND c.deleted_at IS NULL);
    ELSE
      found := (SELECT count(*) FROM app.base_entry b
                 WHERE b.table_id = t AND b.doc ? field::text
                   AND NOT EXISTS (SELECT 1 FROM app.base_field f WHERE f.id = field AND f.type = 'formula'))
        + (SELECT count(DISTINCT CASE k.field_id WHEN field THEN l.entry_id ELSE l.target_entry_id END)
             FROM app.base_link k JOIN app.base_entry_link l ON l.field_id = k.field_id
            WHERE field IN (k.field_id, k.target_field_id))
        + (SELECT count(DISTINCT b.id) FROM app.base_entry_file r JOIN app.base_entry b ON b.id = r.entry_id
            WHERE r.field_id = field);
    END IF;
    links := (SELECT count(*) FROM app.base_link k JOIN app.base_entry_link l ON l.field_id = k.field_id
               WHERE l.target_entry_id IS NOT NULL
                 AND CASE WHEN field IS NULL THEN t IN (k.table_id, k.target_table_id)
                          ELSE field IN (k.field_id, k.target_field_id) END);
    linking := CASE WHEN field IS NULL THEN ARRAY(
      SELECT CASE k.table_id WHEN t THEN k.target_field_id ELSE k.field_id END FROM app.base_link k
       WHERE t IN (k.table_id, k.target_table_id) AND k.table_id IS DISTINCT FROM k.target_table_id
         AND (k.table_id <> t OR k.target_field_id IS NOT NULL)) ELSE '{}' END;
  END IF;
  linking := COALESCE(linking, '{}');
  readers := ARRAY(
    WITH RECURSIVE reader (id) AS (
      SELECT unnest(going || linking)
      UNION
      SELECT n.id FROM reader d CROSS JOIN LATERAL (
        SELECT u.field_id AS id FROM app.base_formula_use u WHERE u.used_field_id = d.id
        UNION ALL
        SELECT k.field_id FROM app.base_lookup k WHERE k.target_field_id = d.id
        UNION ALL
        SELECT f.id FROM app.base_field f WHERE f.link_field_id = d.id) n)
    SELECT f.id FROM reader r JOIN app.base_field f ON f.id = r.id
     WHERE NOT f.lacks AND f.id <> ALL (going || linking));
  RETURN jsonb_build_object(
    'entries', found, 'links', links, 'comments', comments, 'fields', to_jsonb(linking), 'readers', to_jsonb(readers),
    'going', to_jsonb(going),
    'rules', (SELECT count(*) FROM app.automation r
               WHERE entries IS NULL AND app.has_place_permission(r.place_id, 'project.manage')
                 AND CASE WHEN field IS NULL THEN r.table_id = t
                          ELSE r.table_id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (going || readers))
                           AND (r.trigger_field = ANY ((going || readers)::text[])
                             OR r.action ->> 'fieldId' = ANY ((going || readers)::text[])) END),
    'views', (SELECT COALESCE(jsonb_agg(v.id), '[]') FROM app.base_view v
               WHERE entries IS NULL
                 AND (field IS NULL AND v.table_id = t
                   OR field IS NOT NULL AND v.table_id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (going))
                      AND EXISTS (SELECT 1 FROM unnest(going) g (id) WHERE strpos(v.options::text, g.id::text) > 0))));
END;
$$;

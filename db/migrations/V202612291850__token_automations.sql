-- Webhooks and rules through a token. Both go on after the token that set them up has ended, so it needs a right of its
-- own for them, off unless somebody turns it on. Its level and its restriction count as for everything else.
--
-- Both keep the token. A webhook tells no more than the token could read, and a rule touches no task that the token
-- does not reach. For that its restriction counts on, whether it is still valid or not.

-- They run for a person, so the token of an agent of a workspace has no such right. A connection of an assistant does
-- not reach them.
ALTER TABLE app.api_token
  ADD COLUMN can_automate boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT api_token_automate_check
    CHECK (NOT can_automate OR client_id IS NULL AND follows_agent IS NULL);
GRANT UPDATE (can_automate) ON app.api_token TO buketz_app;

DROP FUNCTION app.find_api_token(text);
CREATE FUNCTION app.find_api_token(hash text)
  RETURNS TABLE (user_id uuid, token_id uuid, read_only boolean, can_delete boolean, can_export boolean,
                 can_import boolean, can_automate boolean, request_limit integer, change_limit integer,
                 concurrency_limit integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.user_id, t.id, t.read_only, t.can_delete, t.can_export, t.can_import, t.can_automate,
         t.request_limit, t.change_limit, t.concurrency_limit
    FROM app.api_token t
    JOIN app.auth_user u ON u.id = t.user_id
   WHERE t.token_hash = hash AND app.token_is_live(t.revoked_at, t.expires_at) AND u.locked_at IS NULL
$$;

-- As before, and for the new right.
DROP TRIGGER api_token_version ON app.api_token;
CREATE TRIGGER api_token_version BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.label, OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal,
     OLD.projects_level, OLD.knowledge_level, OLD.bases_level, OLD.can_delete, OLD.can_export, OLD.can_import,
     OLD.can_automate, OLD.request_limit, OLD.change_limit, OLD.concurrency_limit, OLD.expires_at)
    IS DISTINCT FROM (NEW.label, NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
     NEW.projects_level, NEW.knowledge_level, NEW.bases_level, NEW.can_delete, NEW.can_export, NEW.can_import,
     NEW.can_automate, NEW.request_limit, NEW.change_limit, NEW.concurrency_limit, NEW.expires_at)
  )
  EXECUTE FUNCTION app.count_version();

DROP TRIGGER api_token_restriction_immutable ON app.api_token;
CREATE TRIGGER api_token_restriction_immutable BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal,
     OLD.projects_level, OLD.knowledge_level, OLD.bases_level, OLD.can_delete, OLD.can_export, OLD.can_import,
     OLD.can_automate, OLD.request_limit, OLD.change_limit, OLD.concurrency_limit)
    IS DISTINCT FROM (NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
     NEW.projects_level, NEW.knowledge_level, NEW.bases_level, NEW.can_delete, NEW.can_export, NEW.can_import,
     NEW.can_automate, NEW.request_limit, NEW.change_limit, NEW.concurrency_limit)
  )
  EXECUTE FUNCTION app.api_token_keep_restriction();

-- As before, and granted for a right that a token has only when somebody turned it on.
CREATE OR REPLACE FUNCTION app.audit_token_state(t app.api_token, places uuid[]) RETURNS jsonb
  LANGUAGE sql STABLE
AS $$
  SELECT jsonb_build_object('readOnly', t.read_only, 'places', to_jsonb(places))
    || CASE WHEN t.client_id IS NULL THEN '{}' ELSE jsonb_build_object('assistant', t.client_id) END
    || CASE WHEN t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage' THEN '{}'
            ELSE jsonb_build_object('levels', jsonb_build_object(
              'projects', t.projects_level, 'knowledge', t.knowledge_level, 'bases', t.bases_level)) END
    || CASE WHEN t.can_export AND (t.read_only OR (t.can_delete AND t.can_import)) THEN '{}'
            ELSE jsonb_build_object('withheld', to_jsonb(ARRAY(
              SELECT r.name FROM (VALUES ('delete', t.can_delete OR t.read_only), ('export', t.can_export),
                                         ('import', t.can_import OR t.read_only)) r (name, held)
               WHERE NOT r.held))) END
    || CASE WHEN t.can_automate THEN jsonb_build_object('granted', jsonb_build_array('automate')) ELSE '{}' END
    || CASE WHEN t.expires_at IS NULL THEN '{}' ELSE jsonb_build_object('expiresAt', t.expires_at) END
$$;

DROP TRIGGER api_token_audit_scope ON app.api_token;
CREATE TRIGGER api_token_audit_scope AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    app.acting_account() IS NOT NULL AND NEW.revoked_at IS NULL
    AND (OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.projects_level, OLD.knowledge_level, OLD.bases_level,
         OLD.can_delete, OLD.can_export, OLD.can_import, OLD.can_automate, OLD.expires_at)
        IS DISTINCT FROM (NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.projects_level, NEW.knowledge_level,
         NEW.bases_level, NEW.can_delete, NEW.can_export, NEW.can_import, NEW.can_automate, NEW.expires_at)
  )
  EXECUTE FUNCTION app.audit_token_scope();

-- ------------------------------------------------------------------------------------- who may manage them

-- Whether the actor may have to do with webhooks and change rules at all, besides what it may in their place.
CREATE FUNCTION app.acting_token_may_automate() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
     WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
       AND app.token_is_live(t.revoked_at, t.expires_at) AND t.can_automate)
$$;

-- The level is asked with the permission.
ALTER POLICY webhook_select ON app.webhook
  USING ((SELECT app.acting_token_may_automate())
         AND COALESCE(project_id, base_id) IN (SELECT app.places_with_permission('project.manage')));
ALTER POLICY webhook_insert ON app.webhook
  WITH CHECK (app.acting_token_may_automate() AND account_id = app.acting_account()
              AND app.has_place_permission(COALESCE(project_id, base_id), 'project.manage'));
ALTER POLICY webhook_update ON app.webhook
  USING (app.acting_token_may_automate() AND app.has_place_permission(COALESCE(project_id, base_id), 'project.manage'))
  WITH CHECK (app.acting_token_may_automate() AND account_id = app.acting_account()
              AND app.has_place_permission(COALESCE(project_id, base_id), 'project.manage'));
ALTER POLICY webhook_delete ON app.webhook
  USING (app.acting_token_may_automate() AND app.has_place_permission(COALESCE(project_id, base_id), 'project.manage'));

-- Reading rules needs no right of the token.
ALTER POLICY automation_insert ON app.automation
  WITH CHECK (app.acting_token_may_automate() AND account_id = app.acting_account()
              AND app.has_place_permission(place_id, 'project.manage'));
ALTER POLICY automation_update ON app.automation
  USING (app.acting_token_may_automate() AND app.has_place_permission(place_id, 'project.manage'))
  WITH CHECK (app.acting_token_may_automate() AND account_id = app.acting_account()
              AND app.has_place_permission(place_id, 'project.manage'));
ALTER POLICY automation_delete ON app.automation
  USING (app.acting_token_may_automate() AND app.has_place_permission(place_id, 'project.manage'));
ALTER POLICY automation_run_cancel ON app.automation_run
  USING (app.acting_token_may_automate() AND status = 'waiting' AND automation_id IN (SELECT r.id FROM app.automation r));

-- ------------------------------------------------------------------------------------- the token it comes from

-- Of the account that it runs for: the token with which that one created it or changed it last, NULL when it did so in
-- person. token_name is that of the agent. A token is deleted with its account or with the only workspaces that it is
-- restricted to. What it set up goes with it, as nothing would restrict it any more.
ALTER TABLE app.webhook
  ADD COLUMN token_id   uuid REFERENCES app.api_token (id) ON DELETE CASCADE,
  ADD COLUMN token_name text;
ALTER TABLE app.automation
  ADD COLUMN token_id   uuid REFERENCES app.api_token (id) ON DELETE CASCADE,
  ADD COLUMN token_name text;
CREATE INDEX webhook_token_id_idx ON app.webhook (token_id) WHERE token_id IS NOT NULL;
CREATE INDEX automation_token_id_idx ON app.automation (token_id) WHERE token_id IS NOT NULL;

-- For whom and what one of either is there, apart from whether it is paused.
CREATE FUNCTION app.unattended_purpose(its jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT jsonb_build_array(
    its -> 'account_id', its -> 'url', its -> 'events', its -> 'table_ids', its -> 'secret',
    its -> 'table_id', its -> 'trigger_type', its -> 'trigger_field', its -> 'trigger_comparison', its -> 'trigger_value',
    its -> 'action')
$$;

-- Decided here, so that no way to write one leaves it out. Whoever only pauses and resumes what an own token has set up
-- leaves it to the token and within its restriction.
CREATE FUNCTION app.note_unattended_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL THEN
    NEW.token_id := app.acting_token();
    NEW.token_name := (SELECT t.name FROM app.api_token t WHERE t.id = NEW.token_id);
  ELSIF TG_OP = 'UPDATE' AND app.unattended_purpose(to_jsonb(OLD)) = app.unattended_purpose(to_jsonb(NEW)) THEN
    NEW.token_id := OLD.token_id;
    NEW.token_name := OLD.token_name;
  ELSE
    NEW.token_id := NULL;
    NEW.token_name := NULL;
  END IF;
  RETURN NEW;
END;
$$;
-- Not for what functions of the database do to them. By its name before the trigger that counts the version.
CREATE TRIGGER webhook_token BEFORE INSERT OR UPDATE ON app.webhook
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.note_unattended_token();
CREATE TRIGGER automation_token BEFORE INSERT OR UPDATE ON app.automation
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.note_unattended_token();

-- As before, and for the token.
DROP TRIGGER webhook_version ON app.webhook;
CREATE TRIGGER webhook_version BEFORE UPDATE ON app.webhook
  FOR EACH ROW WHEN ((OLD.account_id, OLD.token_id, OLD.url, OLD.events, OLD.table_ids, OLD.secret, OLD.paused_at,
                      OLD.pause_reason)
    IS DISTINCT FROM (NEW.account_id, NEW.token_id, NEW.url, NEW.events, NEW.table_ids, NEW.secret, NEW.paused_at,
                      NEW.pause_reason))
  EXECUTE FUNCTION app.count_version();
DROP TRIGGER automation_version ON app.automation;
CREATE TRIGGER automation_version BEFORE UPDATE ON app.automation
  FOR EACH ROW WHEN ((OLD.account_id, OLD.token_id, OLD.table_id, OLD.trigger_type, OLD.trigger_field,
                      OLD.trigger_comparison, OLD.trigger_value, OLD.action, OLD.paused_at, OLD.pause_reason)
    IS DISTINCT FROM (NEW.account_id, NEW.token_id, NEW.table_id, NEW.trigger_type, NEW.trigger_field,
                      NEW.trigger_comparison, NEW.trigger_value, NEW.action, NEW.paused_at, NEW.pause_reason))
  EXECUTE FUNCTION app.count_version();

-- As before, and for webhooks and rules.
CREATE OR REPLACE FUNCTION app.rename_token_copies() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.task SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.task_comment SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.task_history SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.task_version SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.task_claim SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.base_history_line SET token_name = NEW.name WHERE created_by_token = NEW.id;
  UPDATE app.automation_run SET pressed_token_name = NEW.name WHERE pressed_token_id = NEW.id;
  UPDATE app.webhook SET token_name = NEW.name WHERE token_id = NEW.id;
  UPDATE app.automation SET token_name = NEW.name WHERE token_id = NEW.id;
  RETURN NULL;
END;
$$;

-- What a token of the acting account set up and what is still there, for the person who is about to end it. Only where
-- the account manages the place, also one in the trash, with which it would come back.
CREATE FUNCTION app.unattended_of_token(of_token uuid)
  RETURNS TABLE (kind text, id uuid, place_id uuid, place_kind text, place_name text, workspace_id uuid,
                 in_trash boolean, is_active boolean, url text, trigger_type text, action_type text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.kind, u.id, pl.id, pl.kind, COALESCE(p.name, b.name), pl.workspace_id, app.is_place_trashed(pl.id),
         u.paused_at IS NULL, u.url, u.trigger_type, u.action_type
    FROM (SELECT 'webhook' AS kind, w.id, COALESCE(w.project_id, w.base_id) AS place_id, w.paused_at, w.created_at, w.url,
                 NULL AS trigger_type, NULL AS action_type
            FROM app.webhook w WHERE w.token_id = of_token
          UNION ALL
          SELECT 'automation', r.id, r.place_id, r.paused_at, r.created_at, NULL, r.trigger_type, r.action ->> 'type'
            FROM app.automation r WHERE r.token_id = of_token) u
    JOIN app.place pl ON pl.id = u.place_id
    LEFT JOIN app.project p ON p.id = pl.id
    LEFT JOIN app.base b ON b.id = pl.id
   WHERE app.acting_token() IS NULL
     AND EXISTS (SELECT 1 FROM app.api_token t WHERE t.id = of_token AND t.user_id = app.acting_account())
     AND app.has_place_permission_with_trash(pl.id, 'project.manage')
   ORDER BY lower(COALESCE(p.name, b.name)), pl.id, u.kind DESC, u.created_at, u.id
$$;

-- ------------------------------------------------------------------------------------- what they reach

-- Whether the place lies within the restriction of the token and in an area that it has access to. For what the token
-- left behind, so without asking whether it is still valid. Always without a token.
CREATE FUNCTION app.token_spans(token uuid, p uuid) RETURNS boolean
  LANGUAGE sql STABLE
AS $$
  SELECT token IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t JOIN app.place pl ON pl.id = p
     WHERE t.id = token
       AND (t.workspace_ids IS NULL OR pl.workspace_id = ANY (t.workspace_ids) OR pl.id = ANY (t.project_ids))
       AND NOT (t.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL))
       AND app.token_level(t, pl.kind) <> 'none')
$$;

-- Whether the account sees the task in a project within the restriction of the token.
CREATE FUNCTION app.unattended_sees_task(account uuid, token uuid, t uuid) RETURNS boolean
  LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.task_project tp
     WHERE tp.task_id = t AND tp.grants AND app.token_spans(token, tp.project_id)
       AND app.account_has_place_permission(account, tp.project_id, 'project.view'))
$$;

-- For the worker before it sends, as the account of the webhook.
CREATE FUNCTION app.webhook_sees_task(w uuid, t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.webhook h
     WHERE h.id = w AND h.account_id = app.acting_account() AND app.unattended_sees_task(h.account_id, h.token_id, t))
$$;

-- As before, within the restriction of the token.
CREATE FUNCTION app.webhook_shows(account uuid, token uuid, project uuid, field text, value jsonb, only_in uuid)
  RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF only_in <> project THEN
    RETURN false;
  ELSIF field IN ('created', 'deleted', 'restored', 'title', 'description', 'status', 'type', 'priority',
                  'milestone', 'labels', 'assignee', 'agent', 'planned', 'deadline',
                  'claim') THEN
    RETURN true;
  ELSIF field = 'attachments' THEN
    -- Not app.file_is_withheld, which lets whoever uploaded the file pass.
    RETURN only_in IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.file f WHERE f.id = (value ->> 'file')::uuid AND f.only_for IS NOT NULL);
  ELSIF field LIKE 'customFields.%' THEN
    RETURN EXISTS (
      SELECT 1 FROM app.field_definition d
       WHERE d.id = substr(field, 14)::uuid
         AND (d.project_id IS NULL OR app.token_spans(token, d.project_id)
           AND app.account_has_place_permission(account, d.project_id, 'project.view')));
  ELSIF field IN ('blockedBy', 'blocks', 'parent', 'subtasks') THEN
    RETURN EXISTS (
      SELECT 1 FROM app.task t
       WHERE t.id = (value #>> '{}')::uuid AND t.deleted_at IS NULL
         AND app.unattended_sees_task(account, token, t.id));
  ELSIF field IN ('section', 'position') THEN
    RETURN value ->> 'project' = project::text;
  ELSIF field = 'projects' THEN
    RETURN value #>> '{}' = project::text;
  END IF;
  RETURN false;
END;
$$;

-- These two as before (V202612241058), within the restriction of the token.
CREATE OR REPLACE FUNCTION app.raise_task_events() RETURNS trigger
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
    SELECT w.id, w.workspace_id, w.project_id, w.account_id, w.token_id, w.events FROM app.webhook w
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
         AND app.webhook_shows(hook.account_id, hook.token_id, hook.project_id, a.field,
                               COALESCE(a.new_value, a.old_value), a.project_id)
    ), happened AS MATERIALIZED (
      SELECT gen_random_uuid() AS id, e.event, e.task_id, e.created_by, e.token_name, e.created_at,
             min(e.seq) AS first,
             COALESCE(jsonb_agg(jsonb_build_object(
                        'field', e.field, 'oldValue', e.old_value, 'newValue', e.new_value) ORDER BY e.seq)
                      FILTER (WHERE e.field NOT IN ('created', 'deleted', 'restored')), '[]') AS changes
        FROM entry e
       WHERE EXISTS (SELECT 1 FROM app.task_project tp
                      WHERE tp.task_id = e.task_id AND tp.project_id = hook.project_id
                        AND (tp.grants OR app.unattended_sees_task(hook.account_id, hook.token_id, e.task_id)))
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

CREATE OR REPLACE FUNCTION app.raise_comment_events() RETURNS trigger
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
       AND w.project_id IN (SELECT tp.project_id FROM app.task_project tp
                             WHERE tp.task_id = NEW.task_id
                               AND (tp.grants OR app.unattended_sees_task(w.account_id, w.token_id, tp.task_id)))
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

DROP FUNCTION app.webhook_shows(uuid, uuid, text, jsonb, uuid);

-- As before (V202612242006), within the restriction of the token.
DROP FUNCTION app.seen_in_entry_events(uuid, uuid, jsonb);
CREATE FUNCTION app.seen_in_entry_events(account uuid, of_token uuid, ws uuid, changes jsonb) RETURNS uuid[]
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
       AND e.base_id IN (SELECT app.places_with_permission('project.view')) AND app.token_spans(of_token, e.base_id)
    UNION ALL
    SELECT t.id FROM (VALUES ('task'), ('project'), ('page')) k (kind)
     CROSS JOIN LATERAL app.base_link_targets(ws, k.kind, ARRAY(
       SELECT i::uuid FROM jsonb_array_elements_text(named -> k.kind) i)) t
     WHERE named ? k.kind AND t.visible
       AND CASE k.kind
             WHEN 'task' THEN app.unattended_sees_task(account, of_token, t.id)
             WHEN 'page' THEN app.token_spans(of_token, (SELECT p.place_id FROM app.page p WHERE p.id = t.id))
             ELSE app.token_spans(of_token, t.id) END
    UNION ALL
    SELECT f.id FROM app.entry_file_states(ARRAY(
      SELECT i::uuid FROM jsonb_array_elements_text(named -> 'file') i)) f
     WHERE f.state = 'shown' AND app.token_spans(of_token, (SELECT x.place_id FROM app.file x WHERE x.id = f.id)));
  PERFORM set_config('buketz.acting_account', actor, true), set_config('buketz.acting_token', token, true);
  RETURN seen;
END;
$$;

-- Which of the links and files lie in an area that the token has no access to. For it there is nothing, so not even
-- their number is told.
CREATE FUNCTION app.left_out_of_entry_events(token uuid, changes jsonb) RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ARRAY(
    SELECT n.id
      FROM (SELECT DISTINCT c.one ->> 'kind' AS kind, i.id::uuid AS id
              FROM jsonb_array_elements(changes) c (one)
             CROSS JOIN LATERAL jsonb_array_elements_text((c.one -> 'added') || (c.one -> 'removed')) i (id)
             WHERE c.one ? 'kind') n
      JOIN app.api_token t ON t.id = token
      JOIN app.place pl ON pl.id = CASE n.kind
             WHEN 'entry' THEN (SELECT e.base_id FROM app.base_entry_with_trash e WHERE e.id = n.id)
             WHEN 'task' THEN (SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = n.id LIMIT 1)
             WHEN 'page' THEN (SELECT p.place_id FROM app.page p WHERE p.id = n.id)
             WHEN 'file' THEN (SELECT f.place_id FROM app.file f WHERE f.id = n.id)
             ELSE n.id END
     WHERE app.token_level(t, pl.kind) = 'none')
$$;

-- As before, without those that are left out.
DROP FUNCTION app.shown_entry_changes(jsonb, uuid[]);
CREATE FUNCTION app.shown_entry_changes(changes jsonb, seen uuid[], left_out uuid[]) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(CASE WHEN c.one ? 'kind' THEN jsonb_build_object(
           'field', c.one -> 'field', 'added', a.ids, 'removed', r.ids,
           'hidden', jsonb_build_object('added', a.hidden, 'removed', r.hidden))
           ELSE c.one END ORDER BY c.n), '[]')
    FROM jsonb_array_elements(changes) WITH ORDINALITY c (one, n)
   CROSS JOIN LATERAL (SELECT COALESCE(jsonb_agg(i.id) FILTER (WHERE i.id::uuid = ANY (seen)), '[]') AS ids,
                              count(*) FILTER (WHERE i.id::uuid <> ALL (seen || left_out)) AS hidden
                         FROM jsonb_array_elements_text(c.one -> 'added') i (id)) a
   CROSS JOIN LATERAL (SELECT COALESCE(jsonb_agg(i.id) FILTER (WHERE i.id::uuid = ANY (seen)), '[]') AS ids,
                              count(*) FILTER (WHERE i.id::uuid <> ALL (seen || left_out)) AS hidden
                         FROM jsonb_array_elements_text(c.one -> 'removed') i (id)) r
$$;

-- As before, within the restriction of the token.
CREATE OR REPLACE FUNCTION app.raise_entry_events() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  happened CONSTANT app.entry_event[] := app.take_entry_events();
  hook     record;
  named    jsonb;
  seen     uuid[];
  left_out uuid[];
BEGIN
  PERFORM set_config('buketz.entry_events', '', true);
  FOR hook IN
    SELECT w.id, w.workspace_id, w.base_id, w.account_id, w.token_id, w.events, w.table_ids FROM app.webhook w
     WHERE w.paused_at IS NULL AND EXISTS (
       SELECT 1 FROM unnest(happened) e WHERE e.base_id = w.base_id AND e.type = ANY (w.events)
                                        AND (w.table_ids IS NULL OR e.table_id = ANY (w.table_ids)))
     ORDER BY w.id FOR KEY SHARE OF w
  LOOP
    IF app.may_run_webhook(hook.account_id, hook.base_id) THEN
      named := (
        SELECT jsonb_agg(c.one) FROM unnest(happened) e CROSS JOIN LATERAL jsonb_array_elements(e.changes) c (one)
         WHERE e.base_id = hook.base_id AND c.one ? 'kind');
      seen := app.seen_in_entry_events(hook.account_id, hook.token_id, hook.workspace_id, named);
      left_out := app.left_out_of_entry_events(hook.token_id, named);
      INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
      SELECT e.id, hook.id, hook.workspace_id, e.type,
             app.base_webhook_payload(e.id, e.type, e.happened_at, hook.base_id, e.table_id, e.entry_id, e.account_id,
                                      e.token_name, jsonb_build_object(
               'automation', CASE WHEN e.automation_id IS NOT NULL THEN jsonb_build_object('id', e.automation_id) END,
               'changes', CASE WHEN e.changes @? '$[*].kind' THEN app.shown_entry_changes(e.changes, seen, left_out)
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

-- These two as before (V202612241210). A rule from a token has nothing to do with a task that the token does not reach.
CREATE OR REPLACE FUNCTION app.due_automations(moment timestamptz, tasks uuid[])
  RETURNS TABLE (automation_id uuid, workspace_id uuid, task_id uuid, occasion text, reached timestamptz)
  LANGUAGE sql STABLE AS $$
  WITH rule AS MATERIALIZED (
    SELECT r.id, r.workspace_id, r.place_id, r.account_id, r.token_id, r.trigger_type,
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
     AND (d.grants OR app.unattended_sees_task(d.account_id, d.token_id, d.task))
$$;

CREATE OR REPLACE FUNCTION app.raise_automations() RETURNS trigger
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
       AND (tp.grants OR app.unattended_sees_task(r.account_id, r.token_id, a.task_id))
     ORDER BY a.seq, r.id;
  END IF;
  RETURN NULL;
END;
$$;

-- As before (V202612242001), within the restriction of the token.
CREATE OR REPLACE FUNCTION app.begin_automation_run(run uuid)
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
       AND (tp.grants OR app.unattended_sees_task(rule.account_id, rule.token_id, t.id));
  END IF;
  IF NOT FOUND THEN
    UPDATE app.automation_run
       SET status = 'failed', attempts = attempts + 1, finished_at = now(),
           reason = CASE pending.object_type WHEN 'task' THEN 'task_unavailable' ELSE 'entry_unavailable' END
     WHERE id = run;
  END IF;
END;
$$;

-- As before (V202612242005), within the restriction of the token of the webhook.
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
            AND (tp.grants OR app.unattended_sees_task(hook.account_id, hook.token_id, tp.task_id))) THEN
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

REVOKE EXECUTE ON FUNCTION
  app.unattended_purpose(jsonb), app.note_unattended_token(), app.token_spans(uuid, uuid),
  app.unattended_sees_task(uuid, uuid, uuid), app.webhook_shows(uuid, uuid, uuid, text, jsonb, uuid),
  app.seen_in_entry_events(uuid, uuid, uuid, jsonb), app.left_out_of_entry_events(uuid, jsonb),
  app.shown_entry_changes(jsonb, uuid[], uuid[]) FROM PUBLIC;

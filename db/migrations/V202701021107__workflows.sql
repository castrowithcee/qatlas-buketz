-- Workflows. A rule becomes a workflow of two steps and keeps its row in app.automation with its id, which buttons,
-- histories and the log name. The form of a workflow is that of src/lib/workflows/schema.ts.
--
-- What a rule was made of follows from the published workflow from now on, in generated columns with the former names:
-- whatever sets rules off and carries them out goes on as it did. What is being changed is in draft and does nothing.

-- ------------------------------------------------------------------------------------- the rules that there are

ALTER TABLE app.automation
  -- '' for none: it is then called after what it does, in the language of whoever reads it.
  ADD COLUMN name text NOT NULL DEFAULT '' CHECK (char_length(name) <= 200),
  ADD COLUMN published jsonb,
  ADD COLUMN published_number integer CHECK (published_number > 0),
  -- NULL where nobody knows any more.
  ADD COLUMN published_at timestamptz,
  ADD COLUMN published_by uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN published_by_token uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN published_token_name text,
  -- NULL as long as it is no other than published.
  ADD COLUMN draft jsonb,
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN deleted_by_token uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN deleted_token_name text;

-- As workflowOfRule in src/lib/automations/as-workflow.ts.
UPDATE app.automation a
   SET published_number = 1, published_by = a.account_id,
       published_by_token = a.token_id, published_token_name = a.token_name,
       published_at = CASE WHEN a.version = 1 THEN a.created_at END,
       published = jsonb_build_object(
         'version', 1,
         'steps', jsonb_build_array(
           jsonb_build_object('id', 'trigger', 'type', a.trigger_type, 'settings',
             CASE WHEN a.table_id IS NULL THEN '{}' ELSE jsonb_build_object('tableId', a.table_id) END
             || CASE WHEN a.trigger_field IS NULL THEN '{}'
                     ELSE jsonb_build_object(CASE WHEN a.table_id IS NULL THEN 'field' ELSE 'fieldId' END, a.trigger_field) END
             || CASE WHEN a.trigger_comparison IS NULL OR a.trigger_type <> 'entry.field_changed' THEN '{}'
                     ELSE jsonb_build_object('comparison', a.trigger_comparison) END
             || CASE WHEN a.trigger_value IS NULL THEN '{}' ELSE jsonb_build_object('value', a.trigger_value) END),
           CASE a.action ->> 'type'
             WHEN 'set_field' THEN jsonb_build_object('id', 'action', 'type', o.kind || '.set_field', 'settings',
               a.action - 'type' || jsonb_build_object(o.kind, 'trigger.' || o.kind))
             WHEN 'create_task' THEN jsonb_build_object('id', 'action', 'type', 'task.create', 'settings',
               jsonb_build_object('projectId', a.action -> 'projectId', 'title',
                 CASE o.kind
                   WHEN 'task' THEN replace(replace(replace(a.action ->> 'title',
                     '{Name}', '{{trigger.task.title}}'), '{Projekt}', '{{trigger.project.name}}'),
                     '{Datum}', '{{trigger.day}}')
                   ELSE replace(replace(replace(replace(a.action ->> 'title',
                     '{Name}', '{{trigger.entry.name}}'), '{Tabelle}', '{{trigger.table.name}}'),
                     '{Base}', '{{trigger.base.name}}'), '{Datum}', '{{trigger.day}}') END))
             WHEN 'notify' THEN jsonb_build_object('id', 'action', 'type', 'notification.send', 'settings',
               jsonb_build_object('about', 'trigger.' || o.kind, 'to', CASE
                 WHEN a.action ? 'fieldId' THEN jsonb_build_object('data', 'trigger.entry.values.' || (a.action ->> 'fieldId'))
                 WHEN a.action ->> 'accountId' IS NULL THEN '{"data": "trigger.task.assignee"}'
                 ELSE a.action -> 'accountId' END))
             WHEN 'call_webhook' THEN jsonb_build_object('id', 'action', 'type', 'webhook.call', 'settings',
               jsonb_build_object('webhookId', a.action -> 'webhookId', 'about', 'trigger.' || o.kind)) END),
         'connections', '[{"from": "trigger", "outlet": "next", "to": "action"}]'::jsonb)
  FROM (SELECT x.id, CASE WHEN x.table_id IS NULL THEN 'task' ELSE 'entry' END AS kind FROM app.automation x) o
 WHERE o.id = a.id;

-- ------------------------------------------------------------------------------------- what follows from a workflow

-- What the second step does in the terms of a rule, NULL for anything that no rule does. ruleOfWorkflow in
-- src/lib/automations/as-workflow.ts says the same, and nothing else is published as long as the worker knows rules alone.
CREATE FUNCTION app.rule_action(workflow jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE s.step ->> 'type'
           WHEN 'task.set_field' THEN
             jsonb_build_object('type', 'set_field', 'field', s.its -> 'field', 'value', s.its -> 'value')
           WHEN 'entry.set_field' THEN
             jsonb_build_object('type', 'set_field', 'fieldId', s.its -> 'fieldId', 'value', s.its -> 'value')
           WHEN 'task.create' THEN
             jsonb_build_object('type', 'create_task', 'projectId', s.its -> 'projectId', 'title',
               replace(replace(replace(replace(replace(replace(s.its ->> 'title',
                 '{{' || s.trigger || '.task.title}}', '{Name}'), '{{' || s.trigger || '.entry.name}}', '{Name}'),
                 '{{' || s.trigger || '.project.name}}', '{Projekt}'), '{{' || s.trigger || '.table.name}}', '{Tabelle}'),
                 '{{' || s.trigger || '.base.name}}', '{Base}'), '{{' || s.trigger || '.day}}', '{Datum}'))
           WHEN 'notification.send' THEN
             CASE WHEN jsonb_typeof(s.its -> 'to') = 'string'
                  THEN jsonb_build_object('type', 'notify', 'accountId', s.its -> 'to')
                  WHEN s.its #>> '{to,data}' = s.trigger || '.task.assignee'
                  THEN '{"type": "notify", "accountId": null}'
                  ELSE jsonb_build_object('type', 'notify', 'fieldId',
                                          split_part(s.its #>> '{to,data}', '.entry.values.', 2)) END
           WHEN 'webhook.call' THEN jsonb_build_object('type', 'call_webhook', 'webhookId', s.its -> 'webhookId')
         END
    FROM (SELECT workflow #> '{steps,1}' AS step, workflow #> '{steps,1,settings}' AS its,
                 workflow #>> '{steps,0,id}' AS trigger) s
   WHERE jsonb_array_length(workflow -> 'steps') = 2
$$;

DROP TRIGGER automation_version ON app.automation;
DROP TRIGGER automation_audit_changed ON app.automation;
DROP TRIGGER automation_base_protected ON app.automation;
DROP TRIGGER automation_base_protected_removed ON app.automation;

-- With their indexes and conditions, which come back below. A trigger is always the first step.
ALTER TABLE app.automation
  DROP COLUMN watches, DROP COLUMN trigger_type, DROP COLUMN trigger_field, DROP COLUMN trigger_value,
  DROP COLUMN trigger_comparison, DROP COLUMN table_id, DROP COLUMN action;
-- In the trash a workflow has no trigger: a button can have another one then, and nobody finds it by what sets it off.
-- The table stays, as the workflow goes with it.
ALTER TABLE app.automation
  ADD COLUMN table_id uuid GENERATED ALWAYS AS ((published #>> '{steps,0,settings,tableId}')::uuid) STORED,
  ADD COLUMN trigger_type text GENERATED ALWAYS AS (
    CASE WHEN deleted_at IS NULL THEN published #>> '{steps,0,type}' END) STORED,
  -- As in the history of a task, or the id of a field of the table.
  ADD COLUMN trigger_field text GENERATED ALWAYS AS (
    CASE WHEN deleted_at IS NULL
         THEN COALESCE(published #>> '{steps,0,settings,field}', published #>> '{steps,0,settings,fieldId}') END) STORED,
  -- Only a change to this value counts, for several values to one that has it. The JSON null is no value
  -- at all, NULL is any change.
  ADD COLUMN trigger_value jsonb GENERATED ALWAYS AS (
    CASE WHEN deleted_at IS NULL THEN published #> '{steps,0,settings,value}' END) STORED,
  -- How the value of an entry has to be to trigger_value, once it was not before.
  ADD COLUMN trigger_comparison text GENERATED ALWAYS AS (
    CASE WHEN deleted_at IS NULL AND published #> '{steps,0,settings,tableId}' IS NOT NULL
              AND published #> '{steps,0,settings,value}' IS NOT NULL
         THEN COALESCE(published #>> '{steps,0,settings,comparison}', 'eq') END) STORED,
  -- The entry in the history of a task that sets it off, NULL for dates and entries of a base.
  ADD COLUMN watches text GENERATED ALWAYS AS (
    CASE WHEN deleted_at IS NULL THEN CASE published #>> '{steps,0,type}'
      WHEN 'task.created' THEN 'created'
      WHEN 'task.status_changed' THEN 'status'
      WHEN 'task.field_changed' THEN published #>> '{steps,0,settings,field}' END END) STORED,
  ADD COLUMN action jsonb GENERATED ALWAYS AS (
    CASE WHEN deleted_at IS NULL THEN app.rule_action(published) END) STORED,
  ADD CONSTRAINT automation_table_fkey FOREIGN KEY (table_id, place_id, workspace_id)
    REFERENCES app.base_table_with_trash (id, base_id, workspace_id) ON DELETE CASCADE,
  ADD CONSTRAINT automation_trigger_type_check CHECK (trigger_type IN (
    'task.created', 'task.status_changed', 'task.field_changed', 'task.planned_reached', 'task.deadline_reached',
    'entry.created', 'entry.field_changed', 'entry.choice_changed', 'entry.date_reached', 'entry.button_pressed')),
  ADD CONSTRAINT automation_table_check CHECK ((table_id IS NOT NULL) = (trigger_type LIKE 'entry.%')),
  ADD CONSTRAINT automation_trigger_field_check CHECK (CASE WHEN trigger_type LIKE 'entry.%'
    THEN trigger_field ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    ELSE trigger_field ~ '^([a-z]+|customFields\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$' END),
  ADD CONSTRAINT automation_field_named_check CHECK ((trigger_field IS NOT NULL) = (trigger_type IN (
    'task.field_changed', 'entry.field_changed', 'entry.choice_changed', 'entry.date_reached', 'entry.button_pressed'))),
  ADD CONSTRAINT automation_value_check CHECK (trigger_value IS NULL OR trigger_type IN (
    'task.status_changed', 'task.field_changed', 'entry.field_changed', 'entry.choice_changed')),
  ADD CONSTRAINT automation_trigger_comparison_check CHECK (trigger_comparison IN ('eq', 'lt', 'lte', 'gt', 'gte')),
  -- PostgreSQL writes JSON with spaces, so more than the format allows.
  ADD CONSTRAINT automation_published_check CHECK (
    jsonb_typeof(published -> 'steps') = 'array' AND octet_length(published::text) <= 400000),
  ADD CONSTRAINT automation_draft_check CHECK (
    jsonb_typeof(draft -> 'steps') = 'array' AND octet_length(draft::text) <= 400000),
  ADD CONSTRAINT automation_numbered_check CHECK ((published IS NULL) = (published_number IS NULL)),
  -- Whatever sets workflows off asks only whether they are paused.
  ADD CONSTRAINT automation_runs_published_check CHECK (
    paused_at IS NOT NULL OR (published IS NOT NULL AND deleted_at IS NULL)),
  ADD CONSTRAINT automation_has_steps_check CHECK (num_nonnulls(published, draft) > 0),
  ADD CONSTRAINT automation_deletion_check CHECK (
    deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name) = 0);
CREATE INDEX automation_watches_idx ON app.automation (place_id, watches) WHERE paused_at IS NULL;
CREATE INDEX automation_table_id_idx ON app.automation (table_id) WHERE table_id IS NOT NULL;
-- A button starts one workflow at most.
CREATE UNIQUE INDEX automation_button_idx ON app.automation (trigger_field) WHERE trigger_type = 'entry.button_pressed';
CREATE INDEX automation_trash_idx ON app.automation (place_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX automation_published_by_idx ON app.automation (published_by);
CREATE INDEX automation_published_by_token_idx ON app.automation (published_by_token) WHERE published_by_token IS NOT NULL;
CREATE INDEX automation_deleted_by_idx ON app.automation (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX automation_deleted_by_token_idx ON app.automation (deleted_by_token) WHERE deleted_by_token IS NOT NULL;

-- What was published before. The latest one is in app.automation.
CREATE TABLE app.automation_version (
  automation_id        uuid        NOT NULL,
  workspace_id         uuid        NOT NULL,
  number               integer     NOT NULL CHECK (number > 0),
  document             jsonb       NOT NULL,
  published_at         timestamptz,
  published_by         uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  published_by_token   uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  published_token_name text,
  PRIMARY KEY (automation_id, number),
  FOREIGN KEY (automation_id, workspace_id) REFERENCES app.automation (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX automation_version_published_by_idx ON app.automation_version (published_by);
CREATE INDEX automation_version_published_by_token_idx ON app.automation_version (published_by_token)
  WHERE published_by_token IS NOT NULL;
REVOKE INSERT, UPDATE, DELETE ON app.automation_version FROM buketz_app;
ALTER TABLE app.automation_version ENABLE ROW LEVEL SECURITY;
-- The subselect is subject to the policies of app.automation.
CREATE POLICY automation_version_select ON app.automation_version FOR SELECT
  USING (automation_id IN (SELECT r.id FROM app.automation r));

-- ------------------------------------------------------------------------------------- who may do what

-- Nobody deletes for good but the worker.
REVOKE UPDATE, DELETE ON app.automation FROM buketz_app;
GRANT UPDATE (account_id, name, published, draft, paused_at, pause_reason, active_since, deleted_at)
  ON app.automation TO buketz_app;
DROP POLICY automation_delete ON app.automation;
ALTER POLICY automation_select ON app.automation
  USING (deleted_at IS NULL AND place_id IN (SELECT app.places_with_permission('project.manage')));
-- Only where the trash is opened, for the transaction.
CREATE POLICY automation_trash_select ON app.automation FOR SELECT
  USING ((SELECT current_setting('app.workflow_trash', true) = 'on') IS TRUE AND deleted_at IS NOT NULL
         AND app.trash_until(workspace_id, deleted_at) > now()
         AND place_id IN (SELECT app.places_with_permission('project.manage')));
ALTER POLICY automation_insert ON app.automation
  WITH CHECK (app.acting_token_may_automate() AND account_id = app.acting_account() AND deleted_at IS NULL
              AND app.has_place_permission(place_id, 'project.manage'));
-- A draft changes nothing about whom the workflow acts for, app.note_publication sees to the rest.
ALTER POLICY automation_update ON app.automation
  USING (app.acting_token_may_automate() AND app.has_place_permission(place_id, 'project.manage'))
  WITH CHECK (app.acting_token_may_automate() AND app.has_place_permission(place_id, 'project.manage'));

-- Decided here, so that no way to write one leaves it out: whoever publishes a workflow or switches it on is the one it
-- acts for, and what was published before is kept.
CREATE FUNCTION app.note_publication() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_new CONSTANT boolean := NEW.published IS DISTINCT FROM OLD.published;
BEGIN
  IF NEW.account_id IS DISTINCT FROM app.acting_account()
     AND (is_new OR NEW.account_id IS DISTINCT FROM OLD.account_id
          OR OLD.paused_at IS NOT NULL AND NEW.paused_at IS NULL) THEN
    RAISE EXCEPTION 'a workflow acts for whoever publishes it or switches it on'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT is_new THEN
    RETURN NEW;
  ELSIF NEW.published IS NULL THEN
    RAISE EXCEPTION 'a workflow stays published' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.published IS NOT NULL THEN
    INSERT INTO app.automation_version
      (automation_id, workspace_id, number, document, published_at, published_by, published_by_token, published_token_name)
    VALUES (OLD.id, OLD.workspace_id, OLD.published_number, OLD.published, OLD.published_at, OLD.published_by,
            OLD.published_by_token, OLD.published_token_name);
  END IF;
  NEW.published_number := COALESCE(OLD.published_number, 0) + 1;
  NEW.published_at := now();
  NEW.published_by := app.acting_account();
  NEW.published_by_token := app.acting_token();
  NEW.published_token_name := (SELECT t.name FROM app.api_token t WHERE t.id = NEW.published_by_token);
  RETURN NEW;
END;
$$;
-- Not for what functions of the database do to them, such as naming the copy of a list.
CREATE TRIGGER automation_publication BEFORE INSERT OR UPDATE ON app.automation
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.note_publication();

CREATE TRIGGER automation_deletion BEFORE UPDATE ON app.automation
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)) EXECUTE FUNCTION app.stamp_page_deletion();

-- As before, by the workflow itself: a trigger before the change does not see what is generated.
CREATE OR REPLACE FUNCTION app.unattended_purpose(its jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT jsonb_build_array(
    its -> 'account_id', its -> 'url', its -> 'events', its -> 'table_ids', its -> 'secret', its -> 'published')
$$;
-- Only once it runs: a draft needs no token to go on, and does not end with one. Nor does what a token deletes.
DROP TRIGGER automation_token ON app.automation;
CREATE TRIGGER automation_token BEFORE INSERT ON app.automation
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app' AND NEW.published IS NOT NULL)
  EXECUTE FUNCTION app.note_unattended_token();
CREATE TRIGGER automation_token_changed BEFORE UPDATE ON app.automation
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app' AND NEW.deleted_at IS NULL
    AND (OLD.account_id, OLD.published, OLD.paused_at) IS DISTINCT FROM (NEW.account_id, NEW.published, NEW.paused_at))
  EXECUTE FUNCTION app.note_unattended_token();
CREATE TRIGGER automation_version BEFORE UPDATE ON app.automation
  FOR EACH ROW WHEN ((OLD.account_id, OLD.token_id, OLD.name, OLD.published, OLD.draft, OLD.paused_at, OLD.pause_reason,
                      OLD.deleted_at)
    IS DISTINCT FROM (NEW.account_id, NEW.token_id, NEW.name, NEW.published, NEW.draft, NEW.paused_at, NEW.pause_reason,
                      NEW.deleted_at))
  EXECUTE FUNCTION app.count_version();
-- Asks nothing of a place that is no base.
CREATE TRIGGER automation_base_protected AFTER INSERT OR UPDATE ON app.automation
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();

-- ------------------------------------------------------------------------------------- places

-- A teamspace rests like a project or a base. A personal area is neither archived nor in the trash.
CREATE OR REPLACE FUNCTION app.is_automation_at_rest(rule app.automation) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_automation_at_rest(rule.place_id)
      OR EXISTS (SELECT 1 FROM app.base b WHERE b.id = rule.place_id AND b.archived_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM app.teamspace t WHERE t.id = rule.place_id AND t.archived_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM app.base_table_with_trash t WHERE t.id = rule.table_id AND t.deleted_at IS NOT NULL)
$$;
CREATE OR REPLACE FUNCTION app.resume_automations() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place CONSTANT uuid := CASE WHEN TG_TABLE_NAME IN ('project', 'base', 'teamspace') THEN to_jsonb(NEW) ->> 'id'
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
CREATE TRIGGER teamspace_automations AFTER UPDATE OF archived_at ON app.teamspace
  FOR EACH ROW WHEN (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)
  EXECUTE FUNCTION app.resume_automations();

-- ------------------------------------------------------------------------------------- the trash

-- Deletes for good what was in the trash for as long as the workspace keeps it. Returns whether there may be more.
CREATE FUNCTION app.purge_automations(most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  batch uuid[];
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  batch := ARRAY(SELECT r.id FROM app.automation r
                  WHERE r.deleted_at IS NOT NULL AND app.trash_until(r.workspace_id, r.deleted_at) <= now()
                    AND r.place_id NOT IN (SELECT x.place_id FROM app.trashed_place x WHERE x.purge_started_at IS NOT NULL)
                  LIMIT most);
  -- Restored while waiting for the lock.
  DELETE FROM app.automation r WHERE r.id = ANY (batch) AND app.trash_until(r.workspace_id, r.deleted_at) <= now();
  RETURN cardinality(batch) = most;
END;
$$;

-- As before, and for workflows.
CREATE OR REPLACE FUNCTION app.unconfirmed_trash_loss(
  ws uuid, own integer, most jsonb, shorter boolean, confirmed integer
) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lost.entries
    FROM (SELECT count(*)::integer AS entries
            FROM (SELECT t.workspace_id, t.deleted_at FROM app.task t
                   WHERE t.deleted_at IS NOT NULL AND NOT app.is_private_task(t.id)
                  UNION ALL
                  SELECT p.workspace_id, p.deleted_at FROM app.page p
                   WHERE p.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(p.place_id)
                  UNION ALL
                  SELECT f.workspace_id, f.deleted_at FROM app.file f
                   WHERE f.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(f.place_id)
                  UNION ALL
                  SELECT b.workspace_id, b.deleted_at FROM app.board b
                   WHERE b.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(b.place_id)
                  UNION ALL
                  SELECT x.workspace_id, x.deleted_at FROM app.trashed_place x
                   WHERE x.purge_started_at IS NULL AND NOT app.is_private_place(x.place_id)
                  UNION ALL
                  SELECT bt.workspace_id, bt.deleted_at FROM app.base_table_with_trash bt
                   WHERE bt.deleted_at IS NOT NULL AND bt.purge_started_at IS NULL
                     AND NOT app.is_private_place(bt.base_id)
                  UNION ALL
                  SELECT bf.workspace_id, bf.deleted_at FROM app.base_field_with_trash bf
                   WHERE bf.deleted_at IS NOT NULL AND bf.purge_started_at IS NULL
                     AND NOT app.is_private_place(bf.base_id)
                  UNION ALL
                  SELECT be.workspace_id, be.deleted_at FROM app.base_entry_with_trash be
                   WHERE be.deleted_at IS NOT NULL AND NOT app.is_private_place(be.base_id)
                  UNION ALL
                  SELECT ba.workspace_id, ba.deleted_at FROM app.base_app ba
                   WHERE ba.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(ba.base_id)
                  UNION ALL
                  SELECT r.workspace_id, r.deleted_at FROM app.automation r
                   WHERE r.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(r.place_id)
                  UNION ALL
                  SELECT fd.workspace_id, fd.deleted_at FROM app.field_definition fd
                   WHERE fd.deleted_at IS NOT NULL AND fd.purge_started_at IS NULL
                     AND (fd.project_id IS NULL OR NOT app.is_private_place(fd.project_id))
                  UNION ALL
                  SELECT fo.workspace_id, fo.deleted_at FROM app.field_option fo
                    JOIN app.field_definition od ON od.id = fo.definition_id AND od.deleted_at IS NULL
                   WHERE fo.deleted_at IS NOT NULL
                     AND (od.project_id IS NULL OR NOT app.is_private_place(od.project_id))) e
            JOIN app.workspace_setting s ON s.workspace_id = e.workspace_id
           WHERE (ws IS NULL OR e.workspace_id = ws)
             AND app.trash_end(e.deleted_at, app.effective_trash_days(
                   CASE WHEN ws IS NULL THEN s.trash_days ELSE own END, most)) <= now()
             AND app.trash_until(e.workspace_id, e.deleted_at) > now()) lost
   WHERE (shorter OR lost.entries > 0) AND confirmed IS DISTINCT FROM lost.entries
$$;

CREATE OR REPLACE FUNCTION app.rename_page_deletion_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.file SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.board SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_table_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_field_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_entry_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_app SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.field_definition SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.field_option SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.automation SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  RETURN NULL;
END;
$$;

-- As before, without those in the trash.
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
  views uuid[];
  apps integer := 0;
  buttons text[]; -- the rules that no button sets off any more
  concealed CONSTANT uuid[] := ARRAY(
    SELECT app.concealed_bases((SELECT bt.workspace_id FROM app.base_table bt WHERE bt.id = t)));
  -- Whether the field links to such a base.
  leads_there CONSTANT boolean := EXISTS (
    SELECT 1 FROM app.base_link_with_trash k
     WHERE k.field_id = field AND k.target_base_id = ANY (concealed)
        OR k.target_field_id = field AND k.base_id = ANY (concealed));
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
    SELECT count(DISTINCT (LEAST(l.entry_id, l.other_id), GREATEST(l.entry_id, l.other_id), k.field_id))
             FILTER (WHERE NOT (l.other_gone OR k.away) AND o.base_id <> ALL (concealed))
           + COALESCE(max(1) FILTER (WHERE l.field_id IS NOT NULL AND o.base_id = ANY (concealed)), 0),
           array_agg(DISTINCT l.other_field_id) FILTER (WHERE l.other_id <> ALL (entries) AND l.other_field_id IS NOT NULL
                                                       AND NOT (l.other_gone OR k.away))
      INTO links, linking
      FROM app.base_links_at(entries) l
      JOIN app.base_link_with_trash k ON k.field_id = COALESCE(l.field_id, l.other_field_id) OR k.target_field_id = l.field_id
      JOIN app.base_entry_with_trash o ON o.id = l.other_id;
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
        + CASE WHEN leads_there THEN app.has_links_with_trash(field)::integer ELSE
            (SELECT count(DISTINCT CASE k.field_id WHEN field THEN l.entry_id ELSE l.target_entry_id END)
               FROM app.base_link k JOIN app.base_entry_link l ON l.field_id = k.field_id
              WHERE field IN (k.field_id, k.target_field_id)) END
        + (SELECT count(DISTINCT b.id) FROM app.base_entry_file r JOIN app.base_entry b ON b.id = r.entry_id
            WHERE r.field_id = field);
    END IF;
    links := (SELECT count(*) FROM app.base_link k JOIN app.base_entry_link l ON l.field_id = k.field_id
               WHERE l.target_entry_id IS NOT NULL
                 AND CASE WHEN field IS NULL THEN t IN (k.table_id, k.target_table_id)
                          ELSE field IN (k.field_id, k.target_field_id) END
                 AND k.base_id <> ALL (concealed) AND (k.target_base_id = ANY (concealed)) IS NOT TRUE)
      + (SELECT count(*) FROM (
           SELECT 1 FROM app.base_link_with_trash k
             JOIN app.base_field f ON f.table_id = t AND f.id IN (k.field_id, k.target_field_id)
            WHERE (field IS NULL OR f.id = field)
              AND CASE f.id WHEN k.field_id THEN k.target_base_id ELSE k.base_id END = ANY (concealed)
              AND app.has_links_with_trash(f.id) LIMIT 1) one);
    linking := CASE WHEN field IS NULL THEN ARRAY(
      SELECT CASE k.table_id WHEN t THEN k.target_field_id ELSE k.field_id END FROM app.base_link k
       WHERE t IN (k.table_id, k.target_table_id) AND k.table_id IS DISTINCT FROM k.target_table_id
         AND (k.table_id <> t OR k.target_field_id IS NOT NULL)) ELSE '{}' END;
  END IF;
  linking := ARRAY(SELECT f.id FROM app.base_field_with_trash f
                    WHERE f.id = ANY (linking) AND f.base_id <> ALL (concealed));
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
     WHERE NOT f.lacks AND f.id <> ALL (going || linking) AND f.base_id <> ALL (concealed));
  views := ARRAY(
    SELECT v.id FROM app.base_view v
     WHERE entries IS NULL
       AND (field IS NULL AND v.table_id = t
         OR field IS NOT NULL AND v.table_id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (going))
            AND EXISTS (SELECT 1 FROM unnest(going) g (id) WHERE strpos(v.options::text, g.id::text) > 0)));
  IF entries IS NULL THEN
    buttons := ARRAY(
      SELECT r.id::text FROM app.automation r
       WHERE r.trigger_type = 'entry.button_pressed' AND r.trigger_field = ANY (going::text[]));
    apps := (
      SELECT count(*) FROM app.base_app a
       WHERE a.deleted_at IS NULL
         AND a.base_id IN (SELECT f.base_id FROM app.base_field f WHERE f.id = ANY (going))
         AND a.base_id IN (SELECT app.places_with_permission('project.manage'))
         AND EXISTS (
           SELECT 1 FROM (
             SELECT d.document FROM app.base_app_draft d WHERE d.id = a.id
             UNION ALL
             (SELECT jsonb_build_array(x.document, x.views) FROM app.base_app_version x
               WHERE x.app_id = a.id ORDER BY x.number DESC LIMIT 1)) c (content),
             jsonb_path_query(c.content, 'strict $.** ? (@.type() == "string")') s (value)
            WHERE s.value #>> '{}' = ANY (going::text[] || views::text[] || buttons || CASE WHEN field IS NULL THEN t::text END)));
  END IF;
  RETURN jsonb_build_object(
    'entries', found, 'links', links, 'comments', comments, 'fields', to_jsonb(linking), 'readers', to_jsonb(readers),
    'going', to_jsonb(going),
    'rules', (SELECT count(*) FROM app.automation r
               WHERE entries IS NULL AND r.deleted_at IS NULL AND app.has_place_permission(r.place_id, 'project.manage')
                 AND CASE WHEN field IS NULL THEN r.table_id = t
                          ELSE r.table_id IN (SELECT f.table_id FROM app.base_field f WHERE f.id = ANY (going || readers))
                           AND (r.trigger_field = ANY ((going || readers)::text[])
                             OR r.action ->> 'fieldId' = ANY ((going || readers)::text[])) END),
    'views', to_jsonb(views), 'apps', apps);
END;
$$;

-- ------------------------------------------------------------------------------------- tokens and the log

-- As before, and for who published a version.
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
  UPDATE app.automation SET published_token_name = NEW.name WHERE published_by_token = NEW.id;
  UPDATE app.automation_version SET published_token_name = NEW.name WHERE published_by_token = NEW.id;
  RETURN NULL;
END;
$$;

-- As before, in any kind of place and without those in the trash.
CREATE OR REPLACE FUNCTION app.unattended_of_token(of_token uuid)
  RETURNS TABLE (kind text, id uuid, place_id uuid, place_kind text, place_name text, workspace_id uuid,
                 in_trash boolean, is_active boolean, url text, trigger_type text, action_type text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.kind, u.id, pl.id, pl.kind, n.name, pl.workspace_id, app.is_place_trashed(pl.id),
         u.paused_at IS NULL, u.url, u.trigger_type, u.action_type
    FROM (SELECT 'webhook' AS kind, w.id, COALESCE(w.project_id, w.base_id) AS place_id, w.paused_at, w.created_at, w.url,
                 NULL AS trigger_type, NULL AS action_type
            FROM app.webhook w WHERE w.token_id = of_token
          UNION ALL
          SELECT 'automation', r.id, r.place_id, r.paused_at, r.created_at, NULL, r.trigger_type, r.action ->> 'type'
            FROM app.automation r WHERE r.token_id = of_token AND r.deleted_at IS NULL) u
    JOIN app.place pl ON pl.id = u.place_id
    -- A personal area has no name.
    LEFT JOIN app.place_names(ARRAY[pl.id]) n ON true
   WHERE app.acting_token() IS NULL
     AND EXISTS (SELECT 1 FROM app.api_token t WHERE t.id = of_token AND t.user_id = app.acting_account())
     AND app.has_place_permission_with_trash(pl.id, 'project.manage')
   ORDER BY lower(n.name), pl.id, u.kind DESC, u.created_at, u.id
$$;

-- NULL for a workflow that is not published or in the trash.
CREATE OR REPLACE FUNCTION app.audit_unattended_state(its jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN its ? 'url' OR its ->> 'trigger_type' IS NOT NULL THEN
         jsonb_build_object('paused', its ->> 'paused_at' IS NOT NULL)
      || CASE WHEN its ? 'url' THEN jsonb_build_object('host', app.audit_host(its ->> 'url'), 'events', its -> 'events')
              ELSE jsonb_build_object('trigger', its -> 'trigger_type', 'action', its #> '{action,type}') END
      || CASE WHEN its ->> 'base_id' IS NOT NULL
              THEN jsonb_build_object('allTables', its ->> 'table_ids' IS NULL) ELSE '{}' END END
$$;
CREATE OR REPLACE FUNCTION app.audit_unattended() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its     CONSTANT jsonb := to_jsonb(COALESCE(NEW, OLD));
  place   CONSTANT uuid := COALESCE(its ->> 'place_id', its ->> 'project_id', its ->> 'base_id');
  account CONSTANT uuid := app.acting_account();
  token   CONSTANT uuid := app.acting_token();
  halted  boolean := false;
  before  jsonb;
  after   jsonb;
  silent  jsonb := '{}';
BEGIN
  IF TG_OP <> 'INSERT' THEN
    before := app.audit_unattended_state(to_jsonb(OLD));
  END IF;
  IF TG_OP <> 'DELETE' THEN
    after := app.audit_unattended_state(to_jsonb(NEW));
  END IF;
  -- A workflow begins with its first publication and ends in the trash, for the log.
  IF before IS NOT NULL AND after IS NOT NULL THEN
    halted := OLD.paused_at IS NULL AND NEW.pause_reason <> 'manual';
    IF TG_TABLE_NAME = 'webhook' THEN
      silent := jsonb_build_object(
        'address', CASE WHEN before -> 'host' = after -> 'host' THEN app.audit_word(OLD.url, NEW.url) END,
        'secret', app.audit_word(OLD.secret, NEW.secret),
        'tables', CASE WHEN OLD.table_ids IS NOT NULL AND NEW.table_ids IS NOT NULL
                        AND NOT (OLD.table_ids @> NEW.table_ids AND OLD.table_ids <@ NEW.table_ids) THEN 'changed' END);
    ELSE
      silent := jsonb_build_object(
        'triggerDetails', CASE WHEN OLD.trigger_type = NEW.trigger_type THEN app.audit_word(
          jsonb_build_array(OLD.table_id, OLD.trigger_field, OLD.trigger_comparison, OLD.trigger_value)::text,
          jsonb_build_array(NEW.table_id, NEW.trigger_field, NEW.trigger_comparison, NEW.trigger_value)::text) END,
        'actionDetails', CASE WHEN before -> 'action' = after -> 'action'
                              THEN app.audit_word(OLD.action::text, NEW.action::text) END);
    END IF;
    silent := jsonb_strip_nulls(silent || jsonb_build_object(
      'account', app.audit_word(OLD.account_id::text, NEW.account_id::text), 'cause', CASE WHEN halted THEN NEW.pause_reason END));
    SELECT app.audit_part(before, after), app.audit_part(after, before) || silent INTO before, after;
  END IF;

  IF halted OR account IS NOT NULL AND before IS DISTINCT FROM after THEN
    IF halted THEN
      -- Also as a consequence of what somebody does it is Buketz.
      PERFORM set_config('buketz.acting_account', '', true), set_config('buketz.acting_token', '', true);
    END IF;
    PERFORM app.write_audit('settings', TG_TABLE_NAME, false, NULL,
      ARRAY[ROW((its ->> 'workspace_id')::uuid, ARRAY[place], (its ->> 'id')::uuid, NULL, app.audit_host(its ->> 'url'),
                NULL, NULL)::app.audit_object], before, after);
    IF halted THEN
      PERFORM set_config('buketz.acting_account', COALESCE(account::text, ''), true),
              set_config('buketz.acting_token', COALESCE(token::text, ''), true);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER automation_audit_changed AFTER UPDATE OF account_id, published, paused_at, deleted_at ON app.automation
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND current_setting('app.is_consequence', true) IS DISTINCT FROM 'on'
                     OR OLD.paused_at IS NULL AND NEW.pause_reason <> 'manual')
  EXECUTE FUNCTION app.audit_unattended();

-- ------------------------------------------------------------------------------------- where workflows name something

-- As before, with the copies in everything that a workflow is and was.
CREATE OR REPLACE FUNCTION app.follow_copied_list(
  kind text, p uuid, new_list uuid, ids jsonb, OUT tasks uuid[], OUT views uuid[]
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  silent   CONSTANT text := COALESCE(current_setting('app.is_consequence', true), '');
  webhooks CONSTANT text := COALESCE(current_setting('buketz.webhooks', true), '');
  named    CONSTANT text := (SELECT string_agg(k.id, '|') FROM jsonb_object_keys(ids) k (id));
  homes    CONSTANT uuid[] := app.tasks_at_home(p);
BEGIN
  PERFORM set_config('app.is_consequence', 'on', true), set_config('buketz.webhooks', 'off', true);
  IF kind = 'status' THEN
    UPDATE app.project j SET status_list_id = new_list WHERE j.id = p;
    WITH changed AS (
      UPDATE app.task t SET status_id = (ids ->> t.status_id::text)::uuid
       WHERE t.id = ANY (homes) AND ids ? t.status_id::text RETURNING t.id)
    SELECT COALESCE(array_agg(c.id), '{}') INTO tasks FROM changed c;
  ELSE
    UPDATE app.project j SET type_list_id = new_list WHERE j.id = p;
    WITH changed AS (
      UPDATE app.task t SET type_id = (ids ->> t.type_id::text)::uuid
       WHERE t.id = ANY (homes) AND ids ? t.type_id::text RETURNING t.id)
    SELECT COALESCE(array_agg(c.id), '{}') INTO tasks FROM changed c;
  END IF;
  UPDATE app.task_history h
     SET old_value = COALESCE(ids -> (h.old_value #>> '{}'), h.old_value),
         new_value = COALESCE(ids -> (h.new_value #>> '{}'), h.new_value)
   WHERE h.task_id = ANY (homes) AND h.field = kind
     AND (ids ? (h.old_value #>> '{}') OR ids ? (h.new_value #>> '{}'));

  UPDATE app.automation a
     SET published = app.with_other_ids(a.published, ids), draft = app.with_other_ids(a.draft, ids)
   WHERE a.place_id = p AND concat(a.published, a.draft) ~ named;
  UPDATE app.automation_version v SET document = app.with_other_ids(v.document, ids)
    FROM app.automation a
   WHERE a.place_id = p AND v.automation_id = a.id AND v.document::text ~ named;
  WITH changed AS (
    UPDATE app.saved_view v SET options = app.with_other_ids(v.options, ids)
     WHERE v.project_id = p AND v.options::text ~* named RETURNING v.id)
  SELECT COALESCE(array_agg(c.id), '{}') INTO views FROM changed c;

  UPDATE app.task_import_item x SET result = app.with_other_ids(x.result, ids)
    FROM app.task_import i
   WHERE i.project_id = p AND i.status IN ('previewing', 'previewed', 'executing') AND x.import_id = i.id
     AND x.result::text ~ named;
  -- A new version ends what the worker does with the import: a preview begins again, the execution goes on by the items.
  UPDATE app.task_import i
     SET mapping = app.with_other_ids(i.mapping, ids),
         status = CASE i.status WHEN 'previewing' THEN 'uploaded' ELSE i.status END
   WHERE i.project_id = p AND i.status <> 'executing' AND i.mapping::text ~ named;
  PERFORM set_config('app.is_consequence', silent, true), set_config('buketz.webhooks', webhooks, true);
END;
$$;

CREATE OR REPLACE FUNCTION app.follow_copied_field(p uuid, f uuid, ids jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  field_key CONSTANT text := 'customFields.' || f;
  changed   jsonb;
BEGIN
  WITH turned AS (
    UPDATE app.saved_view s SET options = app.swap_ids(s.options::text, ids)::jsonb
     WHERE s.project_id = p AND strpos(s.options::text, f::text) > 0
    RETURNING s.id, s.version, s.shared, s.created_by
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', c.id, 'version', c.version, 'onlyFor', CASE WHEN NOT c.shared THEN c.created_by END)), '[]')
    INTO changed FROM turned c;
  UPDATE app.automation r
     SET published = app.swap_ids(r.published::text, ids)::jsonb, draft = app.swap_ids(r.draft::text, ids)::jsonb
   WHERE r.place_id = p AND strpos(concat(r.published, r.draft), field_key) > 0;
  UPDATE app.automation_version v SET document = app.swap_ids(v.document::text, ids)::jsonb
    FROM app.automation r
   WHERE r.place_id = p AND v.automation_id = r.id AND strpos(v.document::text, field_key) > 0;
  RETURN changed;
END;
$$;

CREATE OR REPLACE FUNCTION app.detach_field(f uuid, p uuid, expected_version integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  field_key     CONSTANT text := 'customFields.' || f;
  its           app.field_definition;
  bound         app.project_field;
  held          uuid[];
  -- Those of held that keep their value of f.
  elsewhere     uuid[];
  own           record;
  changed_tasks jsonb;
  changed_views jsonb;
BEGIN
  IF NOT app.has_place_permission(p, 'project.manage') OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to detach the field' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Never waits for a lock while it holds another, as others take them in different orders: writers of values hold a task
  -- and then wait for the definition, those of bindings and views wait for the sequence of changes.
  LOOP
    -- Leaving the block with an error gives back the locks taken in it.
    BEGIN
      PERFORM 1 FROM app.automation r
        WHERE r.place_id = p AND strpos(concat(r.published, r.draft), field_key) > 0
          FOR NO KEY UPDATE NOWAIT;
      PERFORM 1 FROM app.saved_view s
        WHERE s.project_id = p AND strpos(s.options::text, f::text) > 0 FOR NO KEY UPDATE NOWAIT;
      -- A value that only other projects in personal areas know is none of this project, see app.field_value.private_in.
      held := ARRAY(
        SELECT t.id FROM app.task t
         WHERE t.id IN (
           SELECT v.task_id FROM app.field_value v
             JOIN app.task_project tp ON tp.task_id = v.task_id AND tp.project_id = p
            WHERE v.definition_id = f AND (v.private_in IS NULL OR p = ANY (v.private_in)))
           FOR NO KEY UPDATE OF t NOWAIT);
      PERFORM 1 FROM app.field_definition d WHERE d.id = f FOR UPDATE NOWAIT;
      -- The lock of the list of bindings, as in src/lib/fields. And no task may have got a value before the definition
      -- was locked.
      IF NOT pg_try_advisory_xact_lock(hashtextextended('project_field:' || p, 0)) OR EXISTS (
        SELECT v.task_id FROM app.field_value v
          JOIN app.task_project tp ON tp.task_id = v.task_id AND tp.project_id = p
         WHERE v.definition_id = f AND (v.private_in IS NULL OR p = ANY (v.private_in))
        EXCEPT SELECT unnest(held)) THEN
        RAISE lock_not_available;
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  -- Before the version: nothing is told of a field that the project does not use.
  SELECT b.* INTO bound FROM app.project_field b
   WHERE b.project_id = p AND b.definition_id = f AND b.target = 'task' AND NOT b.trashed;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_bound');
  END IF;
  SELECT d.* INTO its FROM app.field_definition d WHERE d.id = f;
  IF its.version <> expected_version THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', its.version);
  END IF;
  IF its.project_id IS NOT NULL OR its.archived OR its.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'only a field of the workspace in use can be detached' USING ERRCODE = 'check_violation';
  END IF;
  -- The rules would change with it, and this function passes their policies by.
  IF NOT app.acting_token_may_automate() AND EXISTS (
    SELECT 1 FROM app.automation r
     WHERE r.place_id = p AND strpos(concat(r.published, r.draft), field_key) > 0) THEN
    RETURN jsonb_build_object('status', 'automations_forbidden');
  END IF;

  BEGIN
    SELECT c.* INTO own FROM app.copy_field(f, p) c;
    -- Anew with its id, so that the audit log tells that one field goes and another one comes.
    DELETE FROM app.project_field b WHERE b.id = bound.id;
    INSERT INTO app.project_field (id, workspace_id, project_id, definition_id, target, required, always_shown, position,
                                   default_value, version, created_at)
    VALUES (bound.id, bound.workspace_id, p, own.made, bound.target, bound.required, bound.always_shown, bound.position,
            app.swap_ids(bound.default_value::text, own.option_ids)::jsonb, bound.version + 1, bound.created_at);

    -- A project in a personal area only counts where the field means something to it. Otherwise a value that stays would
    -- tell the team of it.
    elsewhere := ARRAY(
      SELECT v.task_id FROM app.field_value v
       WHERE v.definition_id = f AND v.task_id = ANY (held) AND EXISTS (
         SELECT 1 FROM app.task_project o
          WHERE o.task_id = v.task_id AND o.project_id <> p
            AND CASE WHEN v.private_in IS NOT NULL THEN o.project_id = ANY (v.private_in)
                     ELSE NOT app.is_private_place(o.project_id) OR EXISTS (
                       SELECT 1 FROM app.project_field b
                        WHERE b.project_id = o.project_id AND b.definition_id = f AND b.target = 'task') END));
    PERFORM app.copy_field_values(ARRAY(
      SELECT v.id FROM app.field_value v WHERE v.definition_id = f AND v.task_id = ANY (elsewhere)),
      own.made, own.option_ids);
    UPDATE app.field_value v
       SET definition_id = own.made,
           option_id = (own.option_ids ->> v.option_id::text)::uuid,
           option_ids = CASE WHEN v.option_ids IS NOT NULL THEN ARRAY(
             SELECT (own.option_ids ->> o.id::text)::uuid
               FROM unnest(v.option_ids) WITH ORDINALITY o (id, n) ORDER BY o.n) END
     WHERE v.definition_id = f AND v.task_id = ANY (held) AND v.task_id <> ALL (elsewhere);
    -- What the team no longer uses f for belongs to the personal areas that do.
    UPDATE app.field_value v SET private_in = app.private_field_projects(v.task_id, f)
     WHERE v.definition_id = f AND v.task_id = ANY (elsewhere) AND v.private_in IS NULL
       AND app.private_field_projects(v.task_id, f) IS NOT NULL;
    -- Values are part of the object: the new time makes the trigger count the version of the task.
    WITH counted AS (
      UPDATE app.task t SET updated_at = clock_timestamp()
       WHERE t.id = ANY (held) AND EXISTS (
         SELECT 1 FROM app.field_value v
          WHERE v.task_id = t.id AND v.definition_id = own.made AND NOT app.is_hidden_value(v))
      RETURNING t.id
    )
    SELECT COALESCE(jsonb_agg(c.id ORDER BY c.id), '[]') INTO changed_tasks FROM counted c;
    changed_views := app.follow_copied_field(p, f, own.ids);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'the field could not be detached' USING ERRCODE = SQLSTATE;
  END;
  RETURN jsonb_build_object('status', 'detached', 'fieldId', own.made, 'projectFieldId', bound.id,
                            'options', own.options, 'tasks', changed_tasks, 'views', changed_views);
END;
$$;

CREATE OR REPLACE FUNCTION app.hold_field(f uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  field_key CONSTANT text := 'customFields.' || f;
  ws        CONSTANT uuid := (SELECT d.workspace_id FROM app.field_definition d WHERE d.id = f);
  places    uuid[];
  -- Tasks, projects and pages.
  held      uuid[];
BEGIN
  IF NOT app.can_convert_field(f) OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to delete or restore the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    -- Leaving the block with an error gives back the locks taken in it.
    BEGIN
      -- Pages are changed under the lock of their tree, which comes before that of any page.
      IF EXISTS (SELECT 1 FROM app.field_value v WHERE v.definition_id = f AND v.page_id IS NOT NULL)
         AND NOT pg_try_advisory_xact_lock(hashtextextended('page_tree:' || ws, 0)) THEN
        RAISE lock_not_available;
      END IF;
      places := ARRAY(
        SELECT b.project_id FROM app.project_field b WHERE b.definition_id = f
        UNION SELECT v.project_id FROM app.field_value v WHERE v.definition_id = f AND v.project_id IS NOT NULL
        UNION SELECT g.place_id FROM app.field_value v JOIN app.page g ON g.id = v.page_id WHERE v.definition_id = f
        ORDER BY 1);
      PERFORM 1 FROM app.automation r
        WHERE r.place_id = ANY (places) AND strpos(concat(r.published, r.draft), field_key) > 0
          FOR NO KEY UPDATE NOWAIT;
      PERFORM 1 FROM app.saved_view s
        WHERE s.project_id = ANY (places) AND strpos(s.options::text, f::text) > 0 FOR NO KEY UPDATE NOWAIT;
      held := ARRAY(
        SELECT t.id FROM app.task t
         WHERE t.id IN (SELECT v.task_id FROM app.field_value v WHERE v.definition_id = f)
           FOR NO KEY UPDATE OF t NOWAIT);
      held := held || ARRAY(
        SELECT j.id FROM app.project j
         WHERE j.id IN (SELECT v.project_id FROM app.field_value v WHERE v.definition_id = f)
           FOR NO KEY UPDATE OF j NOWAIT);
      held := held || ARRAY(
        SELECT g.id FROM app.page g
         WHERE g.id IN (SELECT v.page_id FROM app.field_value v WHERE v.definition_id = f)
           FOR UPDATE OF g NOWAIT);
      PERFORM 1 FROM app.field_definition d WHERE d.id = f FOR UPDATE NOWAIT;
      PERFORM 1 FROM app.project_field b WHERE b.definition_id = f FOR UPDATE NOWAIT;
      -- The locks of the lists of bindings, as in src/lib/fields. And nothing may have got a value or a binding before
      -- the definition was locked.
      IF EXISTS (SELECT 1 FROM unnest(places) x (id)
                  WHERE NOT pg_try_advisory_xact_lock(hashtextextended('project_field:' || x.id, 0)))
         OR EXISTS (SELECT b.project_id FROM app.project_field b WHERE b.definition_id = f EXCEPT SELECT unnest(places))
         OR EXISTS (SELECT COALESCE(v.task_id, v.project_id, v.page_id) FROM app.field_value v WHERE v.definition_id = f
                    EXCEPT SELECT unnest(held)) THEN
        RAISE lock_not_available;
      END IF;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END;
$$;

-- As before, with the whole workflow.
CREATE OR REPLACE FUNCTION app.file_uses(files uuid[])
  RETURNS TABLE (file_id uuid, kind text, object_id uuid, place_id uuid, reason text, also uuid[])
  LANGUAGE sql STABLE
AS $$
  WITH target AS MATERIALIZED (
    SELECT f.id, f.workspace_id, f.place_id FROM app.file f WHERE f.id = ANY (files)
  ), named AS MATERIALIZED (
    SELECT DISTINCT m.source, m.object_id, m.file_id FROM target f JOIN app.file_mention m ON m.file_id = f.id
  ), used AS (
    SELECT a.file_id, 'task' AS kind, t.id AS object_id, a.project_id AS place_id, 'content' AS reason,
           t.deleted_at IS NOT NULL AS deleted
      FROM target f JOIN app.task_attachment a ON a.file_id = f.id JOIN app.task t ON t.id = a.task_id
    UNION ALL
    SELECT r.file_id, 'entry', e.id, r.base_id, 'content',
           e.deleted_at IS NOT NULL OR t.deleted_at IS NOT NULL OR COALESCE(c.away, false)
      FROM target f JOIN app.base_entry_file r ON r.file_id = f.id
      JOIN app.base_entry_with_trash e ON e.id = r.entry_id
      JOIN app.base_table_with_trash t ON t.id = e.table_id
      LEFT JOIN app.base_field_with_trash c ON c.id = r.field_id
    UNION ALL
    SELECT u.file_id, 'page', p.id, p.place_id, 'content', p.deleted_at IS NOT NULL
      FROM target f JOIN app.page_file_usage u ON u.file_id = f.id JOIN app.page p ON p.id = u.page_id
    UNION ALL
    SELECT u.file_id, 'board', b.id, b.place_id, 'content', b.deleted_at IS NOT NULL
      FROM target f JOIN app.board_file_usage u ON u.file_id = f.id JOIN app.board b ON b.id = u.board_id
    UNION ALL
    -- Pages and boards whose last changes the worker has not followed yet, by what stands in them. As in
    -- app.files_of_pages.
    SELECT f.id, CASE WHEN g.id IS NULL THEN 'board' ELSE 'page' END, c.id, c.place_id, 'content',
           COALESCE(g.deleted_at, b.deleted_at) IS NOT NULL
      FROM app.content c
     CROSS JOIN LATERAL (
       SELECT encode(h.yjs_update, 'escape') AS body FROM app.content_change h
        WHERE h.content_id = c.id AND h.revision > COALESCE(c.followed, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.content_checkpoint s
        WHERE s.content_id = c.id AND s.revision > COALESCE(c.followed, -1)
       UNION ALL
       SELECT c.markdown
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
      JOIN target f ON f.id = i.id
      LEFT JOIN app.page g ON g.id = c.id
      LEFT JOIN app.board b ON b.id = c.id
     WHERE c.workspace_id IN (SELECT t.workspace_id FROM target t) AND c.workspace_id = f.workspace_id
       AND (c.followed IS NULL OR c.followed < c.revision)
    UNION ALL
    SELECT m.file_id, 'task', t.id, tp.project_id,
           CASE m.source WHEN 'task_comment' THEN 'comment' WHEN 'task_version' THEN 'earlier_version' ELSE 'content' END,
           t.deleted_at IS NOT NULL
      FROM named m JOIN app.task t ON t.id = m.object_id LEFT JOIN app.task_project tp ON tp.task_id = t.id
     WHERE m.source IN ('task', 'task_text', 'task_version', 'task_comment')
    UNION ALL
    SELECT m.file_id, 'task', t.id, tp.project_id, 'content', t.deleted_at IS NOT NULL
      FROM target f JOIN app.file_mention m ON m.file_id = f.id AND m.source = 'field_value'
      JOIN app.field_value v ON v.id = m.part::uuid
      JOIN app.task t ON t.id = v.task_id
      LEFT JOIN LATERAL (
        SELECT x.project_id FROM app.task_project x WHERE v.private_in IS NULL AND x.task_id = t.id
        UNION ALL
        SELECT pl.id FROM app.place pl WHERE pl.id = ANY (v.private_in)) tp ON true
     WHERE v.private_in IS NULL OR tp.project_id IS NOT NULL
    UNION ALL
    SELECT m.file_id, 'entry', e.id, e.base_id,
           CASE m.source WHEN 'entry_comment' THEN 'comment' WHEN 'entry_change' THEN 'earlier_version' ELSE 'content' END,
           e.deleted_at IS NOT NULL OR t.deleted_at IS NOT NULL
      FROM named m JOIN app.base_entry_with_trash e ON e.id = m.object_id
      JOIN app.base_table_with_trash t ON t.id = e.table_id
     WHERE m.source IN ('entry', 'entry_text', 'entry_comment', 'entry_change')
    UNION ALL
    SELECT m.file_id, 'page', p.id, p.place_id,
           CASE m.source WHEN 'page_version' THEN 'earlier_version' ELSE 'content' END, p.deleted_at IS NOT NULL
      FROM named m JOIN app.page p ON p.id = m.object_id
     WHERE m.source IN ('page', 'page_version', 'field_value')
    UNION ALL
    SELECT m.file_id, 'board', b.id, b.place_id,
           CASE m.source WHEN 'board_version' THEN 'earlier_version' ELSE 'content' END, b.deleted_at IS NOT NULL
      FROM named m JOIN app.board b ON b.id = m.object_id
     WHERE m.source IN ('board', 'board_link', 'board_version')
    UNION ALL
    SELECT m.file_id, 'app', a.id, a.base_id, 'content', a.deleted_at IS NOT NULL
      FROM named m JOIN app.base_app a ON a.id = m.object_id
     WHERE m.source = 'app'
    UNION ALL
    -- The last version is the one that is published.
    SELECT m.file_id, 'app', a.id, a.base_id,
           CASE WHEN m.part = (SELECT max(v.number)::text FROM app.base_app_version v WHERE v.app_id = a.id)
                THEN 'content' ELSE 'earlier_version' END, a.deleted_at IS NOT NULL
      FROM target f JOIN app.file_mention m ON m.file_id = f.id AND m.source = 'app_version'
      JOIN app.base_app a ON a.id = m.object_id
    UNION ALL
    SELECT m.file_id, 'project', p.id, p.id, 'content', false
      FROM named m JOIN app.project p ON p.id = m.object_id
     WHERE m.source = 'field_value'
    UNION ALL
    -- Texts of places and of what belongs to them as a whole, of which there are few.
    SELECT f.id, x.kind, x.id, x.place_id, 'content', false
      FROM (
        SELECT 'project' AS kind, p.id, p.id AS place_id, p.workspace_id, p.description || p.web_links::text AS body
          FROM app.project p
        UNION ALL
        SELECT 'project', d.project_id, d.project_id, d.workspace_id, d.default_value::text
          FROM app.project_field d WHERE d.default_value IS NOT NULL
        UNION ALL
        -- A field of the whole workspace lies in no place.
        SELECT CASE WHEN d.project_id IS NULL THEN 'workspace' ELSE 'project' END,
               COALESCE(d.project_id, d.workspace_id), d.project_id, d.workspace_id, d.description
          FROM app.field_definition d
        UNION ALL
        SELECT 'teamspace', t.id, t.id, t.workspace_id, t.description FROM app.teamspace t
        UNION ALL
        SELECT 'base', b.id, b.id, b.workspace_id, b.description FROM app.base b
        UNION ALL
        SELECT 'base', t.base_id, t.base_id, t.workspace_id, t.description FROM app.base_table_with_trash t
        UNION ALL
        SELECT 'base', d.base_id, d.base_id, d.workspace_id, concat(d.description, d.default_value)
          FROM app.base_field_with_trash d
        UNION ALL
        SELECT 'base', n.base_id, n.base_id, n.workspace_id, n.label FROM app.base_button n
        UNION ALL
        -- Not a view that somebody has for themselves.
        SELECT 'base', v.base_id, v.base_id, v.workspace_id, v.options::text FROM app.base_view v WHERE v.shared
        UNION ALL
        SELECT 'app', a.id, a.base_id, a.workspace_id, a.description FROM app.base_app a
        UNION ALL
        SELECT pl.kind, pl.id, pl.id, r.workspace_id, concat(r.published, r.draft)
          FROM app.automation r JOIN app.place pl ON pl.id = r.place_id
      ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
      JOIN target f ON f.id = i.id AND f.workspace_id = x.workspace_id
     WHERE x.workspace_id IN (SELECT t.workspace_id FROM target t)
    UNION ALL
    -- How a page shows a table of a base is a matter of the page, which may be a private one.
    SELECT f.id, 'page', p.id, p.place_id, 'content', p.deleted_at IS NOT NULL
      FROM app.base_page_view v JOIN app.page p ON p.id = v.page_id
     CROSS JOIN LATERAL app.ids_in(v.options::text) AS i (id)
      JOIN target f ON f.id = i.id AND f.workspace_id = v.workspace_id
     WHERE v.workspace_id IN (SELECT t.workspace_id FROM target t)
    UNION ALL
    SELECT f.id, 'page', p.id, p.place_id, 'content', p.deleted_at IS NOT NULL
      FROM app.base_page_form v JOIN app.page p ON p.id = v.page_id
     CROSS JOIN LATERAL app.ids_in(v.settings::text) AS i (id)
      JOIN target f ON f.id = i.id AND f.workspace_id = v.workspace_id
     WHERE v.workspace_id IN (SELECT t.workspace_id FROM target t)
    UNION ALL
    -- As in app.files_of_pages.
    SELECT DISTINCT o.file_id, 'import', m.id, m.place_id, 'pending', false
      FROM target f JOIN app.page_import_origin o ON o.file_id = f.id
      JOIN app.page_import m ON m.place_id = o.place_id AND m.source = o.source
      JOIN app.page_import_item t ON t.import_id = m.id AND t.step = 'content'
    UNION ALL
    -- An import into a base makes the files first and lets the entries name them in the end.
    SELECT o.file_id, 'import', m.id, m.base_id, 'pending', false
      FROM target f JOIN app.base_import_origin o ON o.file_id = f.id
      JOIN app.base_import m ON m.base_id = o.base_id AND m.source = o.source AND m.status <> 'executed'
     WHERE EXISTS (SELECT 1 FROM app.base_import_item t WHERE t.import_id = m.id AND t.step <> 'done')
    UNION ALL
    -- As long as their session lasts, guests put images on the board and take back that they have removed one.
    SELECT o.file_id, 'board', b.id, b.place_id, 'pending', b.deleted_at IS NOT NULL
      FROM target f JOIN app.board_guest_file o ON o.file_id = f.id AND o.guest_id IS NOT NULL AND NOT o.kept
      JOIN app.board b ON b.id = o.board_id
    UNION ALL
    SELECT o.file_id, 'board', b.id, b.place_id, 'pending', b.deleted_at IS NOT NULL
      FROM app.board_guest_removed_file o JOIN target f ON f.id = o.file_id JOIN app.board b ON b.id = o.board_id
  )
  SELECT u.file_id, u.kind, u.object_id, u.place_id,
         CASE WHEN u.deleted OR x.place_id IS NOT NULL THEN 'trash' ELSE u.reason END, u.also
    FROM (
      SELECT *, NULL::uuid[] AS also FROM used
      UNION ALL
      -- Whoever does not see all bases that a formula reads does not see the formula.
      SELECT f.id, 'base', m.base_id, m.base_id, 'content', false, m.bases
        FROM app.base_formula_with_trash m CROSS JOIN LATERAL app.ids_in(m.source) AS i (id)
        JOIN target f ON f.id = i.id AND f.workspace_id = m.workspace_id
       WHERE m.workspace_id IN (SELECT t.workspace_id FROM target t)
    ) u LEFT JOIN app.trashed_place x ON x.place_id = u.place_id
$$;

-- As before, with the former versions.
CREATE OR REPLACE FUNCTION app.purge_workspace(ws uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Each of them takes many small rows along.
  most_objects CONSTANT integer := greatest(most / 5, 1);
  target      app.deleted_workspace;
  batch       uuid[];
  inner_place app.place;
BEGIN
  PERFORM app.only_for_worker();
  -- Whoever takes it back holds it too. Every statement below sees what they did.
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  SELECT * INTO target FROM app.deleted_workspace d
   WHERE d.workspace_id = ws
     AND (d.purge_started_at IS NOT NULL OR app.workspace_deletion_until(d.deleted_at) <= now());
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF target.purge_started_at IS NULL THEN
    -- Long over, although the worker looks every hour: none ran, or this is a backup from before somebody took it back.
    -- So the owners hear of it again and have a whole week, see app.purge_area. app.account_event tells when it was.
    IF app.workspace_deletion_until(target.deleted_at) < now() - interval '6 hours' THEN
      UPDATE app.deleted_workspace d
         SET deleted_at = d.deleted_at + (now() + interval '7 days' - app.workspace_deletion_until(d.deleted_at))
       WHERE d.workspace_id = ws;
      DELETE FROM app.notification n WHERE n.workspace_id = ws AND n.event = 'workspace_deleted';
      PERFORM app.tell_workspace_owners(ws, 'workspace_deleted');
      RETURN false;
    END IF;
    UPDATE app.deleted_workspace d SET purge_started_at = now() WHERE d.workspace_id = ws;
    PERFORM app.purge_workspace_jobs(ws);
    -- For app.purge_workspace_tokens, when the places are gone.
    INSERT INTO app.purged (id, workspace_id) SELECT pl.id, ws FROM app.place pl WHERE pl.workspace_id = ws
      ON CONFLICT DO NOTHING;
    WITH gone AS (
      DELETE FROM app.public_base b WHERE b.workspace_id = ws RETURNING b.id, b.table_id
    ), noted AS (
      DELETE FROM app.public_base_change c USING gone WHERE c.table_id = gone.table_id
    )
    DELETE FROM app.public_base_ended e USING gone WHERE e.id = gone.id;
    RETURN true;
  END IF;

  IF target.emptied_at IS NOT NULL THEN
    -- Nothing hangs on these.
    IF app.purge_rows(ARRAY[
         ['audit_item', 'x.workspace_id = ANY ($1)'],
         ['audit_entry', 'x.workspace_id = ANY ($1)'],
         ['change', 'x.workspace_id = ANY ($1)'],
         ['search_word', 'x.workspace_id = ANY ($1)'],
         ['purged', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most * 10) THEN
      RETURN true;
    END IF;
    DELETE FROM app.workspace w WHERE w.id = ws;
    INSERT INTO app.account_event (workspace_id, action) VALUES (ws, 'workspace_purged');
    RETURN false;
  END IF;

  -- Imports, so that none that still runs adds anything.
  batch := ARRAY(
    SELECT i.id FROM app.place pl JOIN app.base_import i ON i.base_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT i.id FROM app.place pl JOIN app.page_import i ON i.place_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT i.id FROM app.place pl JOIN app.task_import i ON i.project_id = pl.id WHERE pl.workspace_id = ws);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['base_import_link', 'x.import_id = ANY ($1)'],
      ['base_import_item', 'x.import_id = ANY ($1)'],
      ['page_import_item', 'x.import_id = ANY ($1)'],
      ['task_import_item', 'x.import_id = ANY ($1)'],
      ['base_import', 'x.id = ANY ($1)'],
      ['page_import', 'x.id = ANY ($1)'],
      ['task_import', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(
    SELECT a.id FROM app.place pl JOIN app.automation a ON a.place_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT w.id FROM app.place pl JOIN app.webhook w ON pl.id IN (w.project_id, w.base_id) WHERE pl.workspace_id = ws);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['automation_run', 'x.automation_id = ANY ($1)'],
      ['automation_version', 'x.automation_id = ANY ($1)'],
      ['webhook_delivery', 'x.webhook_id = ANY ($1)'],
      ['automation', 'x.id = ANY ($1)'],
      ['webhook', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(SELECT l.id FROM app.base_history_line l WHERE l.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['base_undo_entry', 'x.undo_id IN (SELECT u.id FROM app.base_undo u WHERE u.line_id = ANY ($1))'],
      ['base_history_part', 'x.line_id = ANY ($1)'],
      ['base_history_change', 'x.line_id = ANY ($1)'],
      ['base_history_line', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(
    SELECT e.id FROM app.place pl
      JOIN app.base_table_with_trash t ON t.base_id = pl.id
      JOIN app.base_entry_with_trash e ON e.table_id = t.id
     WHERE pl.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['base_entry_link_with_trash', 'x.entry_id = ANY ($1)'],
         ['base_entry_link_with_trash', 'x.target_entry_id = ANY ($1)'],
         ['base_comment', 'x.entry_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.base_entry_with_trash e WHERE e.id = ANY (batch);
      DELETE FROM app.search_waiting_entry s WHERE s.entry_id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT t.id FROM app.task t WHERE t.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['task_history', 'x.task_id = ANY ($1)'],
         ['task_version_actor', 'x.task_id = ANY ($1)'],
         ['task_version', 'x.task_id = ANY ($1)'],
         ['task_description_change', 'x.task_id = ANY ($1)'],
         ['task_comment', 'x.task_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.task t WHERE t.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  IF EXISTS (SELECT 1 FROM app.page p WHERE p.workspace_id = ws) THEN
    PERFORM app.lock_page_tree(ws);
    -- Those without a page below, so that every call finds some.
    batch := ARRAY(
      SELECT p.id FROM app.page p
       WHERE p.workspace_id = ws AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = p.id) LIMIT most_objects);
    IF NOT app.purge_rows(ARRAY[
         ['page_change', 'x.page_id = ANY ($1)'],
         ['page_version_actor', 'x.page_id = ANY ($1)'],
         -- The page needs the one that has its title.
         ['page_version', 'x.page_id = ANY ($1) AND x.number <> (SELECT p.title_version FROM app.page p WHERE p.id = x.page_id)']],
         batch, most) THEN
      DELETE FROM app.page p WHERE p.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT b.id FROM app.board b WHERE b.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['board_change', 'x.board_id = ANY ($1)'],
         ['board_version_actor', 'x.board_id = ANY ($1)'],
         ['board_version', 'x.board_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.board b WHERE b.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT f.id FROM app.file f WHERE f.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['file_version', 'x.file_id = ANY ($1) AND x.number <> (SELECT f.version FROM app.file f WHERE f.id = x.file_id)']],
         batch, most) THEN
      DELETE FROM app.file f WHERE f.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT t.id FROM app.template t WHERE t.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[['template_part', 'x.template_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.template t WHERE t.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT c.id FROM app.chat_channel c WHERE c.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['chat_message', 'x.channel_id = ANY ($1)'],
         ['chat_channel_member', 'x.channel_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.chat_channel c WHERE c.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  -- What is in a personal area before the area.
  SELECT pl.* INTO inner_place FROM app.place pl WHERE pl.workspace_id = ws ORDER BY pl.kind = 'personal', pl.id LIMIT 1;
  IF FOUND THEN
    IF NOT app.purge_rows(ARRAY[
         ['base_app_version', 'x.app_id IN (SELECT a.id FROM app.base_app a WHERE a.base_id = ANY ($1))'],
         ['base_import_origin', 'x.base_id = ANY ($1)'],
         ['page_import_origin', 'x.place_id = ANY ($1)']], ARRAY[inner_place.id], most) THEN
      EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', inner_place.kind) USING inner_place.id;
    END IF;
    RETURN true;
  END IF;

  IF app.purge_rows(ARRAY[
       ['file_upload', 'x.workspace_id = ANY ($1)'],
       ['link_preview', 'x.workspace_id = ANY ($1)'],
       ['search_entry', 'x.workspace_id = ANY ($1)'],
       ['search_trash_entry', 'x.workspace_id = ANY ($1)'],
       ['notification', 'x.workspace_id = ANY ($1)'],
       ['inspection_event', 'x.workspace_id = ANY ($1)'],
       ['inspection', 'x.workspace_id = ANY ($1)'],
       ['invitation', 'x.workspace_id = ANY ($1)'],
       ['file_finding', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most)
     OR app.purge_rows(ARRAY[['workspace_member', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most_objects) THEN
    RETURN true;
  END IF;

  PERFORM app.purge_workspace_tokens(ws);
  -- Again, for what arose meanwhile.
  PERFORM app.purge_workspace_jobs(ws);
  -- Where app.remove_unused_words is. It starts over.
  UPDATE app.search_word_round r SET workspace_id = DEFAULT, word = DEFAULT WHERE r.workspace_id = ws;
  UPDATE app.deleted_workspace d SET emptied_at = now() WHERE d.workspace_id = ws;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.note_publication() FROM PUBLIC;

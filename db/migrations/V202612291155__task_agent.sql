-- The agent that is to do a task, next to the person in charge. It is one of whoever enters it, and everybody who sees
-- the task sees its name and whose it is. Entering it claims nothing.
--
-- An agent may edit a task while its account may and one of its valid tokens writes there. Without any valid token it is
-- not connected yet, or between two tokens, and only its account counts. Once it may not, the task has no agent any more,
-- like nobody is in charge of what they may not edit. A place or workspace in the
-- trash changes nothing about that, because it may come back.

ALTER TABLE app.task ADD COLUMN agent_id uuid REFERENCES app.agent (id) ON DELETE SET NULL;
CREATE INDEX task_agent_id_idx ON app.task (agent_id) WHERE agent_id IS NOT NULL;

-- ------------------------------------------------------------------------------------- what an agent may do

-- Whether one of its valid tokens may edit in the project, or it has none. As app.acting_token_covers. Internal, like the
-- next one.
CREATE FUNCTION app.agent_covers(of_agent uuid, p uuid, ws uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.api_token k
     WHERE k.agent_id = of_agent AND k.revoked_at IS NULL AND NOT k.read_only
       AND k.projects_level IN ('edit', 'manage')
       AND (k.workspace_ids IS NULL OR ws = ANY (k.workspace_ids) OR p = ANY (k.project_ids))
       AND NOT (k.excludes_personal AND app.is_private_place(p)))
    OR NOT EXISTS (SELECT 1 FROM app.api_token k WHERE k.agent_id = of_agent AND k.revoked_at IS NULL)
$$;

-- Whether it may still edit the task. In a deleted workspace nobody has a right, so only its tokens count there.
CREATE FUNCTION app.agent_keeps_task(of_agent uuid, t uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.task_project tp JOIN app.agent a ON a.id = of_agent AND a.deleted_at IS NULL
     WHERE tp.task_id = t AND tp.grants
       AND app.agent_covers(a.id, tp.project_id, tp.workspace_id)
       AND (app.is_workspace_deleted(tp.workspace_id)
         OR tp.project_id IN (SELECT x.place_id FROM app.account_places_with_trash(a.user_id, 'project.edit') x)))
$$;
REVOKE EXECUTE ON FUNCTION app.agent_covers(uuid, uuid, uuid), app.agent_keeps_task(uuid, uuid) FROM PUBLIC;

-- Which agents the acting account can enter for a task in these places: its own, a token only the one it belongs to.
CREATE FUNCTION app.assignable_agents(places uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id FROM app.agent a
   WHERE a.user_id = app.acting_account() AND a.deleted_at IS NULL
     AND (app.acting_token() IS NULL
       OR a.id = (SELECT k.agent_id FROM app.api_token k WHERE k.id = app.acting_token()))
     AND EXISTS (
       SELECT 1 FROM app.place pl
        WHERE pl.id = ANY (places) AND app.agent_covers(a.id, pl.id, pl.workspace_id)
          AND app.account_has_place_permission(a.user_id, pl.id, 'project.edit'))
$$;

-- What others learn of an agent, only for a task that names it now or, for whoever reads its history, once did.
CREATE FUNCTION app.shown_agent(of_agent uuid, t uuid) RETURNS json
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT json_build_object('id', a.id, 'name', a.name, 'account', json_build_object('id', u.id, 'name', u.name))
    FROM app.agent a JOIN app.auth_user u ON u.id = a.user_id
   WHERE a.id = of_agent
     AND (EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.agent_id = of_agent)
            AND (app.has_task_permission(t, 'project.view') OR app.has_task_trash_permission(t))
       OR app.has_task_permission(t, 'project.history')
            AND EXISTS (SELECT 1 FROM app.task_history h
                         WHERE h.task_id = t AND h.field = 'agent'
                           AND to_jsonb(of_agent) IN (h.old_value, h.new_value)))
$$;

-- ------------------------------------------------------------------------------------- entering and removing

-- Entering takes the lock of whoever may lose the right meanwhile, see app.release_agents. Without that right the task
-- gets no agent, like nobody in charge.
CREATE FUNCTION app.check_task_agent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  former CONSTANT uuid := CASE WHEN TG_OP = 'UPDATE' THEN OLD.agent_id END;
  acting CONSTANT uuid := (SELECT k.agent_id FROM app.api_token k WHERE k.id = app.acting_token());
BEGIN
  IF NEW.agent_id IS NOT DISTINCT FROM former THEN
    RETURN NEW;
  END IF;
  -- A token takes out another one only where that has lost the right, such as in a task that it moves away.
  IF app.acting_token() IS NOT NULL AND former IS NOT NULL AND former IS DISTINCT FROM acting
     AND (NEW.agent_id IS NOT NULL OR app.agent_keeps_task(former, NEW.id)) THEN
    RAISE EXCEPTION 'only a person replaces or removes another agent' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.agent_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.agent a WHERE a.id = NEW.agent_id AND a.user_id = app.acting_account())
     OR (app.acting_token() IS NOT NULL AND NEW.agent_id IS DISTINCT FROM acting) THEN
    RAISE EXCEPTION 'only an own agent can be entered' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_assignee(app.acting_account());
  IF NEW.agent_id NOT IN (
    SELECT app.assignable_agents(ARRAY(
      SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = NEW.id AND tp.grants))) THEN
    NEW.agent_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER task_agent BEFORE INSERT OR UPDATE OF agent_id ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.check_task_agent();

-- ------------------------------------------------------------------------------------- losing the right

-- Takes the agents out of these tasks, with their history, on request only those of one account. Returns which it were.
-- Internal, like the next one.
CREATE FUNCTION app.clear_agents(tasks uuid[], of_account uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  cleared uuid[];
BEGIN
  WITH named AS MATERIALIZED (
    SELECT t.id, t.workspace_id, t.agent_id FROM app.task t
     WHERE t.id = ANY (tasks) AND t.agent_id IS NOT NULL
       AND (of_account IS NULL OR t.agent_id IN (SELECT a.id FROM app.agent a WHERE a.user_id = of_account))
     ORDER BY t.id FOR UPDATE
  ), gone AS (
    UPDATE app.task t SET agent_id = NULL FROM named n WHERE t.id = n.id
  ), entries AS (
    INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
    SELECT n.id, n.workspace_id, 'agent', to_jsonb(n.agent_id) FROM named n ORDER BY n.id
  )
  SELECT COALESCE(array_agg(n.id ORDER BY n.id), '{}') INTO cleared FROM named n;
  RETURN cleared;
END;
$$;

-- The same for all tasks that the agents of the account may no longer edit, or could edit in these places only. Under
-- app.lock_assignee. app.record_released_tasks tells of it, once nothing waits for a lock any more.
CREATE FUNCTION app.release_agents(account uuid, places uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  edited CONSTANT uuid[] := ARRAY(SELECT x.place_id FROM app.account_places_with_trash(account, 'project.edit') x);
  cleared uuid[];
BEGIN
  cleared := app.clear_agents(ARRAY(
    SELECT t.id FROM app.agent a JOIN app.task t ON t.agent_id = a.id
     WHERE a.user_id = account
       -- As app.agent_keeps_task, for many tasks.
       AND NOT EXISTS (
         SELECT 1 FROM app.task_project tp
          WHERE a.deleted_at IS NULL AND tp.task_id = t.id AND tp.grants AND tp.project_id <> ALL (places)
            AND (tp.project_id = ANY (edited) OR app.is_workspace_deleted(tp.workspace_id))
            AND app.agent_covers(a.id, tp.project_id, tp.workspace_id))
       -- That goes with its tasks.
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                        WHERE d.workspace_id = t.workspace_id AND d.purge_started_at IS NOT NULL)), account);
  IF cardinality(cleared) > 0 THEN
    PERFORM set_config('buketz.released_tasks',
      (COALESCE(NULLIF(current_setting('buketz.released_tasks', true), '')::uuid[], '{}') || cleared)::text,
      true);
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.clear_agents(uuid[], uuid), app.release_agents(uuid, uuid[]) FROM PUBLIC;

-- For operations that change the projects of tasks, after that and under the locks of these tasks: takes out the agents
-- that may no longer edit theirs and returns those tasks. The caller tells of it.
CREATE FUNCTION app.release_task_agents(tasks uuid[]) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT unnest(app.clear_agents(ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.id = ANY (tasks) AND t.agent_id IS NOT NULL AND NOT app.agent_keeps_task(t.agent_id, t.id)), NULL))
$$;

-- As before, and so do the agents of the account.
CREATE OR REPLACE FUNCTION app.release_place_tasks(account uuid, places uuid[]) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.release_tasks(account, ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.assignee_id = account
       AND EXISTS (SELECT 1 FROM app.task_project tp
                    WHERE tp.task_id = t.id AND tp.grants AND tp.project_id = ANY (places))
       AND NOT EXISTS (SELECT 1 FROM app.task_project tp
                        WHERE tp.task_id = t.id AND tp.grants AND tp.project_id <> ALL (places)
                          AND app.account_has_place_permission(account, tp.project_id, 'project.edit'))));
  SELECT app.release_agents(account, places);
$$;

-- As app.release_owned_tasks. Those of its personal area are up to app.release_area.
CREATE FUNCTION app.release_owned_agents() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id)
     AND NOT (TG_OP = 'UPDATE' AND app.role_has_permission(NEW.role_id, 'places.manage')) THEN
    PERFORM app.lock_assignee(OLD.user_id);
    PERFORM app.release_agents(OLD.user_id, ARRAY(
      SELECT pl.id FROM app.place pl
       WHERE pl.workspace_id = OLD.workspace_id AND pl.kind = 'project' AND pl.area_id IS NULL
         AND NOT (TG_OP = 'UPDATE' AND pl.id = ANY (ARRAY(
           SELECT r.place_id FROM app.place_roles(OLD.user_id) r
            WHERE app.role_has_permission(r.role_id, 'project.edit'))))));
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER workspace_member_agents BEFORE DELETE OR UPDATE ON app.workspace_member
  FOR EACH ROW WHEN (app.role_has_permission(OLD.role_id, 'places.manage'))
  EXECUTE FUNCTION app.release_owned_agents();

-- A token that reaches less or is revoked beside others, the first one of an agent, and the end of an agent. The first
-- row of a statement finds what all of them lose, so none waits for a task once another has locked something else. By
-- its name it comes before the triggers that lock the sequence of a workspace.
CREATE FUNCTION app.release_token_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Only app.delete_account changes a hash. Its memberships end later, when it has locked the sequences.
  leaving boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'api_token' THEN
    leaving := OLD.token_hash IS DISTINCT FROM NEW.token_hash;
  END IF;
  PERFORM app.lock_assignee(NEW.user_id);
  PERFORM app.release_agents(NEW.user_id, CASE WHEN leaving THEN
    ARRAY(SELECT x.place_id FROM app.account_places_with_trash(NEW.user_id, 'project.edit') x) ELSE '{}' END);
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_agent_connected AFTER INSERT ON app.api_token
  FOR EACH ROW EXECUTE FUNCTION app.release_token_tasks();
CREATE TRIGGER api_token_agent_released AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    OLD.revoked_at IS DISTINCT FROM NEW.revoked_at OR OLD.read_only IS DISTINCT FROM NEW.read_only
    OR OLD.workspace_ids IS DISTINCT FROM NEW.workspace_ids OR OLD.project_ids IS DISTINCT FROM NEW.project_ids
    OR OLD.excludes_personal IS DISTINCT FROM NEW.excludes_personal
    OR OLD.projects_level IS DISTINCT FROM NEW.projects_level OR OLD.token_hash IS DISTINCT FROM NEW.token_hash)
  EXECUTE FUNCTION app.release_token_tasks();
CREATE TRIGGER agent_released AFTER UPDATE ON app.agent
  FOR EACH ROW WHEN (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION app.release_token_tasks();
-- At the end of the transaction, because this may be only the beginning, as in app.delete_account.
CREATE CONSTRAINT TRIGGER api_token_connected AFTER INSERT ON app.api_token
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.record_released_tasks();
CREATE CONSTRAINT TRIGGER api_token_released AFTER UPDATE ON app.api_token
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (
    OLD.revoked_at IS DISTINCT FROM NEW.revoked_at OR OLD.read_only IS DISTINCT FROM NEW.read_only
    OR OLD.workspace_ids IS DISTINCT FROM NEW.workspace_ids OR OLD.project_ids IS DISTINCT FROM NEW.project_ids
    OR OLD.excludes_personal IS DISTINCT FROM NEW.excludes_personal
    OR OLD.projects_level IS DISTINCT FROM NEW.projects_level OR OLD.token_hash IS DISTINCT FROM NEW.token_hash)
  EXECUTE FUNCTION app.record_released_tasks();
CREATE CONSTRAINT TRIGGER agent_recorded AFTER UPDATE ON app.agent
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION app.record_released_tasks();

-- As before, and no agent holds such a task either.
CREATE OR REPLACE FUNCTION app.purge_place_content(p uuid, ws uuid, deleted_by uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  batch uuid[];
  shown uuid[];
  assignee record;
  released uuid[] := '{}';
BEGIN
  batch := ARRAY(SELECT tp.task_id FROM app.task_project tp WHERE tp.project_id = p LIMIT most);
  IF cardinality(batch) > 0 THEN
    -- Another project of a task may be deleted for good, or lose the task, at the same time: the last
    -- one takes the task along.
    PERFORM 1 FROM app.task t WHERE t.id = ANY (batch) ORDER BY t.id FOR UPDATE;
    DELETE FROM app.task t
     WHERE t.id = ANY (batch) AND NOT EXISTS (
       SELECT 1 FROM app.task_project o WHERE o.task_id = t.id AND o.project_id <> p);
    shown := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                    WHERE tp.task_id = ANY (batch) AND NOT tp.grants);
    -- As if whoever deleted the project took the tasks out of it: where it was the last one of the team, those in
    -- personal areas that this person does not see end with it, see app.set_task_grants.
    PERFORM set_config('buketz.acting_account', COALESCE(deleted_by::text, ''), true);
    DELETE FROM app.task_project tp WHERE tp.project_id = p AND tp.task_id = ANY (batch);
    PERFORM set_config('buketz.acting_account', '', true);
    DELETE FROM app.task t
     WHERE t.id = ANY (batch) AND NOT EXISTS (SELECT 1 FROM app.task_project o WHERE o.task_id = t.id);

    -- Nobody holds a task that they can edit nowhere any more.
    FOR assignee IN
      SELECT t.assignee_id AS id, array_agg(t.id ORDER BY t.id) AS tasks FROM app.task t
       WHERE t.id = ANY (batch) AND t.assignee_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM app.account_places_with_trash(t.assignee_id, 'project.edit') a
           JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id AND tp.grants)
       GROUP BY t.assignee_id ORDER BY t.assignee_id
    LOOP
      PERFORM app.release_tasks(assignee.id, assignee.tasks);
      released := released || assignee.tasks;
    END LOOP;
    released := released || ARRAY(SELECT app.release_task_agents(batch));
    PERFORM set_config('buketz.released_tasks', '', true);
    -- In a personal area alone now, so they are back there, and what they block or are part of notices it.
    shown := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                    WHERE tp.task_id = ANY (shown) AND tp.grants AND app.is_private_place(tp.project_id));
    PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
       FROM (SELECT x.id, x.version FROM app.task x
              WHERE x.deleted_at IS NULL AND x.id IN (
                SELECT unnest(released || shown)
                UNION SELECT blocker_id FROM app.task_dependency WHERE task_id = ANY (shown)
                UNION SELECT task_id FROM app.task_dependency WHERE blocker_id = ANY (shown)
                UNION SELECT parent_id FROM app.task_parent WHERE task_id = ANY (shown)
                UNION SELECT task_id FROM app.task_parent WHERE parent_id = ANY (shown))
              ORDER BY x.id) t;
    RETURN true;
  END IF;

  IF EXISTS (SELECT 1 FROM app.page g WHERE g.place_id = p) THEN
    PERFORM app.lock_page_tree(ws);
    -- Those without a page below, so that every call finds some.
    batch := ARRAY(
      SELECT l.id FROM app.page l
       WHERE l.place_id = p AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM app.page_editor e WHERE e.page_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM app.page_share s WHERE s.page_id = l.id)
       LIMIT most);
    IF cardinality(batch) = 0 THEN
      batch := ARRAY(
        SELECT l.id FROM app.page l
         WHERE l.place_id = p AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = l.id)
         LIMIT 1);
    END IF;
    DELETE FROM app.page g WHERE g.id = ANY (batch);
    RETURN true;
  END IF;

  DELETE FROM app.board b WHERE b.id IN (SELECT x.id FROM app.board x WHERE x.place_id = p LIMIT most);
  IF FOUND THEN
    RETURN true;
  END IF;

  batch := ARRAY(SELECT f.id FROM app.file f WHERE f.place_id = p LIMIT most);
  IF cardinality(batch) > 0 THEN
    PERFORM 1 FROM app.file f WHERE f.id = ANY (batch) ORDER BY f.id FOR UPDATE;
    DELETE FROM app.file f WHERE f.id = ANY (batch);
    RETURN true;
  END IF;

  DELETE FROM app.base_entry_with_trash b
   WHERE b.id IN (SELECT e.id FROM app.base_entry_with_trash e WHERE e.base_id = p LIMIT most);
  IF FOUND THEN
    RETURN true;
  END IF;

  -- What only a project in a personal area knew of a task of the team, see app.is_hidden_value.
  DELETE FROM app.field_value v WHERE v.private_in IS NOT NULL AND v.private_in = ARRAY[p];
  UPDATE app.field_value v SET private_in = array_remove(v.private_in, p)
   WHERE v.private_in IS NOT NULL AND p = ANY (v.private_in);
  RETURN false;
END;
$$;

-- Handing projects over decides anew who edits in them, see app.hand_over_projects_outside_agents. That has told the
-- others of the change, and under app.lock_handover nothing waits for a task any more.
ALTER FUNCTION app.hand_over_projects(uuid[], uuid[], uuid, uuid) RENAME TO hand_over_projects_outside_agents;
REVOKE EXECUTE ON FUNCTION app.hand_over_projects_outside_agents(uuid[], uuid[], uuid, uuid) FROM PUBLIC;
CREATE FUNCTION app.hand_over_projects(projects uuid[], managers uuid[], new_group uuid, group_role uuid)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  cleared uuid[];
BEGIN
  PERFORM app.hand_over_projects_outside_agents(projects, managers, new_group, group_role);
  cleared := ARRAY(SELECT app.release_task_agents(ARRAY(
    SELECT DISTINCT tp.task_id FROM app.task_project tp WHERE tp.project_id = ANY (projects))));
  PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
     FROM (SELECT x.id, x.version FROM app.task x
            WHERE x.id = ANY (cleared) AND x.deleted_at IS NULL ORDER BY x.id) t;
END;
$$;

-- As before, and the answers that are kept for a repeated request name none of its agents any more.
CREATE OR REPLACE FUNCTION app.forget_agents() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone CONSTANT text := 'Gelöschtes Token';
  -- As tasks show them, see app.shown_agent.
  shown CONSTANT text := '"agent":{"id":"%s","name":%s';
  stored record;
  named record;
  answer text;
BEGIN
  FOR stored IN
    SELECT k.account_id, k.token_id, k.key, k.response_body FROM app.idempotency_key k
     WHERE k.response_body LIKE '%"agent":{%' AND k.response_body LIKE '%' || NEW.id || '%'
     ORDER BY k.account_id, k.token_id, k.key FOR UPDATE
  LOOP
    answer := stored.response_body;
    FOR named IN SELECT a.id, a.name FROM app.agent a WHERE a.user_id = NEW.id LOOP
      answer := replace(answer, format(shown, named.id, to_json(named.name)), format(shown, named.id, to_json(gone)));
    END LOOP;
    UPDATE app.idempotency_key k SET response_body = answer
     WHERE k.account_id = stored.account_id AND k.token_id IS NOT DISTINCT FROM stored.token_id
       AND k.key = stored.key;
  END LOOP;
  UPDATE app.agent SET name = gone, description = '', deleted_at = COALESCE(deleted_at, now()) WHERE user_id = NEW.id;
  UPDATE app.api_token SET label = gone WHERE user_id = NEW.id;
  RETURN NULL;
END;
$$;

-- ------------------------------------------------------------------------------------- finding tasks

-- As before, with the agent.
CREATE OR REPLACE VIEW app.visible_task AS
  SELECT t.id, t.workspace_id, t.status_id, t.type_id, t.priority, t.assignee_id,
         t.deadline_date, t.deadline_at, t.milestone, t.created_at, t.updated_at,
         blocked.task_id IS NOT NULL AS blocked,
         claim.task_id IS NOT NULL AS claimed,
         parent.task_id IS NOT NULL AS has_parent,
         label.task_id IS NOT NULL AS has_label,
         t.agent_id
    FROM app.task t
    -- As app.is_task_blocked: tasks that are concealed, deleted or away counted in the same way.
    LEFT JOIN (SELECT DISTINCT d.task_id
                 FROM app.task_dependency d
                 JOIN app.task b ON b.id = d.blocker_id
                 JOIN app.task_status s ON s.id = b.status_id
                WHERE s.category = 'open'
                  AND (b.deleted_at IS NULL AND EXISTS (
                      SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                       WHERE tp.task_id = b.id AND tp.grants
                         AND tp.project_id <> ALL (ARRAY(SELECT z.place_id FROM app.trashed_place z))
                         AND (pl.area_id IS NULL OR pl.id IN (SELECT app.places_with_permission('project.view'))))
                    OR EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = b.id)
                       AND NOT EXISTS (SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                                        WHERE tp.task_id = b.id
                                          AND (pl.area_id IS NULL
                                            OR pl.id IN (SELECT app.places_with_permission('project.view'))
                                            OR pl.id IN (SELECT app.deleted_places_in_view()))))
              ) blocked ON blocked.task_id = t.id
    LEFT JOIN app.task_claim claim
           ON claim.task_id = t.id
          AND app.claim_holds(claim.task_id, claim.created_by, claim.created_by_token, claim.expires_at)
    -- As app.has_task_parent.
    LEFT JOIN (SELECT DISTINCT h.task_id
                 FROM app.task_parent h
                 JOIN app.task p ON p.id = h.parent_id
                WHERE (p.deleted_at IS NULL AND EXISTS (
                    SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                     WHERE tp.task_id = p.id AND tp.grants
                       AND tp.project_id <> ALL (ARRAY(SELECT z.place_id FROM app.trashed_place z))
                       AND (pl.area_id IS NULL OR pl.id IN (SELECT app.places_with_permission('project.view'))))
                  OR EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = p.id)
                     AND NOT EXISTS (SELECT 1 FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
                                      WHERE tp.task_id = p.id
                                        AND (pl.area_id IS NULL
                                          OR pl.id IN (SELECT app.places_with_permission('project.view'))
                                          OR pl.id IN (SELECT app.deleted_places_in_view()))))
              ) parent ON parent.task_id = t.id
    LEFT JOIN (SELECT DISTINCT l.task_id FROM app.task_label l) label ON label.task_id = t.id
   WHERE t.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t.id AND tp.grants
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE);

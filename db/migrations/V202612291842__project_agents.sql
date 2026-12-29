-- Which agents of the workspace everybody who edits a task can choose in a project. That gives the agent no right, it
-- needs a role there that edits, and goes with that role. An agent of a person needs none of this: only its person
-- enters it.

CREATE TABLE app.project_agent (
  project_id   uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  agent_id     uuid        NOT NULL REFERENCES app.agent (id) ON DELETE CASCADE,
  -- That of the agent, so that this ends with its role.
  account_id   uuid        NOT NULL,
  created_by   uuid        DEFAULT app.acting_account() REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, agent_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, account_id) REFERENCES app.place_member (place_id, user_id) ON DELETE CASCADE
);
CREATE INDEX project_agent_agent_id_idx ON app.project_agent (agent_id);
CREATE INDEX project_agent_created_by_idx ON app.project_agent (created_by) WHERE created_by IS NOT NULL;
ALTER TABLE app.project_agent ENABLE ROW LEVEL SECURITY;
-- Whoever manages the project chooses, never through a token. Everybody who sees it sees which there are.
CREATE POLICY project_agent_select ON app.project_agent FOR SELECT
  USING (project_id IN (SELECT app.places_with_permission('project.view')));
CREATE POLICY project_agent_insert ON app.project_agent FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND created_by = app.acting_account()
    AND app.has_place_permission(project_id, 'project.manage'));
CREATE POLICY project_agent_delete ON app.project_agent FOR DELETE
  USING (app.acting_token() IS NULL AND app.has_place_permission(project_id, 'project.manage'));
REVOKE UPDATE ON app.project_agent FROM buketz_app;

-- The account and the workspace follow from the agent. Its role has to edit there, under the lock of whoever changes it.
CREATE FUNCTION app.check_project_agent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  SELECT a.user_id, a.workspace_id INTO NEW.account_id, NEW.workspace_id FROM app.agent a
   WHERE a.id = NEW.agent_id AND a.workspace_id IS NOT NULL AND a.deleted_at IS NULL;
  PERFORM app.lock_assignee(NEW.account_id);
  PERFORM 1 FROM app.place_member pm
    WHERE pm.place_id = NEW.project_id AND pm.user_id = NEW.account_id AND pm.kind = 'project'
      AND app.role_has_permission(pm.role_id, 'project.edit') FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'only an agent of the workspace that edits in the project'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'project_agent_edits';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_agent_edits BEFORE INSERT ON app.project_agent
  FOR EACH ROW EXECUTE FUNCTION app.check_project_agent();

-- Another role, or the same with fewer rights, that edits no longer. The end of the role takes it along by the key.
CREATE FUNCTION app.end_project_agents() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'role_permission' THEN
    DELETE FROM app.project_agent o USING changed c, app.place_member pm
     WHERE c.permission = 'project.edit' AND pm.role_id = c.role_id
       AND o.project_id = pm.place_id AND o.account_id = pm.user_id;
  ELSE
    PERFORM app.lock_assignee(NEW.user_id);
    DELETE FROM app.project_agent o WHERE o.project_id = NEW.place_id AND o.account_id = NEW.user_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER place_member_0_project_agents AFTER UPDATE ON app.place_member
  FOR EACH ROW WHEN (OLD.role_id IS DISTINCT FROM NEW.role_id AND app.is_agent_account(NEW.user_id)
                 AND NOT app.role_has_permission(NEW.role_id, 'project.edit'))
  EXECUTE FUNCTION app.end_project_agents();
CREATE TRIGGER role_permission_project_agents AFTER DELETE ON app.role_permission
  REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_project_agents();

-- ------------------------------------------------------------------------------------- choosing one for a task

-- As before for those of the acting account. And those of the workspace that can be chosen in one of these places: only
-- where the acting account sees it, so that nobody learns of an agent through a project that is hidden from them. A token
-- still enters nobody but its own agent, and that one of a workspace only where everybody could choose it.
CREATE OR REPLACE FUNCTION app.assignable_agents(places uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id FROM app.agent a
   WHERE a.user_id = app.acting_account() AND a.workspace_id IS NULL AND a.deleted_at IS NULL
     AND (app.acting_token() IS NULL
       OR a.id = (SELECT k.agent_id FROM app.api_token k WHERE k.id = app.acting_token()))
     AND EXISTS (
       SELECT 1 FROM app.place pl
        WHERE pl.id = ANY (places) AND app.agent_covers(a.id, pl.id, pl.workspace_id)
          AND app.account_has_place_permission(a.user_id, pl.id, 'project.edit'))
  UNION
  SELECT o.agent_id FROM app.project_agent o JOIN app.agent a ON a.id = o.agent_id AND a.deleted_at IS NULL
   WHERE o.project_id = ANY (places)
     AND (app.acting_token() IS NULL
       OR a.id = (SELECT k.agent_id FROM app.api_token k WHERE k.id = app.acting_token()))
     AND app.has_place_permission(o.project_id, 'project.view')
     AND app.agent_covers(a.id, o.project_id, o.workspace_id)
     AND app.account_has_place_permission(a.user_id, o.project_id, 'project.edit')
$$;

-- Whether it has a valid token, for whoever can choose it. Null for everybody else.
CREATE FUNCTION app.is_agent_connected(of_agent uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.api_token k WHERE k.agent_id = a.id AND app.token_is_live(k.revoked_at, k.expires_at))
    FROM app.agent a
   WHERE a.id = of_agent
     AND (a.workspace_id IS NULL AND a.user_id = app.acting_account()
       OR EXISTS (SELECT 1 FROM app.project_agent o
                   WHERE o.agent_id = a.id AND app.has_place_permission(o.project_id, 'project.view')))
$$;

-- As before, and one of the workspace can be entered by whoever may edit the task, where it can be chosen in one of its
-- projects.
CREATE OR REPLACE FUNCTION app.check_task_agent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  former CONSTANT uuid := CASE WHEN TG_OP = 'UPDATE' THEN OLD.agent_id END;
  acting CONSTANT uuid := (SELECT k.agent_id FROM app.api_token k WHERE k.id = app.acting_token());
  holder app.agent;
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
  SELECT * INTO holder FROM app.agent a WHERE a.id = NEW.agent_id;
  IF app.acting_account() IS NULL
     OR (holder.workspace_id IS NULL AND holder.user_id IS DISTINCT FROM app.acting_account())
     OR (app.acting_token() IS NOT NULL AND NEW.agent_id IS DISTINCT FROM acting) THEN
    RAISE EXCEPTION 'only an own agent can be entered' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_assignee(holder.user_id);
  IF holder.workspace_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app.project_agent o JOIN app.task_project tp ON tp.project_id = o.project_id
        WHERE tp.task_id = NEW.id AND tp.grants AND o.agent_id = NEW.agent_id
          AND app.has_place_permission(o.project_id, 'project.view')) THEN
    RAISE EXCEPTION 'only an agent that can be chosen in a project of the task' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.agent_id NOT IN (
    SELECT app.assignable_agents(ARRAY(
      SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = NEW.id AND tp.grants))) THEN
    NEW.agent_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.check_project_agent(), app.end_project_agents() FROM PUBLIC;

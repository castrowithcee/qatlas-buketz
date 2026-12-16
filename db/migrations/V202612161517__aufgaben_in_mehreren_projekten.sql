-- A task in several projects: who may add it to another one and take it out again, what that tells
-- the members of all its projects, and that nobody stays assigned without the right to edit it.

-- Who shares the tasks of the project with others: everybody with project.edit, or only those
-- with project.manage.
ALTER TABLE app.project
  ADD COLUMN sharing text NOT NULL DEFAULT 'editors' CHECK (sharing IN ('editors', 'managers'));

CREATE FUNCTION app.may_share_tasks_of(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_project_permission(p, 'project.edit')
     AND (app.has_project_permission(p, 'project.manage')
       OR EXISTS (SELECT 1 FROM app.project x WHERE x.id = p AND x.sharing = 'editors'))
$$;

-- In one of the projects the task is in already.
CREATE FUNCTION app.may_share_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t AND app.may_share_tasks_of(tp.project_id))
$$;

CREATE FUNCTION app.project_is_archived(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.project WHERE id = p AND archived_at IS NOT NULL) $$;

-- Hidden projects count too. Two removals at the same time are kept apart by the lock on the task
-- that the operation takes.
CREATE FUNCTION app.has_other_project(t uuid, p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.task_project WHERE task_id = t AND project_id <> p) $$;

CREATE FUNCTION app.count_hidden_projects(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*)::integer FROM app.task_project tp
   WHERE tp.task_id = t AND app.has_task_permission(t, 'project.view')
     AND NOT app.has_project_permission(tp.project_id, 'project.view')
$$;

-- Either the first assignment of a task that is about to be created, or a further one.
DROP POLICY task_project_insert ON app.task_project;
CREATE POLICY task_project_insert ON app.task_project FOR INSERT
  WITH CHECK (
    (app.has_project_permission(project_id, 'project.edit') AND NOT app.task_exists(task_id))
    OR (app.may_share_tasks_of(project_id) AND app.may_share_task(task_id)
        AND NOT app.project_is_archived(project_id))
  );
CREATE POLICY task_project_delete ON app.task_project FOR DELETE
  USING (app.may_share_tasks_of(project_id)
         AND app.has_task_permission(task_id, 'project.view')
         AND app.has_other_project(task_id, project_id));

-- Whether an account other than the acting one holds the permission in a project of the task,
-- leaving one project aside. Internal, not callable by the runtime role.
CREATE FUNCTION app.account_has_task_permission(account uuid, t uuid, perm text, without uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.task_project tp
      JOIN app.project_member pm ON pm.project_id = tp.project_id AND pm.user_id = account
      JOIN app.role_permission rp ON rp.role_id = pm.role_id AND rp.permission = perm
     WHERE tp.task_id = t AND tp.project_id IS DISTINCT FROM without
  )
$$;
REVOKE EXECUTE ON FUNCTION app.account_has_task_permission(uuid, uuid, text, uuid) FROM PUBLIC;

-- For the preview of a further assignment, about members the acting account sees in its project.
CREATE FUNCTION app.reads_task_already(account uuid, t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.may_share_task(t) AND app.account_has_task_permission(account, t, 'project.view', NULL)
$$;

CREATE FUNCTION app.assignee_needs_project(t uuid, p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.view') AND EXISTS (
    SELECT 1 FROM app.task x
     WHERE x.id = t AND x.assignee_id IS NOT NULL
       AND NOT app.account_has_task_permission(x.assignee_id, t, 'project.edit', p))
$$;

-- Assigning somebody and taking the right away from them judge each other's rows, so both go one
-- after the other per person.
CREATE FUNCTION app.lock_assignee(account uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('task_assignee:' || account, 0)) $$;

-- The operations refuse a person without the right with a reason. This only catches one who lost
-- it at the same moment: the task then belongs to nobody, as if the loss had come afterwards.
CREATE FUNCTION app.check_task_assignee() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.assignee_id IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.assignee_id IS NOT DISTINCT FROM OLD.assignee_id) THEN
    RETURN NEW;
  END IF;
  PERFORM app.lock_assignee(NEW.assignee_id);
  IF NOT app.account_has_task_permission(NEW.assignee_id, NEW.id, 'project.edit', NULL) THEN
    NEW.assignee_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER task_assignee BEFORE INSERT OR UPDATE OF assignee_id ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.check_task_assignee();

-- Nothing but hints for the clients of every project of the task, also of those the acting account
-- does not see. Internal.
CREATE FUNCTION app.append_task_change(t uuid, type text, object uuid, change_kind text, object_version integer)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.append_change(p.ws, p.id, type, object, change_kind, object_version, NULL)
     FROM (SELECT tp.workspace_id AS ws, tp.project_id AS id FROM app.task_project tp
            WHERE tp.task_id = t ORDER BY tp.project_id) p;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.append_task_change(uuid, text, uuid, text, integer) FROM PUBLIC;

-- A membership that ends or no longer allows editing, for whatever reason: also by cascade, in
-- projects that whoever causes it does not see. BEFORE, because the entries in the sequence of
-- the workspace come from the AFTER triggers: they lock it, and nothing may wait for a task then.
CREATE FUNCTION app.release_assigned_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  kept app.project_member := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  released uuid[];
BEGIN
  -- The workspace itself is being deleted, or the new role allows editing as well.
  IF NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id)
     OR (TG_OP = 'UPDATE' AND app.role_has_permission(NEW.role_id, 'project.edit')) THEN
    RETURN kept;
  END IF;
  PERFORM app.lock_assignee(OLD.user_id);
  WITH gone AS (
    UPDATE app.task t SET assignee_id = NULL
      FROM app.task_project tp
     WHERE tp.project_id = OLD.project_id AND tp.task_id = t.id AND t.assignee_id = OLD.user_id
       AND NOT app.account_has_task_permission(OLD.user_id, t.id, 'project.edit', OLD.project_id)
    RETURNING t.id, t.workspace_id
  ), entries AS (
    INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
    SELECT id, workspace_id, 'assignee', to_jsonb(OLD.user_id) FROM gone
  )
  SELECT array_agg(id ORDER BY id) INTO released FROM gone;
  IF released IS NOT NULL THEN
    PERFORM set_config('buketz.released_tasks',
      (COALESCE(NULLIF(current_setting('buketz.released_tasks', true), '')::uuid[], '{}') || released)::text,
      true);
  END IF;
  RETURN kept;
END;
$$;
CREATE TRIGGER project_member_assignee BEFORE DELETE ON app.project_member
  FOR EACH ROW EXECUTE FUNCTION app.release_assigned_tasks();
CREATE TRIGGER project_member_role_assignee BEFORE UPDATE ON app.project_member
  FOR EACH ROW WHEN (OLD.role_id IS DISTINCT FROM NEW.role_id)
  EXECUTE FUNCTION app.release_assigned_tasks();

-- By the first AFTER trigger the BEFORE triggers of the whole statement are done.
CREATE FUNCTION app.record_released_tasks() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  released uuid[] := NULLIF(current_setting('buketz.released_tasks', true), '')::uuid[];
BEGIN
  IF released IS NOT NULL THEN
    PERFORM set_config('buketz.released_tasks', '', true);
    PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
       FROM (SELECT id, version FROM app.task
              WHERE id = ANY (released) AND deleted_at IS NULL ORDER BY id) t;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER project_member_released AFTER DELETE ON app.project_member
  FOR EACH ROW EXECUTE FUNCTION app.record_released_tasks();
CREATE TRIGGER project_member_role_released AFTER UPDATE ON app.project_member
  FOR EACH ROW WHEN (OLD.role_id IS DISTINCT FROM NEW.role_id)
  EXECUTE FUNCTION app.record_released_tasks();

-- Like app.record_change, for everybody who follows a project of the task: something that belongs
-- to the task, or the task itself.
CREATE FUNCTION app.record_task_change(t uuid, type text, object uuid, change_kind text, object_version integer)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND app.is_workspace_member(x.workspace_id)) THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_task_change(t, type, object, change_kind, object_version);
END;
$$;

-- The tasks at the other end of every dependency: for them this task appears or disappears.
CREATE FUNCTION app.record_neighbour_changes(t uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND app.is_workspace_member(x.workspace_id)) THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.append_task_change(o.id, 'task', o.id, 'upsert', o.version)
     FROM (SELECT id, version FROM app.task
            WHERE deleted_at IS NULL
              AND id IN (SELECT blocker_id FROM app.task_dependency WHERE task_id = t
                         UNION ALL
                         SELECT task_id FROM app.task_dependency WHERE blocker_id = t)
            ORDER BY id) o;
END;
$$;

-- People who lost the right to edit before this migration.
WITH gone AS (
  UPDATE app.task t SET assignee_id = NULL
   WHERE t.assignee_id IS NOT NULL
     AND NOT app.account_has_task_permission(t.assignee_id, t.id, 'project.edit', NULL)
  RETURNING t.id, t.version, t.deleted_at
)
SELECT app.append_task_change(g.id, 'task', g.id, 'upsert', g.version)
  FROM (SELECT * FROM gone WHERE deleted_at IS NULL ORDER BY id) g;

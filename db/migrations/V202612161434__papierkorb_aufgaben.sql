-- The trash for tasks. A deleted task keeps everything that belongs to it for 30 days and is
-- hidden on every way except the trash: app.has_task_permission, which the policies of the task
-- and of all its tables ask, no longer holds for it. Then the worker deletes it for good, and the
-- foreign keys take dependencies, comments, history, values and assignments with it.

ALTER TABLE app.task
  ADD COLUMN deleted_at         timestamptz,
  ADD COLUMN deleted_by         uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN deleted_by_token   uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN deleted_token_name text,
  ADD CHECK (deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name) = 0);
CREATE INDEX task_deleted_at_idx ON app.task (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX task_deleted_by_idx ON app.task (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX task_deleted_by_token_idx ON app.task (deleted_by_token) WHERE deleted_by_token IS NOT NULL;

-- Until when something stays in the trash.
CREATE FUNCTION app.trash_until(deleted timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT deleted + interval '30 days' $$;

-- Who deleted the task, like app.stamp_actor. Definer for the same reason.
CREATE FUNCTION app.stamp_task_deletion() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.deleted_at IS NULL THEN
    NEW.deleted_by := NULL;
    NEW.deleted_by_token := NULL;
    NEW.deleted_token_name := NULL;
  ELSE
    NEW.deleted_by := app.acting_account();
    NEW.deleted_by_token := app.acting_token();
    NEW.deleted_token_name := (
      SELECT name FROM app.api_token
       WHERE id = NEW.deleted_by_token AND user_id = NEW.deleted_by
    );
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER task_deletion BEFORE UPDATE ON app.task
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL))
  EXECUTE FUNCTION app.stamp_task_deletion();

-- The permission in one of the projects of the task, whether it is in the trash or not.
CREATE FUNCTION app.has_task_project_permission(t uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.task_project tp
    WHERE tp.task_id = t AND app.has_project_permission(tp.project_id, perm)
  )
$$;

-- A task that is being created has assignments, but no row yet. Hence not deleted instead of found.
CREATE OR REPLACE FUNCTION app.has_task_permission(t uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_project_permission(t, perm)
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NOT NULL)
$$;

-- Deleting takes the task away from all of its projects, also from those the account does not see.
CREATE FUNCTION app.may_delete_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.edit') AND NOT EXISTS (
    SELECT 1 FROM app.task_project tp
    WHERE tp.task_id = t AND NOT app.has_project_permission(tp.project_id, 'project.edit')
  )
$$;

-- Only inside withTrash of src/lib/tasks/trash.ts, which sets buketz.task_trash. Otherwise deleted
-- tasks would show up in every query of an editor that does not exclude them itself.
CREATE FUNCTION app.has_task_trash_permission(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT current_setting('buketz.task_trash', true) = 'on'
     AND app.has_task_project_permission(t, 'project.edit')
     AND EXISTS (SELECT 1 FROM app.task x
                  WHERE x.id = t AND app.trash_until(x.deleted_at) > now())
$$;

-- When a task was created, for the cursor of a list whose last task was deleted in the meantime.
CREATE FUNCTION app.task_created_at(t uuid) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT created_at FROM app.task WHERE id = t AND app.has_task_project_permission(t, 'project.view')
$$;

-- The functions judge the row as it was before the statement, so the same expression fits both
-- the deleted task and the restored one.
CREATE POLICY task_trash_select ON app.task FOR SELECT
  USING (app.has_task_trash_permission(id));
CREATE POLICY task_trash_update ON app.task FOR UPDATE
  USING (app.has_task_trash_permission(id))
  WITH CHECK (app.has_task_trash_permission(id));

-- The worker acts for no account. All it reaches are tasks whose time in the trash is over.
CREATE POLICY task_expired_select ON app.task FOR SELECT
  USING (app.acting_account() IS NULL AND app.trash_until(deleted_at) <= now());
CREATE POLICY task_expired_delete ON app.task FOR DELETE
  USING (app.acting_account() IS NULL AND app.trash_until(deleted_at) <= now());
CREATE POLICY task_project_expired_select ON app.task_project FOR SELECT
  USING (app.acting_account() IS NULL
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id));

-- A deleted task neither blocks nor counts as a hidden one. The search for cycles still follows
-- its dependencies, because restoring brings them back.
CREATE OR REPLACE FUNCTION app.is_task_blocked(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.view') AND EXISTS (
    SELECT 1 FROM app.task_dependency d
      JOIN app.task b ON b.id = d.blocker_id
      JOIN app.task_status s ON s.id = b.status_id
     WHERE d.task_id = t AND s.category = 'open' AND b.deleted_at IS NULL
  )
$$;
CREATE OR REPLACE FUNCTION app.count_hidden_dependencies(t uuid, blockers boolean) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*)::integer
    FROM (SELECT blocker_id AS other FROM app.task_dependency WHERE blockers AND task_id = t
          UNION ALL
          SELECT task_id FROM app.task_dependency WHERE NOT blockers AND blocker_id = t) d
    JOIN app.task o ON o.id = d.other AND o.deleted_at IS NULL
   WHERE app.has_task_permission(t, 'project.view')
     AND NOT app.has_task_permission(d.other, 'project.view')
$$;

-- As before, except that the worker, which acts for no account, may record what it deletes.
CREATE OR REPLACE FUNCTION app.record_change(
  ws uuid, project uuid, type text, object uuid, change_kind text, object_version integer
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_workspace_member(ws)
     AND NOT (app.acting_account() IS NULL AND change_kind = 'delete') THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM app.project p WHERE p.id = record_change.project AND p.workspace_id <> ws) THEN
    RAISE EXCEPTION 'the project belongs to another workspace' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(ws, project, type, object, change_kind, object_version, NULL);
END;
$$;

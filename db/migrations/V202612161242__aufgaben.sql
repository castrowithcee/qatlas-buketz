-- Tasks, their assignment to projects and their labels.
--
-- A task is one object of the workspace, the assignment makes it part of a project. Whoever reaches
-- one of its projects with the permission reaches the task. Only assignments to visible projects
-- are visible.

CREATE TYPE app.task_priority AS ENUM ('none', 'low', 'medium', 'high', 'urgent');

CREATE TABLE app.task (
  id                 uuid              NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id       uuid              NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  title              text              NOT NULL CHECK (btrim(title) <> ''),
  description        text              NOT NULL DEFAULT '',
  status_id          uuid              NOT NULL,
  type_id            uuid,
  priority           app.task_priority NOT NULL DEFAULT 'none',
  assignee_id        uuid              REFERENCES app.auth_user (id) ON DELETE SET NULL,
  -- All day: a calendar date. With a time: an instant and the IANA time zone it was meant in.
  planned_date       date,
  planned_at         timestamptz,
  planned_time_zone  text,
  deadline_date      date,
  deadline_at        timestamptz,
  deadline_time_zone text,
  version            integer           NOT NULL DEFAULT 1,
  created_by         uuid              REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token   uuid              REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at         timestamptz       NOT NULL DEFAULT now(),
  updated_at         timestamptz       NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (status_id, workspace_id) REFERENCES app.task_status (id, workspace_id),
  FOREIGN KEY (type_id, workspace_id) REFERENCES app.task_type (id, workspace_id),
  CHECK (planned_date IS NULL OR planned_at IS NULL),
  CHECK ((planned_at IS NULL) = (planned_time_zone IS NULL)),
  CHECK (deadline_date IS NULL OR deadline_at IS NULL),
  CHECK ((deadline_at IS NULL) = (deadline_time_zone IS NULL))
);
CREATE INDEX task_workspace_id_idx ON app.task (workspace_id);
CREATE INDEX task_status_id_idx ON app.task (status_id);
CREATE INDEX task_type_id_idx ON app.task (type_id);
CREATE INDEX task_assignee_id_idx ON app.task (assignee_id);
CREATE INDEX task_created_by_idx ON app.task (created_by);
CREATE INDEX task_created_by_token_idx ON app.task (created_by_token);

-- Deferred, because the assignment comes first: it is what allows the insert of the task.
CREATE TABLE app.task_project (
  task_id      uuid        NOT NULL,
  project_id   uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, project_id),
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX task_project_project_id_idx ON app.task_project (project_id, task_id);

CREATE TABLE app.task_label (
  task_id      uuid NOT NULL,
  label_id     uuid NOT NULL,
  workspace_id uuid NOT NULL,
  PRIMARY KEY (task_id, label_id),
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (label_id, workspace_id) REFERENCES app.label (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX task_label_label_id_idx ON app.task_label (label_id);

CREATE FUNCTION app.touch_task() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER task_touch BEFORE UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.touch_task();
CREATE TRIGGER task_version BEFORE UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- SECURITY DEFINER like the other helpers of the policies: boolean only, fixed search_path.
CREATE FUNCTION app.has_task_permission(t uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.task_project tp
    WHERE tp.task_id = t AND app.has_project_permission(tp.project_id, perm)
  )
$$;

CREATE FUNCTION app.task_exists(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.task WHERE id = t) $$;

ALTER TABLE app.task ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_project ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_label ENABLE ROW LEVEL SECURITY;

CREATE POLICY task_select ON app.task FOR SELECT
  USING (app.has_task_permission(id, 'project.view'));
CREATE POLICY task_insert ON app.task FOR INSERT
  WITH CHECK (
    app.has_task_permission(id, 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
  );
CREATE POLICY task_update ON app.task FOR UPDATE
  USING (app.has_task_permission(id, 'project.edit'))
  WITH CHECK (app.has_task_permission(id, 'project.edit'));

CREATE POLICY task_project_select ON app.task_project FOR SELECT
  USING (app.has_project_permission(project_id, 'project.view'));
-- Only for a task that is about to be created. An assignment of an existing one would open it to
-- whoever knows its id.
CREATE POLICY task_project_insert ON app.task_project FOR INSERT
  WITH CHECK (
    app.has_project_permission(project_id, 'project.edit')
    AND NOT app.task_exists(task_id)
  );

CREATE POLICY task_label_select ON app.task_label FOR SELECT
  USING (app.has_task_permission(task_id, 'project.view'));
CREATE POLICY task_label_insert ON app.task_label FOR INSERT
  WITH CHECK (app.has_task_permission(task_id, 'project.edit'));
CREATE POLICY task_label_delete ON app.task_label FOR DELETE
  USING (app.has_task_permission(task_id, 'project.edit'));

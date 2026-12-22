-- Files attached to tasks. An attachment only links the two: the place of the file decides who sees
-- it, and it lies in one of the projects of the task. In another one nothing tells of it.

ALTER TABLE app.file ADD UNIQUE (id, project_id);

CREATE TABLE app.task_attachment (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  task_id          uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  -- That of the file.
  project_id       uuid        NOT NULL,
  file_id          uuid        NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, file_id),
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  -- Goes when the task leaves the project. The file stays.
  FOREIGN KEY (task_id, project_id) REFERENCES app.task_project (task_id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (file_id, project_id) REFERENCES app.file (id, project_id) ON DELETE CASCADE
);
CREATE INDEX task_attachment_file_id_idx ON app.task_attachment (file_id);
CREATE INDEX task_attachment_created_by_idx ON app.task_attachment (created_by);
CREATE INDEX task_attachment_created_by_token_idx ON app.task_attachment (created_by_token);

CREATE TRIGGER task_attachment_actor BEFORE INSERT ON app.task_attachment
  FOR EACH ROW EXECUTE FUNCTION app.stamp_actor();

-- app.delete_account renames the tokens of the account. The copy of the name here follows.
CREATE FUNCTION app.rename_attachment_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.task_attachment SET token_name = NEW.name WHERE created_by_token = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_attachment_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.rename_attachment_token();

ALTER TABLE app.task_attachment ENABLE ROW LEVEL SECURITY;

-- The subselect is subject to the policy of app.task and hides what belongs to a deleted one.
CREATE POLICY task_attachment_select ON app.task_attachment FOR SELECT
  USING (project_id IN (SELECT app.places_with_permission('project.view'))
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL));
CREATE POLICY task_attachment_insert ON app.task_attachment FOR INSERT
  WITH CHECK (
    app.has_place_permission(project_id, 'project.edit')
    AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
    AND created_by IS NOT NULL
  );
-- No update policy: an attachment is made and ended, never changed.
CREATE POLICY task_attachment_delete ON app.task_attachment FOR DELETE
  USING (app.has_place_permission(project_id, 'project.edit'));

-- An entry that only concerns one project of the task. For whoever may not read the history there
-- it does not exist, not even as a hidden one.
ALTER TABLE app.task_history
  ADD COLUMN project_id uuid,
  ADD FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  ADD CHECK (field <> 'attachments' OR project_id IS NOT NULL);
CREATE INDEX task_history_project_id_idx ON app.task_history (project_id) WHERE project_id IS NOT NULL;

ALTER POLICY task_history_select ON app.task_history
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
         AND EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = task_history.task_id
              AND (tp.project_id IN (SELECT app.places_with_permission('project.history'))) IS TRUE)
         AND (project_id IS NULL
           OR project_id IN (SELECT app.places_with_permission('project.history'))));
ALTER POLICY task_history_insert ON app.task_history
  WITH CHECK (
    created_by IS NOT NULL
    AND (app.has_task_permission(task_id, 'project.edit')
      OR (field = 'blocks' AND app.has_task_permission(task_id, 'project.view')))
    AND (project_id IS NULL OR app.has_place_permission(project_id, 'project.edit'))
  );

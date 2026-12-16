-- Sections of a project and the place of a task in it. Both belong to the assignment, so the same
-- task has another place in every project.

CREATE TABLE app.project_section (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL,
  project_id   uuid        NOT NULL,
  name         text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  position     numeric     NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, project_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX project_section_project_id_idx ON app.project_section (project_id, position, id);
CREATE TRIGGER project_section_version BEFORE UPDATE ON app.project_section
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

ALTER TABLE app.project_section ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_section_select ON app.project_section FOR SELECT
  USING (app.has_project_permission(project_id, 'project.view'));
CREATE POLICY project_section_insert ON app.project_section FOR INSERT
  WITH CHECK (app.has_project_permission(project_id, 'project.edit'));
CREATE POLICY project_section_update ON app.project_section FOR UPDATE
  USING (app.has_project_permission(project_id, 'project.edit'))
  WITH CHECK (app.has_project_permission(project_id, 'project.edit'));
CREATE POLICY project_section_delete ON app.project_section FOR DELETE
  USING (app.has_project_permission(project_id, 'project.edit'));

-- The end of every project: higher than all positions so far. New tasks get their place without
-- waiting for each other, and none shares it with another.
CREATE SEQUENCE app.task_position_seq;

ALTER TABLE app.task_project
  ADD COLUMN section_id uuid,
  ADD COLUMN position numeric,
  ADD COLUMN version integer NOT NULL DEFAULT 1;
UPDATE app.task_project tp SET position = n.number
  FROM (SELECT a.task_id, a.project_id, row_number() OVER (ORDER BY t.created_at, t.id) AS number
          FROM app.task_project a JOIN app.task t ON t.id = a.task_id) n
 WHERE n.task_id = tp.task_id AND n.project_id = tp.project_id;
SELECT setval('app.task_position_seq', (SELECT count(*) + 1 FROM app.task_project), false);
ALTER TABLE app.task_project
  ALTER COLUMN position SET DEFAULT nextval('app.task_position_seq'),
  ALTER COLUMN position SET NOT NULL,
  ADD FOREIGN KEY (section_id, project_id) REFERENCES app.project_section (id, project_id)
    ON DELETE SET NULL (section_id);
CREATE INDEX task_project_position_idx ON app.task_project (project_id, position, task_id);
CREATE INDEX task_project_section_id_idx ON app.task_project (section_id);

CREATE TRIGGER task_project_version BEFORE UPDATE ON app.task_project
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- An update may only change the place. Pointing an assignment to another task would open that task
-- to whoever knows its id, and a policy does not see the old row.
CREATE FUNCTION app.task_project_keep_ends() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'an assignment cannot change its task or project' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER task_project_ends_immutable
  BEFORE UPDATE ON app.task_project
  FOR EACH ROW WHEN (
    (OLD.task_id, OLD.project_id, OLD.workspace_id)
    IS DISTINCT FROM (NEW.task_id, NEW.project_id, NEW.workspace_id)
  )
  EXECUTE FUNCTION app.task_project_keep_ends();

CREATE POLICY task_project_update ON app.task_project FOR UPDATE
  USING (app.has_project_permission(project_id, 'project.edit'))
  WITH CHECK (app.has_project_permission(project_id, 'project.edit'));

-- Values of custom fields, one row per object and field. No row is the empty value, which stays
-- apart from 0 and false. Who reaches the task or the project reaches its values.

ALTER TABLE app.field_definition ADD UNIQUE (id, workspace_id, type);

CREATE TABLE app.field_value (
  id            uuid             NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id  uuid             NOT NULL,
  definition_id uuid             NOT NULL,
  -- Repeats the type of the definition, so that the column in use is the right one.
  type          text             NOT NULL,
  task_id       uuid,
  project_id    uuid,
  text_value    text,
  number_value  double precision,
  date_value    date,
  boolean_value boolean,
  option_id     uuid,
  -- Without a foreign key: options are only deactivated, never deleted.
  option_ids    uuid[],
  account_id    uuid             REFERENCES app.auth_user (id) ON DELETE CASCADE,
  UNIQUE (task_id, definition_id),
  UNIQUE (project_id, definition_id),
  FOREIGN KEY (definition_id, workspace_id, type)
    REFERENCES app.field_definition (id, workspace_id, type) ON DELETE CASCADE,
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (option_id, definition_id) REFERENCES app.field_option (id, definition_id) ON DELETE CASCADE,
  CHECK (num_nonnulls(task_id, project_id) = 1),
  CHECK (num_nonnulls(text_value, number_value, date_value, boolean_value, option_id, option_ids, account_id) = 1),
  CHECK (CASE type
    WHEN 'text'          THEN text_value IS NOT NULL
    WHEN 'number'        THEN number_value IS NOT NULL
    WHEN 'date'          THEN date_value IS NOT NULL
    WHEN 'checkbox'      THEN boolean_value IS NOT NULL
    WHEN 'single_select' THEN option_id IS NOT NULL
    WHEN 'multi_select'  THEN cardinality(option_ids) > 0
    WHEN 'person'        THEN account_id IS NOT NULL
    ELSE false END)
);
CREATE INDEX field_value_definition_id_idx ON app.field_value (definition_id);
CREATE INDEX field_value_option_id_idx ON app.field_value (option_id) WHERE option_id IS NOT NULL;
CREATE INDEX field_value_account_id_idx ON app.field_value (account_id) WHERE account_id IS NOT NULL;

ALTER TABLE app.field_value ENABLE ROW LEVEL SECURITY;

-- No update policy: a new value replaces the row.
CREATE FUNCTION app.can_change_field_value(task uuid, project uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN task IS NOT NULL THEN app.has_task_permission(task, 'project.edit')
              ELSE app.has_project_permission(project, 'project.manage') END
$$;
CREATE POLICY field_value_select ON app.field_value FOR SELECT
  USING (CASE WHEN task_id IS NOT NULL THEN app.has_task_permission(task_id, 'project.view')
              ELSE app.has_project_permission(project_id, 'project.view') END);
CREATE POLICY field_value_insert ON app.field_value FOR INSERT
  WITH CHECK (app.can_change_field_value(task_id, project_id));
CREATE POLICY field_value_delete ON app.field_value FOR DELETE
  USING (app.can_change_field_value(task_id, project_id));

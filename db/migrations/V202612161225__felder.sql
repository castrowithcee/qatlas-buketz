-- Custom fields: what a field is (definition with its options) and where it is used (binding to a
-- project). Values follow with the objects that carry them.
--
-- A definition belongs to the workspace, or with project_id to one project that alone can use it.
-- Definitions are archived and options deactivated, never deleted, so values stay readable.

CREATE TABLE app.field_definition (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  project_id   uuid,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  type         text        NOT NULL CHECK (type IN (
    'text', 'number', 'date', 'checkbox', 'single_select', 'multi_select', 'person')),
  archived     boolean     NOT NULL DEFAULT false,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX field_definition_order_idx ON app.field_definition (workspace_id, lower(name), id);
CREATE INDEX field_definition_project_id_idx ON app.field_definition (project_id) WHERE project_id IS NOT NULL;

CREATE TABLE app.field_option (
  id            uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id  uuid        NOT NULL,
  definition_id uuid        NOT NULL,
  name          text        NOT NULL CHECK (btrim(name) <> ''),
  color         text        NOT NULL CHECK (color ~ '^[a-z]+$'),
  position      numeric     NOT NULL,
  active        boolean     NOT NULL DEFAULT true,
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, definition_id),
  FOREIGN KEY (definition_id, workspace_id) REFERENCES app.field_definition (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX field_option_order_idx ON app.field_option (definition_id, position, id);

CREATE TABLE app.project_field (
  id            uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id  uuid        NOT NULL,
  project_id    uuid        NOT NULL,
  definition_id uuid        NOT NULL,
  -- Whether the tasks of the project carry the field or the project itself.
  target        text        NOT NULL CHECK (target IN ('task', 'project')),
  required      boolean     NOT NULL DEFAULT false,
  position      numeric     NOT NULL,
  -- Checked by checkFieldValue in src/lib/fields before it is written. Null: no default.
  default_value jsonb       CHECK (jsonb_typeof(default_value) IN ('string', 'number', 'boolean', 'array')),
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, definition_id, target),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (definition_id, workspace_id) REFERENCES app.field_definition (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX project_field_order_idx ON app.project_field (project_id, position, id);
CREATE INDEX project_field_definition_id_idx ON app.project_field (definition_id);

CREATE TRIGGER field_definition_version BEFORE UPDATE ON app.field_definition
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER field_option_version BEFORE UPDATE ON app.field_option
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER project_field_version BEFORE UPDATE ON app.project_field
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

ALTER TABLE app.field_definition ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.field_option ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.project_field ENABLE ROW LEVEL SECURITY;

-- Who sees and who manages a definition follows its scope. No delete policy anywhere.
CREATE FUNCTION app.can_see_field(ws uuid, project uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN project IS NULL THEN app.is_workspace_member(ws)
              ELSE app.has_project_permission(project, 'project.view') END
$$;
CREATE FUNCTION app.can_manage_field(ws uuid, project uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN project IS NULL THEN app.has_workspace_permission(ws, 'workspace_catalog.manage')
              ELSE app.has_project_permission(project, 'project.manage') END
$$;

CREATE POLICY field_definition_select ON app.field_definition FOR SELECT
  USING (app.can_see_field(workspace_id, project_id));
CREATE POLICY field_definition_insert ON app.field_definition FOR INSERT
  WITH CHECK (app.can_manage_field(workspace_id, project_id));
CREATE POLICY field_definition_update ON app.field_definition FOR UPDATE
  USING (app.can_manage_field(workspace_id, project_id))
  WITH CHECK (app.can_manage_field(workspace_id, project_id));

-- The subselects are subject to the policy of app.field_definition.
CREATE POLICY field_option_select ON app.field_option FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.field_definition d WHERE d.id = definition_id));
CREATE POLICY field_option_insert ON app.field_option FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app.field_definition d
                       WHERE d.id = definition_id AND app.can_manage_field(d.workspace_id, d.project_id)));
CREATE POLICY field_option_update ON app.field_option FOR UPDATE
  USING (EXISTS (SELECT 1 FROM app.field_definition d
                  WHERE d.id = definition_id AND app.can_manage_field(d.workspace_id, d.project_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM app.field_definition d
                       WHERE d.id = definition_id AND app.can_manage_field(d.workspace_id, d.project_id)));

-- A definition of one project never reaches another one.
CREATE POLICY project_field_select ON app.project_field FOR SELECT
  USING (app.has_project_permission(project_id, 'project.view'));
CREATE POLICY project_field_insert ON app.project_field FOR INSERT
  WITH CHECK (
    app.has_project_permission(project_id, 'project.manage')
    AND EXISTS (SELECT 1 FROM app.field_definition d
                 WHERE d.id = definition_id AND (d.project_id IS NULL OR d.project_id = project_field.project_id))
  );
CREATE POLICY project_field_update ON app.project_field FOR UPDATE
  USING (app.has_project_permission(project_id, 'project.manage'))
  WITH CHECK (
    app.has_project_permission(project_id, 'project.manage')
    AND EXISTS (SELECT 1 FROM app.field_definition d
                 WHERE d.id = definition_id AND (d.project_id IS NULL OR d.project_id = project_field.project_id))
  );

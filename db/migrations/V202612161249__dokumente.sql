-- Documents of a project and their versions.
--
-- The content lives in the versions only: every change adds one, none is ever changed. The row of
-- the document names the current one and is what concurrent changes lock and compare. Its version
-- is raised by the operation instead of app.count_version, because it has to name a version that
-- exists, whatever else touches the row.

CREATE TABLE app.document (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id     uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  project_id       uuid        NOT NULL,
  title            text        NOT NULL CHECK (btrim(title) <> ''),
  type_id          uuid        NOT NULL,
  version          integer     NOT NULL DEFAULT 1,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (type_id, workspace_id) REFERENCES app.document_type (id, workspace_id)
);
CREATE INDEX document_project_id_idx ON app.document (project_id);
CREATE INDEX document_workspace_id_idx ON app.document (workspace_id);
CREATE INDEX document_type_id_idx ON app.document (type_id);
CREATE INDEX document_created_by_idx ON app.document (created_by);
CREATE INDEX document_created_by_token_idx ON app.document (created_by_token);

CREATE TABLE app.document_version (
  document_id      uuid        NOT NULL,
  -- Cascades itself: through the document alone, deleting a workspace would reach the types first.
  workspace_id     uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  number           integer     NOT NULL CHECK (number > 0),
  title            text        NOT NULL CHECK (btrim(title) <> ''),
  type_id          uuid        NOT NULL,
  content          text        NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, number),
  FOREIGN KEY (document_id, workspace_id) REFERENCES app.document (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (type_id, workspace_id) REFERENCES app.document_type (id, workspace_id)
);
CREATE INDEX document_version_workspace_id_idx ON app.document_version (workspace_id);
CREATE INDEX document_version_type_id_idx ON app.document_version (type_id);
CREATE INDEX document_version_created_by_idx ON app.document_version (created_by);
CREATE INDEX document_version_created_by_token_idx ON app.document_version (created_by_token);

-- Deferred, because each of the two rows refers to the other.
ALTER TABLE app.document ADD FOREIGN KEY (id, version)
  REFERENCES app.document_version (document_id, number) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE app.document ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.document_version ENABLE ROW LEVEL SECURITY;

CREATE POLICY document_select ON app.document FOR SELECT
  USING (app.has_project_permission(project_id, 'project.view'));
CREATE POLICY document_insert ON app.document FOR INSERT
  WITH CHECK (
    app.has_project_permission(project_id, 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
  );
CREATE POLICY document_update ON app.document FOR UPDATE
  USING (app.has_project_permission(project_id, 'project.edit'))
  WITH CHECK (app.has_project_permission(project_id, 'project.edit'));

-- The subselects are subject to the policy of app.document. Earlier versions are history, which
-- only those see who may edit. No update and no delete policy.
CREATE POLICY document_version_select ON app.document_version FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM app.document d
     WHERE d.id = document_id
       AND (d.version = number OR app.has_project_permission(d.project_id, 'project.edit'))
  ));
CREATE POLICY document_version_insert ON app.document_version FOR INSERT
  WITH CHECK (
    created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND EXISTS (SELECT 1 FROM app.document d
                 WHERE d.id = document_id AND app.has_project_permission(d.project_id, 'project.edit'))
  );

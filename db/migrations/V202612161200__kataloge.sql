-- The four catalogs of a workspace: task statuses, task types, labels and document types.
--
-- An entry is never deleted, only deactivated, so whatever refers to it stays readable. One table
-- per catalog lets later tables reference exactly their kind: UNIQUE (id, workspace_id) is there
-- for composite foreign keys that keep the reference inside the workspace.
--
-- position is numeric so that an entry moves between two others without touching them.

CREATE TABLE app.task_status (
  id              uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id    uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  name            text        NOT NULL CHECK (btrim(name) <> ''),
  position        numeric     NOT NULL,
  active          boolean     NOT NULL DEFAULT true,
  version         integer     NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  category        text        NOT NULL CHECK (category IN ('open', 'done', 'discarded')),
  -- The status the checkbox of a task sets.
  is_default_done boolean     NOT NULL DEFAULT false,
  UNIQUE (id, workspace_id),
  CHECK (NOT is_default_done OR (category = 'done' AND active))
);
CREATE UNIQUE INDEX task_status_default_done_idx ON app.task_status (workspace_id) WHERE is_default_done;

CREATE TABLE app.task_type (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  position     numeric     NOT NULL,
  active       boolean     NOT NULL DEFAULT true,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id)
);

CREATE TABLE app.label (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  position     numeric     NOT NULL,
  active       boolean     NOT NULL DEFAULT true,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- A name from the palette in src/lib/catalogs, not a value: themes decide how it looks.
  color        text        NOT NULL CHECK (color ~ '^[a-z]+$'),
  UNIQUE (id, workspace_id)
);

CREATE TABLE app.document_type (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  position     numeric     NOT NULL,
  active       boolean     NOT NULL DEFAULT true,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id)
);

CREATE INDEX task_status_order_idx ON app.task_status (workspace_id, position, id);
CREATE INDEX task_type_order_idx ON app.task_type (workspace_id, position, id);
CREATE INDEX label_order_idx ON app.label (workspace_id, position, id);
CREATE INDEX document_type_order_idx ON app.document_type (workspace_id, position, id);

CREATE TRIGGER task_status_version BEFORE UPDATE ON app.task_status
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER task_type_version BEFORE UPDATE ON app.task_type
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER label_version BEFORE UPDATE ON app.label
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER document_type_version BEFORE UPDATE ON app.document_type
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

ALTER TABLE app.task_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_type ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.label ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.document_type ENABLE ROW LEVEL SECURITY;

-- Every member reads, workspace_catalog.manage writes, nobody deletes.
CREATE POLICY task_status_select ON app.task_status FOR SELECT
  USING (app.is_workspace_member(workspace_id));
CREATE POLICY task_status_insert ON app.task_status FOR INSERT
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));
CREATE POLICY task_status_update ON app.task_status FOR UPDATE
  USING (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'))
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));

CREATE POLICY task_type_select ON app.task_type FOR SELECT
  USING (app.is_workspace_member(workspace_id));
CREATE POLICY task_type_insert ON app.task_type FOR INSERT
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));
CREATE POLICY task_type_update ON app.task_type FOR UPDATE
  USING (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'))
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));

CREATE POLICY label_select ON app.label FOR SELECT
  USING (app.is_workspace_member(workspace_id));
CREATE POLICY label_insert ON app.label FOR INSERT
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));
CREATE POLICY label_update ON app.label FOR UPDATE
  USING (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'))
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));

CREATE POLICY document_type_select ON app.document_type FOR SELECT
  USING (app.is_workspace_member(workspace_id));
CREATE POLICY document_type_insert ON app.document_type FOR INSERT
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));
CREATE POLICY document_type_update ON app.document_type FOR UPDATE
  USING (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'))
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));

-- The template of a new workspace. A trigger because the instance admin who creates the workspace
-- holds no permission in it, and so that no workspace ever exists without its statuses.
CREATE FUNCTION app.fill_catalogs() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.task_status (workspace_id, name, position, category, is_default_done) VALUES
    (NEW.id, 'Offen', 1, 'open', false),
    (NEW.id, 'In Arbeit', 2, 'open', false),
    (NEW.id, 'Erledigt', 3, 'done', true),
    (NEW.id, 'Verworfen', 4, 'discarded', false);
  INSERT INTO app.task_type (workspace_id, name, position) VALUES
    (NEW.id, 'Aufgabe', 1),
    (NEW.id, 'Fehler', 2);
  INSERT INTO app.document_type (workspace_id, name, position) VALUES (NEW.id, 'Notiz', 1);
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_catalogs AFTER INSERT ON app.workspace
  FOR EACH ROW EXECUTE FUNCTION app.fill_catalogs();

-- The same template for the workspaces that exist already.
INSERT INTO app.task_status (workspace_id, name, position, category, is_default_done)
SELECT w.id, t.name, t.position, t.category, t.is_default_done
FROM app.workspace w
CROSS JOIN (VALUES
  ('Offen', 1, 'open', false),
  ('In Arbeit', 2, 'open', false),
  ('Erledigt', 3, 'done', true),
  ('Verworfen', 4, 'discarded', false)
) AS t (name, position, category, is_default_done);
INSERT INTO app.task_type (workspace_id, name, position)
SELECT w.id, t.name, t.position
FROM app.workspace w CROSS JOIN (VALUES ('Aufgabe', 1), ('Fehler', 2)) AS t (name, position);
INSERT INTO app.document_type (workspace_id, name, position)
SELECT id, 'Notiz', 1 FROM app.workspace;

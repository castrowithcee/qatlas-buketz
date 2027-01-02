-- Lists of task statuses and of task types. A workspace has several of each, and a project can have one of its own.
-- What exists becomes the first list of its workspace. The next migration says which lists a project uses.

-- The foreign keys hold new workspaces and projects back until this is through, so that none misses its list.
CREATE TABLE app.status_list (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Of this project alone, or of the workspace.
  project_id   uuid,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- What a project that uses the list has to name as well, see app.project.
  owner_id     uuid        NOT NULL GENERATED ALWAYS AS (COALESCE(project_id, workspace_id)) STORED,
  UNIQUE (id, workspace_id),
  UNIQUE (id, workspace_id, owner_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
CREATE TABLE app.type_list (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  project_id   uuid,
  name         text        NOT NULL CHECK (btrim(name) <> ''),
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  owner_id     uuid        NOT NULL GENERATED ALWAYS AS (COALESCE(project_id, workspace_id)) STORED,
  UNIQUE (id, workspace_id),
  UNIQUE (id, workspace_id, owner_id),
  FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX status_list_workspace_id_idx ON app.status_list (workspace_id);
CREATE INDEX type_list_workspace_id_idx ON app.type_list (workspace_id);
CREATE INDEX status_list_project_id_idx ON app.status_list (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX type_list_project_id_idx ON app.type_list (project_id) WHERE project_id IS NOT NULL;

CREATE TRIGGER status_list_version BEFORE UPDATE ON app.status_list
  FOR EACH ROW WHEN ((OLD.name, OLD.project_id) IS DISTINCT FROM (NEW.name, NEW.project_id)) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER type_list_version BEFORE UPDATE ON app.type_list
  FOR EACH ROW WHEN ((OLD.name, OLD.project_id) IS DISTINCT FROM (NEW.name, NEW.project_id)) EXECUTE FUNCTION app.count_version();

-- As for fields: the list of a project shows that there is one, so only to whoever sees it.
ALTER TABLE app.status_list ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.type_list ENABLE ROW LEVEL SECURITY;
CREATE POLICY status_list_select ON app.status_list FOR SELECT
  USING (app.is_workspace_member(workspace_id)
         AND (project_id IS NULL OR project_id IN (SELECT app.places_with_permission('project.view'))));
CREATE POLICY status_list_insert ON app.status_list FOR INSERT
  WITH CHECK (app.can_manage_field(workspace_id, project_id));
CREATE POLICY status_list_update ON app.status_list FOR UPDATE
  USING (app.can_manage_field(workspace_id, project_id))
  WITH CHECK (app.can_manage_field(workspace_id, project_id));
CREATE POLICY type_list_select ON app.type_list FOR SELECT
  USING (app.is_workspace_member(workspace_id)
         AND (project_id IS NULL OR project_id IN (SELECT app.places_with_permission('project.view'))));
CREATE POLICY type_list_insert ON app.type_list FOR INSERT
  WITH CHECK (app.can_manage_field(workspace_id, project_id));
CREATE POLICY type_list_update ON app.type_list FOR UPDATE
  USING (app.can_manage_field(workspace_id, project_id))
  WITH CHECK (app.can_manage_field(workspace_id, project_id));

CREATE FUNCTION app.first_status_list(ws uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT l.id FROM app.status_list l
   WHERE l.workspace_id = ws AND l.project_id IS NULL ORDER BY l.created_at, l.id LIMIT 1
$$;
CREATE FUNCTION app.first_type_list(ws uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT l.id FROM app.type_list l
   WHERE l.workspace_id = ws AND l.project_id IS NULL ORDER BY l.created_at, l.id LIMIT 1
$$;

INSERT INTO app.status_list (workspace_id, name) SELECT w.id, 'Standard' FROM app.workspace w;
INSERT INTO app.type_list (workspace_id, name) SELECT w.id, 'Standard' FROM app.workspace w;

-- Nothing visible changes, so no new versions and nothing in the audit log.
ALTER TABLE app.task_status ADD COLUMN list_id uuid;
ALTER TABLE app.task_status DISABLE TRIGGER USER;
UPDATE app.task_status s SET list_id = l.id FROM app.status_list l WHERE l.workspace_id = s.workspace_id;
ALTER TABLE app.task_status ENABLE TRIGGER USER;
ALTER TABLE app.task_status
  ALTER COLUMN list_id SET NOT NULL,
  ADD FOREIGN KEY (list_id, workspace_id) REFERENCES app.status_list (id, workspace_id) ON DELETE CASCADE;
CREATE INDEX task_status_list_idx ON app.task_status (list_id, position, id);

ALTER TABLE app.task_type ADD COLUMN list_id uuid;
ALTER TABLE app.task_type DISABLE TRIGGER USER;
UPDATE app.task_type y SET list_id = l.id FROM app.type_list l WHERE l.workspace_id = y.workspace_id;
ALTER TABLE app.task_type ENABLE TRIGGER USER;
ALTER TABLE app.task_type
  ALTER COLUMN list_id SET NOT NULL,
  ADD FOREIGN KEY (list_id, workspace_id) REFERENCES app.type_list (id, workspace_id) ON DELETE CASCADE;
CREATE INDEX task_type_list_idx ON app.task_type (list_id, position, id);

-- One status for the checkbox in every list.
DROP INDEX app.task_status_default_done_idx;
CREATE UNIQUE INDEX task_status_default_done_idx ON app.task_status (list_id) WHERE is_default_done;

-- An entry without a list goes into the first one of the workspace. The former version of the app knows no other.
CREATE FUNCTION app.put_in_first_list() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.list_id := CASE TG_TABLE_NAME WHEN 'task_status' THEN app.first_status_list(NEW.workspace_id)
                                    ELSE app.first_type_list(NEW.workspace_id) END;
  RETURN NEW;
END;
$$;
-- The name puts it before task_status_color, which counts in the list.
CREATE TRIGGER task_status_add_list BEFORE INSERT ON app.task_status
  FOR EACH ROW WHEN (NEW.list_id IS NULL) EXECUTE FUNCTION app.put_in_first_list();
CREATE TRIGGER task_type_add_list BEFORE INSERT ON app.task_type
  FOR EACH ROW WHEN (NEW.list_id IS NULL) EXECUTE FUNCTION app.put_in_first_list();
REVOKE EXECUTE ON FUNCTION app.put_in_first_list() FROM PUBLIC;

-- As before, but the stages are those of the list.
CREATE OR REPLACE FUNCTION app.default_status_color() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.color IS NULL THEN
    NEW.color := CASE NEW.category
      WHEN 'done' THEN 'green'
      WHEN 'discarded' THEN 'gray'
      ELSE (SELECT CASE count(*) WHEN 0 THEN 'gray' WHEN 1 THEN 'blue' ELSE 'orange' END
              FROM app.task_status s
             WHERE s.list_id = NEW.list_id AND s.category = 'open' AND s.active)
    END;
  END IF;
  RETURN NEW;
END;
$$;

-- As before, with a list for the statuses and one for the types.
CREATE OR REPLACE FUNCTION app.fill_catalogs() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.status_list (workspace_id, name) VALUES (NEW.id, 'Standard');
  INSERT INTO app.type_list (workspace_id, name) VALUES (NEW.id, 'Standard');
  INSERT INTO app.task_status (workspace_id, name, position, category, is_default_done, color) VALUES
    (NEW.id, 'Offen', 1, 'open', false, 'gray'),
    (NEW.id, 'In Arbeit', 2, 'open', false, 'blue'),
    (NEW.id, 'In Prüfung', 3, 'open', false, 'orange'),
    (NEW.id, 'Erledigt', 4, 'done', true, 'green'),
    (NEW.id, 'Verworfen', 5, 'discarded', false, 'gray');
  INSERT INTO app.task_type (workspace_id, name, position) VALUES
    (NEW.id, 'Aufgabe', 1),
    (NEW.id, 'Fehler', 2);
  INSERT INTO app.project_status (workspace_id, name, position, color) VALUES
    (NEW.id, 'Neu', 1, 'gray'),
    (NEW.id, 'Im Plan', 2, 'green'),
    (NEW.id, 'Gefährdet', 3, 'orange'),
    (NEW.id, 'Abgeschlossen', 4, 'blue');
  RETURN NULL;
END;
$$;

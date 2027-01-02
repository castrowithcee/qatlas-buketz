-- The list of statuses and the list of types that a project uses.

-- *_list_owner_id is the workspace for one of its lists and the project for its own. With it the foreign key and the
-- check keep the own list of another project out. A trigger fills it, nobody else has to.
ALTER TABLE app.project
  ADD COLUMN status_list_id       uuid,
  ADD COLUMN status_list_owner_id uuid,
  ADD COLUMN type_list_id         uuid,
  ADD COLUMN type_list_owner_id   uuid;

-- Nothing visible changes, so no new versions.
ALTER TABLE app.project DISABLE TRIGGER USER;
UPDATE app.project p
   SET status_list_id = app.first_status_list(p.workspace_id), status_list_owner_id = p.workspace_id,
       type_list_id = app.first_type_list(p.workspace_id), type_list_owner_id = p.workspace_id;
ALTER TABLE app.project ENABLE TRIGGER USER;

-- Cascading, so that the project follows when a list of the workspace becomes its own.
ALTER TABLE app.project
  ALTER COLUMN status_list_id SET NOT NULL,
  ALTER COLUMN status_list_owner_id SET NOT NULL,
  ALTER COLUMN type_list_id SET NOT NULL,
  ALTER COLUMN type_list_owner_id SET NOT NULL,
  ADD CONSTRAINT project_status_list_check CHECK (status_list_owner_id IN (workspace_id, id)),
  ADD CONSTRAINT project_type_list_check CHECK (type_list_owner_id IN (workspace_id, id)),
  ADD CONSTRAINT project_status_list_fkey FOREIGN KEY (status_list_id, workspace_id, status_list_owner_id)
    REFERENCES app.status_list (id, workspace_id, owner_id) ON UPDATE CASCADE,
  ADD CONSTRAINT project_type_list_fkey FOREIGN KEY (type_list_id, workspace_id, type_list_owner_id)
    REFERENCES app.type_list (id, workspace_id, owner_id) ON UPDATE CASCADE;
CREATE INDEX project_status_list_id_idx ON app.project (status_list_id);
CREATE INDEX project_type_list_id_idx ON app.project (type_list_id);

-- A project that names no list uses the first ones of the workspace, also one of the former version of the app.
CREATE FUNCTION app.set_project_lists() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.status_list_id := COALESCE(NEW.status_list_id, app.first_status_list(NEW.workspace_id));
  NEW.status_list_owner_id := (SELECT l.owner_id FROM app.status_list l WHERE l.id = NEW.status_list_id);
  NEW.type_list_id := COALESCE(NEW.type_list_id, app.first_type_list(NEW.workspace_id));
  NEW.type_list_owner_id := (SELECT l.owner_id FROM app.type_list l WHERE l.id = NEW.type_list_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_lists
  BEFORE INSERT OR UPDATE OF status_list_id, status_list_owner_id, type_list_id, type_list_owner_id ON app.project
  FOR EACH ROW EXECUTE FUNCTION app.set_project_lists();
REVOKE EXECUTE ON FUNCTION app.set_project_lists() FROM PUBLIC;

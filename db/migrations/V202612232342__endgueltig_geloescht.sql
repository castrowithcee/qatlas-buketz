-- Which pages, tasks, projects and files are gone for good, so that what points to one can say so.
-- Only a row here says "deleted": whatever else is not visible reads the same as what never was.
CREATE TABLE app.purged (
  id           uuid NOT NULL PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE
);
CREATE INDEX purged_workspace_idx ON app.purged (workspace_id);

-- Only members of the workspace learn it, and no policy lets anyone write.
ALTER TABLE app.purged ENABLE ROW LEVEL SECURITY;
CREATE POLICY purged_select ON app.purged FOR SELECT
  USING (app.is_workspace_member(workspace_id));

CREATE FUNCTION app.note_purged() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Nothing to keep when the whole workspace goes.
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id) THEN
    INSERT INTO app.purged (id, workspace_id) VALUES (OLD.id, OLD.workspace_id)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER page_note_purged AFTER DELETE ON app.page
  FOR EACH ROW EXECUTE FUNCTION app.note_purged();
CREATE TRIGGER task_note_purged AFTER DELETE ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.note_purged();
CREATE TRIGGER project_note_purged AFTER DELETE ON app.project
  FOR EACH ROW EXECUTE FUNCTION app.note_purged();
CREATE TRIGGER file_note_purged AFTER DELETE ON app.file
  FOR EACH ROW EXECUTE FUNCTION app.note_purged();

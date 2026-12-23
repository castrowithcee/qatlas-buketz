-- A workspace can be renamed, so a change needs a version to be based on, like the places.
ALTER TABLE app.workspace ADD COLUMN version integer NOT NULL DEFAULT 1;

CREATE TRIGGER workspace_version BEFORE UPDATE ON app.workspace
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

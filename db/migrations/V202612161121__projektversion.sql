ALTER TABLE app.project ADD COLUMN version integer NOT NULL DEFAULT 1;

CREATE TRIGGER project_version
  BEFORE UPDATE ON app.project
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION app.count_version();

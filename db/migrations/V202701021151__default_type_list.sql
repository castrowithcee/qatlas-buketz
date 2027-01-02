-- The same for the lists of types, see the migration before.
-- Nothing visible changes, so no new versions: the triggers below only come afterwards.
ALTER TABLE app.type_list ADD COLUMN is_default boolean NOT NULL DEFAULT false;
UPDATE app.type_list l SET is_default = true FROM app.workspace w WHERE l.id = app.first_type_list(w.id);
ALTER TABLE app.type_list ADD CHECK (NOT is_default OR project_id IS NULL);
CREATE UNIQUE INDEX type_list_default_idx ON app.type_list (workspace_id) WHERE is_default;

-- The default one; the oldest only in the moment in which there is none.
CREATE OR REPLACE FUNCTION app.first_type_list(ws uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT l.id FROM app.type_list l
   WHERE l.workspace_id = ws AND l.project_id IS NULL ORDER BY l.is_default DESC, l.created_at, l.id LIMIT 1
$$;

CREATE TRIGGER type_list_default BEFORE INSERT OR UPDATE OF project_id ON app.type_list
  FOR EACH ROW EXECUTE FUNCTION app.set_default_list();
CREATE TRIGGER type_list_default_gone AFTER DELETE OR UPDATE OF project_id ON app.type_list
  FOR EACH ROW WHEN (OLD.is_default) EXECUTE FUNCTION app.replace_default_list();

DROP TRIGGER type_list_version ON app.type_list;
CREATE TRIGGER type_list_version BEFORE UPDATE ON app.type_list
  FOR EACH ROW WHEN ((OLD.name, OLD.project_id, OLD.is_default) IS DISTINCT FROM (NEW.name, NEW.project_id, NEW.is_default))
  EXECUTE FUNCTION app.count_version();
DROP TRIGGER type_list_audit_changed ON app.type_list;
CREATE TRIGGER type_list_audit_changed AFTER UPDATE OF name, project_id, is_default ON app.type_list
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_entry_list();

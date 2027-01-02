-- Which list of a workspace new projects begin with is a mark of its own, one per workspace and kind. So far it was the
-- oldest one, which it stays for what exists. The lists of types follow in the next migration, so that the tables are
-- never locked both at once.

-- ------------------------------------------------------------------------------------- for both kinds

-- A list of a project is never the default one, and the only list of a workspace always is. The former version of the
-- app adds lists without a word on it.
CREATE FUNCTION app.set_default_list() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.project_id IS NOT NULL THEN
    NEW.is_default := false;
  ELSIF NOT NEW.is_default THEN
    EXECUTE format('SELECT NOT EXISTS (SELECT 1 FROM app.%I l WHERE l.workspace_id = $1 AND l.is_default AND l.id <> $2)', TG_TABLE_NAME)
       INTO NEW.is_default USING NEW.workspace_id, NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

-- When the default list is deleted or becomes that of a project, the oldest one that is left takes its place.
CREATE FUNCTION app.replace_default_list() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  EXECUTE format('UPDATE app.%1$I l SET is_default = true WHERE l.id = app.%2$I($1) AND NOT l.is_default',
                 TG_TABLE_NAME, 'first_' || TG_TABLE_NAME) USING OLD.workspace_id;
  RETURN NULL;
END;
$$;

-- As before, and which list is the default one. As with the status of the checkbox, one only loses that because another
-- one gets it. A list of a project that becomes one of the workspace is told there. By name, because in between the two
-- migrations only one of the tables has the column.
CREATE OR REPLACE FUNCTION app.audit_entry_list() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its    CONSTANT jsonb := to_jsonb(COALESCE(OLD, NEW));
  now_is CONSTANT jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(NEW) END;
  home   uuid := its ->> 'project_id';
  before jsonb;
  after  jsonb;
BEGIN
  IF app.acting_account() IS NULL OR current_setting('app.is_consequence', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    before := jsonb_build_object('name', OLD.name);
  END IF;
  -- To the workspace a list that a project takes over is gone.
  IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' AND (NEW.project_id IS NULL OR OLD.project_id IS NOT DISTINCT FROM NEW.project_id) THEN
    after := jsonb_build_object('name', NEW.name);
  END IF;
  IF after IS NOT NULL AND home IS NOT NULL AND now_is -> 'project_id' = 'null' THEN
    home := NULL;
    before := before || '{"scope": "project"}';
    after := after || '{"scope": "workspace"}';
  END IF;
  IF after IS NOT NULL AND (its -> 'is_default', now_is -> 'is_default') = ('false'::jsonb, 'true'::jsonb) THEN
    before := before || '{"isDefault": false}';
    after := after || '{"isDefault": true}';
  END IF;
  IF before = after THEN
    RETURN NULL;
  END IF;
  PERFORM app.write_audit('settings', TG_TABLE_NAME, false, NULL,
    ARRAY[ROW((its ->> 'workspace_id')::uuid, CASE WHEN home IS NOT NULL THEN ARRAY[home] END, (its ->> 'id')::uuid, NULL,
      COALESCE(after, before) ->> 'name', NULL, NULL)::app.audit_object], before, after);
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.set_default_list(), app.replace_default_list() FROM PUBLIC;

-- ------------------------------------------------------------------------------------- statuses

-- Nothing visible changes, so no new versions: the triggers below only come afterwards.
ALTER TABLE app.status_list ADD COLUMN is_default boolean NOT NULL DEFAULT false;
UPDATE app.status_list l SET is_default = true FROM app.workspace w WHERE l.id = app.first_status_list(w.id);
ALTER TABLE app.status_list ADD CHECK (NOT is_default OR project_id IS NULL);
CREATE UNIQUE INDEX status_list_default_idx ON app.status_list (workspace_id) WHERE is_default;

-- The default one; the oldest only in the moment in which there is none.
CREATE OR REPLACE FUNCTION app.first_status_list(ws uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT l.id FROM app.status_list l
   WHERE l.workspace_id = ws AND l.project_id IS NULL ORDER BY l.is_default DESC, l.created_at, l.id LIMIT 1
$$;

CREATE TRIGGER status_list_default BEFORE INSERT OR UPDATE OF project_id ON app.status_list
  FOR EACH ROW EXECUTE FUNCTION app.set_default_list();
CREATE TRIGGER status_list_default_gone AFTER DELETE OR UPDATE OF project_id ON app.status_list
  FOR EACH ROW WHEN (OLD.is_default) EXECUTE FUNCTION app.replace_default_list();

DROP TRIGGER status_list_version ON app.status_list;
CREATE TRIGGER status_list_version BEFORE UPDATE ON app.status_list
  FOR EACH ROW WHEN ((OLD.name, OLD.project_id, OLD.is_default) IS DISTINCT FROM (NEW.name, NEW.project_id, NEW.is_default))
  EXECUTE FUNCTION app.count_version();
DROP TRIGGER status_list_audit_changed ON app.status_list;
CREATE TRIGGER status_list_audit_changed AFTER UPDATE OF name, project_id, is_default ON app.status_list
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_entry_list();

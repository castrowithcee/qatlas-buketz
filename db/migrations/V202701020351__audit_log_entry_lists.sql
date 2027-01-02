-- What the audit log hears of the lists of statuses and task types, see V202612270915. A list of the workspace that a
-- project takes over is deleted like any other. That a project did, and that others got copies, is a consequence nobody is
-- told: it would show that there are projects which the reader does not know of.

-- As before, and the entry of a list that belongs to a project is told at that place. What comes with a new list is not.
CREATE OR REPLACE FUNCTION app.audit_catalog() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  columns   CONSTANT text[] := ARRAY(SELECT unnest(TG_ARGV));
  its       jsonb;
  home      uuid;
  old_state jsonb;
  new_state jsonb;
BEGIN
  IF app.acting_account() IS NULL OR current_setting('app.is_consequence', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    its := to_jsonb(OLD);
    old_state := app.audit_values(its, columns);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    its := to_jsonb(NEW);
    new_state := app.audit_values(its, columns);
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- A status loses the role of the default only because another one gets it.
    IF new_state -> 'isDefaultDone' = 'false' THEN
      old_state := old_state - 'isDefaultDone';
      new_state := new_state - 'isDefaultDone';
    END IF;
    IF old_state = new_state THEN
      RETURN NULL;
    END IF;
  END IF;
  home := CASE TG_TABLE_NAME
    WHEN 'task_status' THEN (SELECT l.project_id FROM app.status_list l WHERE l.id = (its ->> 'list_id')::uuid)
    WHEN 'task_type' THEN (SELECT l.project_id FROM app.type_list l WHERE l.id = (its ->> 'list_id')::uuid) END;
  PERFORM app.write_audit('settings', CASE TG_TABLE_NAME WHEN 'search_synonym' THEN 'synonym' ELSE TG_TABLE_NAME END,
    false, NULL,
    ARRAY[ROW((its ->> 'workspace_id')::uuid, CASE WHEN home IS NOT NULL THEN ARRAY[home] END, (its ->> 'id')::uuid, NULL,
      COALESCE(its ->> 'name', (SELECT string_agg(t, ', ') FROM jsonb_array_elements_text(its -> 'terms') t)),
      NULL, NULL)::app.audit_object],
    CASE TG_OP WHEN 'UPDATE' THEN app.audit_part(old_state, new_state) ELSE old_state END,
    CASE TG_OP WHEN 'UPDATE' THEN app.audit_part(new_state, old_state) ELSE new_state END);
  RETURN NULL;
END;
$$;

CREATE FUNCTION app.audit_entry_list() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its    CONSTANT jsonb := to_jsonb(COALESCE(OLD, NEW));
  home   CONSTANT uuid := its ->> 'project_id';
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
  IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' AND OLD.project_id IS NOT DISTINCT FROM NEW.project_id THEN
    after := jsonb_build_object('name', NEW.name);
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
CREATE TRIGGER status_list_audit AFTER INSERT OR DELETE ON app.status_list
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_entry_list();
CREATE TRIGGER status_list_audit_changed AFTER UPDATE OF name, project_id ON app.status_list
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_entry_list();
CREATE TRIGGER type_list_audit AFTER INSERT OR DELETE ON app.type_list
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_entry_list();
CREATE TRIGGER type_list_audit_changed AFTER UPDATE OF name, project_id ON app.type_list
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_entry_list();

-- Which lists a project uses, by their names of then.
CREATE FUNCTION app.audit_project_lists() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  before jsonb := '{}';
  after  jsonb := '{}';
BEGIN
  IF app.acting_account() IS NULL OR current_setting('app.is_consequence', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF OLD.status_list_id <> NEW.status_list_id THEN
    before := jsonb_build_object('statusList', (SELECT l.name FROM app.status_list l WHERE l.id = OLD.status_list_id));
    after := jsonb_build_object('statusList', (SELECT l.name FROM app.status_list l WHERE l.id = NEW.status_list_id));
  END IF;
  IF OLD.type_list_id <> NEW.type_list_id THEN
    before := before || jsonb_build_object('typeList', (SELECT l.name FROM app.type_list l WHERE l.id = OLD.type_list_id));
    after := after || jsonb_build_object('typeList', (SELECT l.name FROM app.type_list l WHERE l.id = NEW.type_list_id));
  END IF;
  IF after <> '{}' THEN
    PERFORM app.write_audit('settings', 'project', false, NULL,
      ARRAY[ROW(NEW.workspace_id, ARRAY[NEW.id], NEW.id, NULL, NEW.name, NULL, NULL)::app.audit_object], before, after);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER project_audit_lists AFTER UPDATE OF status_list_id, type_list_id ON app.project
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_project_lists();

-- As before, but not of a rule that only follows its project to the copy of a list.
DROP TRIGGER automation_audit_changed ON app.automation;
CREATE TRIGGER automation_audit_changed
  AFTER UPDATE OF account_id, trigger_type, table_id, trigger_field, trigger_comparison, trigger_value, action, paused_at
  ON app.automation
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND current_setting('app.is_consequence', true) IS DISTINCT FROM 'on'
                     OR OLD.paused_at IS NULL AND NEW.pause_reason <> 'manual')
  EXECUTE FUNCTION app.audit_unattended();

REVOKE EXECUTE ON FUNCTION app.audit_entry_list(), app.audit_project_lists() FROM PUBLIC;

-- The audit log also hears of who shares the tasks of a project, of the protection and time zone of a base, and of how
-- an app is protected against bots.

-- Of a base restricted is part of its protection: one value for both, as the app tells it.
CREATE FUNCTION app.audit_protected(its jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT its || CASE WHEN its -> 'restricted' = 'true' THEN '{"protection": "restricted"}' ELSE '{}' END::jsonb
$$;

-- As before, with the protection of a base.
CREATE OR REPLACE FUNCTION app.audit_setting() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_place CONSTANT boolean := TG_TABLE_NAME IN ('project', 'teamspace', 'base');
  its      CONSTANT jsonb := to_jsonb(NEW);
  columns  CONSTANT text[] := ARRAY(
    SELECT a.attname::text FROM pg_trigger t JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr)
     WHERE t.tgrelid = TG_RELID AND t.tgname = TG_NAME);
  old_state CONSTANT jsonb := app.audit_values(app.audit_protected(to_jsonb(OLD)), columns) - 'restricted';
  new_state CONSTANT jsonb := app.audit_values(app.audit_protected(its), columns) - 'restricted';
  id       CONSTANT uuid := its ->> CASE WHEN TG_TABLE_NAME = 'workspace_setting' THEN 'workspace_id' ELSE 'id' END;
BEGIN
  IF app.acting_account() IS NULL OR old_state = new_state OR is_place AND app.place_is_new(id) THEN
    RETURN NULL;
  END IF;
  PERFORM app.write_audit('settings', CASE WHEN is_place THEN TG_TABLE_NAME ELSE 'workspace' END, false, NULL,
    CASE WHEN is_place
         THEN ARRAY[ROW((its ->> 'workspace_id')::uuid, ARRAY[id], id, NULL, its ->> 'name', NULL, NULL)::app.audit_object]
         ELSE app.audit_workspace(id) END,
    app.audit_part(old_state, new_state), app.audit_part(new_state, old_state));
  RETURN NULL;
END;
$$;
DROP TRIGGER project_audit_setting ON app.project;
CREATE TRIGGER project_audit_setting AFTER UPDATE OF name, archived_at, history_access, sharing ON app.project
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();
DROP TRIGGER base_audit_setting ON app.base;
CREATE TRIGGER base_audit_setting AFTER UPDATE OF name, archived_at, time_zone, protection, restricted ON app.base
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();

-- Without a row an app has what a row starts with, so the first one is a change only as far as it differs from that.
CREATE FUNCTION app.audit_app_bot_protection() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  before CONSTANT jsonb := jsonb_build_object('botProtection', COALESCE(OLD.protection, 'workspace'),
    'alwaysAtSignIn', COALESCE(OLD.always_at_sign_in, false));
  after  CONSTANT jsonb := jsonb_build_object('botProtection', COALESCE(NEW.protection, 'workspace'),
    'alwaysAtSignIn', NEW.always_at_sign_in);
BEGIN
  IF app.acting_account() IS NOT NULL AND before <> after THEN
    PERFORM app.write_audit('settings', 'app', false, NULL,
      ARRAY[ROW(NEW.workspace_id, ARRAY[NEW.base_id], NEW.app_id, NULL,
                (SELECT a.name FROM app.base_app a WHERE a.id = NEW.app_id), NULL, NULL)::app.audit_object],
      app.audit_part(before, after), app.audit_part(after, before));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_app_bot_protection_audit
  AFTER INSERT OR UPDATE OF protection, always_at_sign_in ON app.base_app_bot_protection
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_app_bot_protection();

REVOKE EXECUTE ON FUNCTION app.audit_protected(jsonb), app.audit_app_bot_protection() FROM PUBLIC;

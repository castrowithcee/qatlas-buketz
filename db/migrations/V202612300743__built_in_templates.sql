-- The templates that come with the app are files of it, see src/lib/templates/built-in. A workspace has all of them but
-- those that it has switched off. The id is that of the file, which no update changes.

CREATE TABLE app.built_in_template_off (
  workspace_id uuid NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  template_id  uuid NOT NULL,
  PRIMARY KEY (workspace_id, template_id)
);

-- Whoever sees templates has to know which ones are off. Changes go through the function below.
REVOKE INSERT, UPDATE, DELETE ON app.built_in_template_off FROM buketz_app;
ALTER TABLE app.built_in_template_off ENABLE ROW LEVEL SECURITY;
CREATE POLICY built_in_template_off_select ON app.built_in_template_off FOR SELECT
  USING (app.is_workspace_member(workspace_id) AND app.is_full_member(workspace_id, app.acting_account()));

-- Only in person with a confirmed second factor, as in app.change_calendar_titles. Setting what already is changes
-- nothing. That there is such a template the app has checked.
CREATE FUNCTION app.switch_built_in_template(ws uuid, template uuid, is_on boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'workspace_settings.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an admin of the workspace changes its settings'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One change after the other, so that the log tells the state before each.
  PERFORM 1 FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF is_on THEN
    DELETE FROM app.built_in_template_off o WHERE o.workspace_id = ws AND o.template_id = template;
  ELSE
    INSERT INTO app.built_in_template_off (workspace_id, template_id) VALUES (ws, template) ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

-- As the other settings of a workspace, with the ids of all that are off before and after.
CREATE FUNCTION app.audit_built_in_template() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its      CONSTANT app.built_in_template_off := COALESCE(NEW, OLD);
  others   CONSTANT uuid[] := ARRAY(
    SELECT o.template_id FROM app.built_in_template_off o
     WHERE o.workspace_id = its.workspace_id AND o.template_id <> its.template_id ORDER BY o.template_id);
  rest     CONSTANT jsonb := jsonb_build_object('builtInTemplatesOff', others);
  whole    CONSTANT jsonb := jsonb_build_object('builtInTemplatesOff', others || its.template_id);
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    PERFORM app.write_audit('settings', 'workspace', false, NULL, app.audit_workspace(its.workspace_id),
      CASE TG_OP WHEN 'INSERT' THEN rest ELSE whole END, CASE TG_OP WHEN 'INSERT' THEN whole ELSE rest END);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.audit_built_in_template() FROM PUBLIC;
CREATE TRIGGER built_in_template_off_audit AFTER INSERT OR DELETE ON app.built_in_template_off
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_built_in_template();

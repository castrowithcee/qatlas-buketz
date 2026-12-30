-- A project can have a field shown at its tasks also while it is empty.
ALTER TABLE app.project_field ADD COLUMN always_shown boolean NOT NULL DEFAULT false;

DROP TRIGGER project_field_audit ON app.project_field;
CREATE TRIGGER project_field_audit AFTER INSERT OR DELETE ON app.project_field
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_field_binding('target', 'required', 'always_shown', 'default_value');
DROP TRIGGER project_field_audit_changed ON app.project_field;
CREATE TRIGGER project_field_audit_changed AFTER UPDATE OF target, required, always_shown, default_value ON app.project_field
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_field_binding('target', 'required', 'always_shown', 'default_value');

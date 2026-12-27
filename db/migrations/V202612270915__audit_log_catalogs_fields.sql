-- What the audit log hears of the catalogs, synonyms and custom fields of a workspace, see app.write_audit. As in
-- V202612270850: before and after hold only what changed. Position alone is no change. What a trigger or a foreign key
-- takes along is left out, as is what is there from the start of a workspace or project.
--
-- A trigger names the columns it tells of in its arguments, and in UPDATE OF where it has no transition tables. So a
-- new column of one of these tables needs a source or a reason, see tests/integration/protokoll-vollstaendig.test.ts.

-- ------------------------------------------------------------------------------------- catalogs and synonyms

CREATE FUNCTION app.audit_catalog() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  columns   CONSTANT text[] := ARRAY(SELECT unnest(TG_ARGV));
  its       jsonb;
  old_state jsonb;
  new_state jsonb;
BEGIN
  IF app.acting_account() IS NULL THEN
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
  PERFORM app.write_audit('settings', CASE TG_TABLE_NAME WHEN 'search_synonym' THEN 'synonym' ELSE TG_TABLE_NAME END,
    false, NULL,
    ARRAY[ROW((its ->> 'workspace_id')::uuid, NULL, (its ->> 'id')::uuid, NULL,
      COALESCE(its ->> 'name', (SELECT string_agg(t, ', ') FROM jsonb_array_elements_text(its -> 'terms') t)),
      NULL, NULL)::app.audit_object],
    CASE TG_OP WHEN 'UPDATE' THEN app.audit_part(old_state, new_state) ELSE old_state END,
    CASE TG_OP WHEN 'UPDATE' THEN app.audit_part(new_state, old_state) ELSE new_state END);
  RETURN NULL;
END;
$$;

CREATE TRIGGER task_status_audit AFTER INSERT OR DELETE ON app.task_status
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_catalog('name', 'active', 'category', 'is_default_done');
CREATE TRIGGER task_status_audit_changed AFTER UPDATE OF name, active, category, is_default_done ON app.task_status
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_catalog('name', 'active', 'category', 'is_default_done');
CREATE TRIGGER task_type_audit AFTER INSERT OR DELETE ON app.task_type
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('name', 'active');
CREATE TRIGGER task_type_audit_changed AFTER UPDATE OF name, active ON app.task_type
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('name', 'active');
CREATE TRIGGER label_audit AFTER INSERT OR DELETE ON app.label
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('name', 'active', 'color');
CREATE TRIGGER label_audit_changed AFTER UPDATE OF name, active, color ON app.label
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('name', 'active', 'color');
CREATE TRIGGER page_type_audit AFTER INSERT OR DELETE ON app.page_type
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('name', 'active');
CREATE TRIGGER page_type_audit_changed AFTER UPDATE OF name, active ON app.page_type
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('name', 'active');
CREATE TRIGGER project_status_audit AFTER INSERT OR DELETE ON app.project_status
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('name', 'active', 'color');
CREATE TRIGGER project_status_audit_changed AFTER UPDATE OF name, active, color ON app.project_status
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('name', 'active', 'color');
CREATE TRIGGER search_synonym_audit AFTER INSERT OR DELETE ON app.search_synonym
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('terms');
CREATE TRIGGER search_synonym_audit_changed AFTER UPDATE OF terms ON app.search_synonym
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_catalog('terms');

-- ------------------------------------------------------------------------------------- custom fields

-- A field of one project is told at that place, so nothing is told of one in a personal area. The description is long.
CREATE FUNCTION app.audit_field() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  columns   CONSTANT text[] := ARRAY(SELECT c FROM unnest(TG_ARGV) c WHERE c <> 'description');
  its       app.field_definition;
  old_state jsonb;
  new_state jsonb;
  word      text;
BEGIN
  -- The default values that a conversion turns are a consequence of it, see app.audit_field_binding.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.type <> NEW.type THEN
      PERFORM set_config('buketz.converted_field', NEW.id::text, true);
    END IF;
  END IF;
  IF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    its := OLD;
    old_state := app.audit_values(to_jsonb(OLD), columns);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    its := NEW;
    new_state := app.audit_values(to_jsonb(NEW), columns);
  END IF;
  IF its.project_id IS NOT NULL AND app.place_is_new(its.project_id) THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    word := app.audit_word(NULLIF(OLD.description, ''), NULLIF(NEW.description, ''));
    IF old_state = new_state AND word IS NULL THEN
      RETURN NULL;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    word := app.audit_word(NULL, NULLIF(NEW.description, ''));
  END IF;
  PERFORM app.write_audit('settings', 'field', false, NULL,
    ARRAY[ROW(its.workspace_id, CASE WHEN its.project_id IS NOT NULL THEN ARRAY[its.project_id] END, its.id, NULL,
      its.name, NULL, NULL)::app.audit_object],
    CASE TG_OP WHEN 'UPDATE' THEN app.audit_part(old_state, new_state) ELSE old_state END,
    CASE TG_OP WHEN 'UPDATE' THEN app.audit_part(new_state, old_state) ELSE new_state END
      || jsonb_strip_nulls(jsonb_build_object('description', word)));
  RETURN NULL;
END;
$$;
CREATE TRIGGER field_definition_audit AFTER INSERT OR DELETE ON app.field_definition
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_field('name', 'type', 'archived', 'description');
CREATE TRIGGER field_definition_audit_changed AFTER UPDATE OF name, type, archived, description ON app.field_definition
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_field('name', 'type', 'archived', 'description');

-- A change of the options is one of their field, once per statement, which a conversion fills with many: the names
-- before and after of those that changed, and of a color only that it did. Without column list because of the transition tables.
CREATE FUNCTION app.audit_field_options() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone    jsonb := '[]';
  added   jsonb := '[]';
  field   app.field_definition;
  before  jsonb;
  after   jsonb;
  colored boolean;
BEGIN
  IF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(o)), '[]') INTO gone FROM old_options o;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(n)), '[]') INTO added FROM new_options n;
  END IF;
  FOR field IN
    SELECT d.* FROM app.field_definition d
     WHERE d.id IN (SELECT (e ->> 'definition_id')::uuid FROM jsonb_array_elements(gone || added) e)
     ORDER BY d.id
  LOOP
    CONTINUE WHEN field.project_id IS NOT NULL AND app.place_is_new(field.project_id);
    WITH changed AS (
      SELECT g.name AS old_name, g.active AS was_active, a.name AS new_name, a.active AS is_active
        FROM (SELECT * FROM jsonb_to_recordset(gone) AS r (id uuid, definition_id uuid, name text, active boolean)
               WHERE r.definition_id = field.id) g
        FULL JOIN (SELECT * FROM jsonb_to_recordset(added) AS r (id uuid, definition_id uuid, name text, active boolean)
                    WHERE r.definition_id = field.id) a ON a.id = g.id
       WHERE (g.name, g.active) IS DISTINCT FROM (a.name, a.active)
    )
    SELECT jsonb_build_object(
             'options', COALESCE(jsonb_agg(old_name ORDER BY old_name) FILTER (WHERE was_active), '[]'),
             'inactiveOptions', COALESCE(jsonb_agg(old_name ORDER BY old_name) FILTER (WHERE NOT was_active), '[]')),
           jsonb_build_object(
             'options', COALESCE(jsonb_agg(new_name ORDER BY new_name) FILTER (WHERE is_active), '[]'),
             'inactiveOptions', COALESCE(jsonb_agg(new_name ORDER BY new_name) FILTER (WHERE NOT is_active), '[]'))
      INTO before, after FROM changed;
    colored := EXISTS (
      SELECT 1 FROM jsonb_array_elements(gone) g JOIN jsonb_array_elements(added) a ON a ->> 'id' = g ->> 'id'
       WHERE (a ->> 'definition_id')::uuid = field.id AND a ->> 'color' <> g ->> 'color');
    CONTINUE WHEN before = after AND NOT colored;
    PERFORM app.write_audit('settings', 'field', false, NULL,
      ARRAY[ROW(field.workspace_id, CASE WHEN field.project_id IS NOT NULL THEN ARRAY[field.project_id] END, field.id,
        NULL, field.name, NULL, NULL)::app.audit_object],
      app.audit_part(before, after),
      app.audit_part(after, before) || CASE WHEN colored THEN '{"optionColor": "changed"}'::jsonb ELSE '{}' END);
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER field_option_audit_added AFTER INSERT ON app.field_option REFERENCING NEW TABLE AS new_options
  FOR EACH STATEMENT WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_field_options('name', 'color', 'active');
CREATE TRIGGER field_option_audit_changed AFTER UPDATE ON app.field_option
  REFERENCING OLD TABLE AS old_options NEW TABLE AS new_options
  FOR EACH STATEMENT WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_field_options('name', 'color', 'active');
CREATE TRIGGER field_option_audit_removed AFTER DELETE ON app.field_option REFERENCING OLD TABLE AS old_options
  FOR EACH STATEMENT WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_field_options('name', 'color', 'active');

-- The field in a project, told at that place. A default value can name an account or an option.
CREATE FUNCTION app.audit_field_binding() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  columns   CONSTANT text[] := ARRAY(SELECT c FROM unnest(TG_ARGV) c WHERE c <> 'default_value');
  its       app.project_field;
  old_state jsonb;
  new_state jsonb;
  word      text;
BEGIN
  IF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    its := OLD;
    old_state := app.audit_values(to_jsonb(OLD), columns);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    its := NEW;
    new_state := app.audit_values(to_jsonb(NEW), columns);
  END IF;
  IF app.place_is_new(its.project_id) THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF current_setting('buketz.converted_field', true) IS DISTINCT FROM NEW.definition_id::text THEN
      word := app.audit_word(OLD.default_value::text, NEW.default_value::text);
    END IF;
    IF old_state = new_state AND word IS NULL THEN
      RETURN NULL;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    word := app.audit_word(NULL, NEW.default_value::text);
  END IF;
  PERFORM app.write_audit('settings', 'field', false, NULL,
    ARRAY[ROW(its.workspace_id, ARRAY[its.project_id], its.definition_id, NULL,
      (SELECT d.name FROM app.field_definition d WHERE d.id = its.definition_id), NULL, NULL)::app.audit_object],
    CASE TG_OP WHEN 'UPDATE' THEN app.audit_part(old_state, new_state) ELSE old_state END,
    CASE TG_OP WHEN 'UPDATE' THEN app.audit_part(new_state, old_state) ELSE new_state END
      || jsonb_strip_nulls(jsonb_build_object('defaultValue', word)));
  RETURN NULL;
END;
$$;
CREATE TRIGGER project_field_audit AFTER INSERT OR DELETE ON app.project_field
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_field_binding('target', 'required', 'default_value');
CREATE TRIGGER project_field_audit_changed AFTER UPDATE OF target, required, default_value ON app.project_field
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_field_binding('target', 'required', 'default_value');

-- ------------------------------------------------------------------------------------- bot protection

-- As before, and with the columns it compares, so that a new one does not pass unnoticed.
DROP TRIGGER workspace_bot_protection_audit ON app.workspace_bot_protection;
CREATE TRIGGER workspace_bot_protection_audit AFTER UPDATE OF protection, site_key, secret
  ON app.workspace_bot_protection
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_bot_protection();

-- Not even for a table of one's own.
REVOKE EXECUTE ON FUNCTION app.audit_catalog(), app.audit_field(), app.audit_field_options(),
  app.audit_field_binding() FROM PUBLIC;

-- A custom field changes what it belongs to. One of a project becomes one of the workspace by losing its project, which
-- the policies already leave to whoever manages both. The other way round a project gets a field of its own in place of
-- the one of the workspace, which stays as it is for everybody else.

-- As before, and when a field of a project becomes one of the workspace. It is told at no place, as the field belongs to
-- none any more, and says nothing of the project. From a personal area nothing is told.
CREATE OR REPLACE FUNCTION app.audit_field() RETURNS trigger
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
    IF OLD.project_id IS NOT NULL AND NEW.project_id IS NULL THEN
      IF app.is_private_place(OLD.project_id) THEN
        RETURN NULL;
      END IF;
      old_state := old_state || '{"scope": "project"}';
      new_state := new_state || '{"scope": "workspace"}';
    END IF;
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
DROP TRIGGER field_definition_audit_changed ON app.field_definition;
CREATE TRIGGER field_definition_audit_changed
  AFTER UPDATE OF name, type, archived, description, project_id ON app.field_definition
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_field('name', 'type', 'archived', 'description');

-- The text with every id that is a key of ids replaced by its value.
CREATE FUNCTION app.swap_ids(content text, ids jsonb) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  pair record;
BEGIN
  FOR pair IN SELECT e.key, e.value FROM jsonb_each_text(ids) e LOOP
    content := replace(content, pair.key, pair.value);
  END LOOP;
  RETURN content;
END;
$$;

-- Gives the project p a field of its own in place of the field f of the workspace, as far as its tasks are concerned:
-- with the same name, description, type and options, and with the binding and the values of its tasks, also of those in
-- the trash and of those that the acting account does not see. A task that is in other projects too keeps its value of f
-- besides. The saved views and the rules of the project name the new field from then on.
--
-- The history of the tasks stays silent, as no value changes for anybody, which also keeps rules and webhooks quiet.
--
-- Returns what changed, also hidden from the acting account: the result is only for the sequence of changes. An error
-- loses its text and detail on the way out, which could quote a value in a log.
CREATE FUNCTION app.detach_field(f uuid, p uuid, expected_version integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  own_field     CONSTANT uuid := gen_random_uuid();
  field_key     CONSTANT text := 'customFields.' || f;
  its           app.field_definition;
  bound         app.project_field;
  held          uuid[];
  -- Those of held that keep their value of f.
  elsewhere     uuid[];
  option_map    jsonb;
  id_map        jsonb;
  made_options  jsonb;
  changed_tasks jsonb;
  changed_views jsonb;
BEGIN
  IF NOT app.has_place_permission(p, 'project.manage') OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to detach the field' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Never waits for a lock while it holds another, as others take them in different orders: writers of values hold a task
  -- and then wait for the definition, those of bindings and views wait for the sequence of changes.
  LOOP
    -- Leaving the block with an error gives back the locks taken in it.
    BEGIN
      PERFORM 1 FROM app.automation r
        WHERE r.place_id = p AND (r.trigger_field = field_key OR r.action ->> 'field' = field_key)
          FOR NO KEY UPDATE NOWAIT;
      PERFORM 1 FROM app.saved_view s
        WHERE s.project_id = p AND strpos(s.options::text, f::text) > 0 FOR NO KEY UPDATE NOWAIT;
      -- A value that only other projects in personal areas know is none of this project, see app.field_value.private_in.
      held := ARRAY(
        SELECT t.id FROM app.task t
         WHERE t.id IN (
           SELECT v.task_id FROM app.field_value v
             JOIN app.task_project tp ON tp.task_id = v.task_id AND tp.project_id = p
            WHERE v.definition_id = f AND (v.private_in IS NULL OR p = ANY (v.private_in)))
           FOR NO KEY UPDATE OF t NOWAIT);
      PERFORM 1 FROM app.field_definition d WHERE d.id = f FOR UPDATE NOWAIT;
      -- The lock of the list of bindings, as in src/lib/fields. And no task may have got a value before the definition
      -- was locked.
      IF NOT pg_try_advisory_xact_lock(hashtextextended('project_field:' || p, 0)) OR EXISTS (
        SELECT v.task_id FROM app.field_value v
          JOIN app.task_project tp ON tp.task_id = v.task_id AND tp.project_id = p
         WHERE v.definition_id = f AND (v.private_in IS NULL OR p = ANY (v.private_in))
        EXCEPT SELECT unnest(held)) THEN
        RAISE lock_not_available;
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;

  -- Before the version: nothing is told of a field that the project does not use.
  SELECT b.* INTO bound FROM app.project_field b
   WHERE b.project_id = p AND b.definition_id = f AND b.target = 'task';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_bound');
  END IF;
  SELECT d.* INTO its FROM app.field_definition d WHERE d.id = f;
  IF its.version <> expected_version THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', its.version);
  END IF;
  IF its.project_id IS NOT NULL OR its.archived THEN
    RAISE EXCEPTION 'only a field of the workspace in use can be detached' USING ERRCODE = 'check_violation';
  END IF;
  -- The rules would change with it, and this function passes their policies by.
  IF NOT app.acting_token_may_automate() AND EXISTS (
    SELECT 1 FROM app.automation r
     WHERE r.place_id = p AND (r.trigger_field = field_key OR r.action ->> 'field' = field_key)) THEN
    RETURN jsonb_build_object('status', 'automations_forbidden');
  END IF;

  BEGIN
    INSERT INTO app.field_definition (id, workspace_id, project_id, name, description, type)
    VALUES (own_field, its.workspace_id, p, its.name, its.description, its.type);
    -- Another type only has options of a former one, which keep the history of f readable.
    option_map := (
      SELECT COALESCE(jsonb_object_agg(o.id, gen_random_uuid()), '{}') FROM app.field_option o
       WHERE o.definition_id = f AND its.type IN ('single_select', 'multi_select'));
    id_map := option_map || jsonb_build_object(f::text, own_field);
    WITH made AS (
      INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, icon, position, active)
      SELECT (option_map ->> o.id::text)::uuid, o.workspace_id, own_field, o.name, o.color, o.icon, o.position, o.active
        FROM app.field_option o WHERE o.definition_id = f AND option_map ? o.id::text
      RETURNING id, version
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'version', m.version)), '[]') INTO made_options FROM made m;

    -- Anew with its id, so that the audit log tells that one field goes and another one comes.
    DELETE FROM app.project_field b WHERE b.id = bound.id;
    INSERT INTO app.project_field (id, workspace_id, project_id, definition_id, target, required, always_shown, position,
                                   default_value, version, created_at)
    VALUES (bound.id, bound.workspace_id, p, own_field, bound.target, bound.required, bound.always_shown, bound.position,
            app.swap_ids(bound.default_value::text, option_map)::jsonb, bound.version + 1, bound.created_at);

    -- A project in a personal area only counts where the field means something to it. Otherwise a value that stays would
    -- tell the team of it.
    elsewhere := ARRAY(
      SELECT v.task_id FROM app.field_value v
       WHERE v.definition_id = f AND v.task_id = ANY (held) AND EXISTS (
         SELECT 1 FROM app.task_project o
          WHERE o.task_id = v.task_id AND o.project_id <> p
            AND CASE WHEN v.private_in IS NOT NULL THEN o.project_id = ANY (v.private_in)
                     ELSE NOT app.is_private_place(o.project_id) OR EXISTS (
                       SELECT 1 FROM app.project_field b
                        WHERE b.project_id = o.project_id AND b.definition_id = f AND b.target = 'task') END));
    INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value, number_value, date_value,
                                 boolean_value, option_id, option_ids, account_id)
    SELECT v.workspace_id, own_field, v.type, v.task_id, v.text_value, v.number_value, v.date_value, v.boolean_value,
           (option_map ->> v.option_id::text)::uuid,
           CASE WHEN v.option_ids IS NOT NULL THEN ARRAY(
             SELECT (option_map ->> o.id::text)::uuid FROM unnest(v.option_ids) WITH ORDINALITY o (id, n) ORDER BY o.n) END,
           v.account_id
      FROM app.field_value v WHERE v.definition_id = f AND v.task_id = ANY (elsewhere);
    UPDATE app.field_value v
       SET definition_id = own_field,
           option_id = (option_map ->> v.option_id::text)::uuid,
           option_ids = CASE WHEN v.option_ids IS NOT NULL THEN ARRAY(
             SELECT (option_map ->> o.id::text)::uuid FROM unnest(v.option_ids) WITH ORDINALITY o (id, n) ORDER BY o.n) END
     WHERE v.definition_id = f AND v.task_id = ANY (held) AND v.task_id <> ALL (elsewhere);
    -- What the team no longer uses f for belongs to the personal areas that do.
    UPDATE app.field_value v SET private_in = app.private_field_projects(v.task_id, f)
     WHERE v.definition_id = f AND v.task_id = ANY (elsewhere) AND v.private_in IS NULL
       AND app.private_field_projects(v.task_id, f) IS NOT NULL;
    -- Values are part of the object: the new time makes the trigger count the version of the task.
    WITH counted AS (
      UPDATE app.task t SET updated_at = clock_timestamp()
       WHERE t.id = ANY (held) AND EXISTS (
         SELECT 1 FROM app.field_value v
          WHERE v.task_id = t.id AND v.definition_id = own_field AND NOT app.is_hidden_value(v))
      RETURNING t.id
    )
    SELECT COALESCE(jsonb_agg(c.id ORDER BY c.id), '[]') INTO changed_tasks FROM counted c;

    -- Also the personal views of others. A rule goes on acting for whom it did.
    WITH turned AS (
      UPDATE app.saved_view s SET options = app.swap_ids(s.options::text, id_map)::jsonb
       WHERE s.project_id = p AND strpos(s.options::text, f::text) > 0
      RETURNING s.id, s.version, s.shared, s.created_by
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'id', c.id, 'version', c.version, 'onlyFor', CASE WHEN NOT c.shared THEN c.created_by END)), '[]')
      INTO changed_views FROM turned c;
    UPDATE app.automation r
       SET trigger_field = app.swap_ids(r.trigger_field, id_map),
           trigger_value = app.swap_ids(r.trigger_value::text, id_map)::jsonb,
           action = app.swap_ids(r.action::text, id_map)::jsonb
     WHERE r.place_id = p AND (r.trigger_field = field_key OR r.action ->> 'field' = field_key);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'the field could not be detached' USING ERRCODE = SQLSTATE;
  END;
  RETURN jsonb_build_object('status', 'detached', 'fieldId', own_field, 'projectFieldId', bound.id,
                            'options', made_options, 'tasks', changed_tasks, 'views', changed_views);
END;
$$;

REVOKE EXECUTE ON FUNCTION app.swap_ids(text, jsonb) FROM PUBLIC;

-- Takes the field of a binding from the tasks of the project. Every value stays. One that only projects in personal
-- areas use from then on belongs to them, see app.field_value.private_in, until a project of the team binds the field
-- again. There is no policy that deletes a binding, so that this cannot be left out.
--
-- Returns the tasks whose values the team no longer sees.
CREATE FUNCTION app.unbind_field(p uuid, binding uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f       uuid;
  held    uuid[];
  changed jsonb;
BEGIN
  IF NOT app.has_place_permission(p, 'project.manage') OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to remove the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT b.definition_id INTO f FROM app.project_field b
   WHERE b.id = binding AND b.project_id = p AND b.target = 'task';
  IF NOT FOUND THEN
    RETURN '[]';
  END IF;
  -- Writers of values hold the task first.
  held := ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.id IN (
       SELECT v.task_id FROM app.field_value v
         JOIN app.task_project tp ON tp.task_id = v.task_id AND tp.project_id = p
        WHERE v.definition_id = f AND v.private_in IS NULL)
     ORDER BY t.id FOR NO KEY UPDATE OF t);
  DELETE FROM app.project_field b WHERE b.id = binding;
  WITH hidden AS (
    UPDATE app.field_value v SET private_in = app.private_field_projects(v.task_id, f)
     WHERE v.definition_id = f AND v.task_id = ANY (held) AND v.private_in IS NULL
       AND app.private_field_projects(v.task_id, f) IS NOT NULL
    RETURNING v.task_id
  ), counted AS (
    UPDATE app.task t SET updated_at = clock_timestamp()
     WHERE t.id IN (SELECT h.task_id FROM hidden h)
    RETURNING t.id
  )
  SELECT COALESCE(jsonb_agg(c.id ORDER BY c.id), '[]') INTO changed FROM counted c;
  RETURN changed;
END;
$$;

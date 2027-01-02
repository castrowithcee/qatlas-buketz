-- Custom fields and their options can be deleted. A deleted field lies in the trash of its workspace with its values and
-- bindings, which the policies hide from everybody and everything, until the worker takes them for good. A project that
-- uses a deleted field of the workspace keeps it as a field of its own, which also holds for one that the acting account
-- does not see.
--
-- The names of a deleted field and of a deleted option stay for good, the history of tasks and pages refers to them.

-- ------------------------------------------------------------------------------------------------------- the trash

-- With the names of the columns that app.stamp_page_deletion fills.
ALTER TABLE app.field_definition
  ADD COLUMN deleted_at         timestamptz,
  ADD COLUMN deleted_by         uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN deleted_by_token   uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN deleted_token_name text,
  -- The worker has begun to delete the values. Only the name is left then.
  ADD COLUMN purge_started_at   timestamptz,
  ADD CONSTRAINT field_definition_deletion_check CHECK (
    deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name, purge_started_at) = 0);
ALTER TABLE app.field_option
  ADD COLUMN deleted_at         timestamptz,
  ADD COLUMN deleted_by         uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN deleted_by_token   uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN deleted_token_name text,
  -- The places in personal areas, and these areas, where a value still has the deleted option. Whoever deleted it learns
  -- nothing of them, and there it stays readable like one that is not active.
  ADD COLUMN kept_in            uuid[],
  ADD CONSTRAINT field_option_deletion_check CHECK (
    deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name, kept_in) = 0),
  ADD CONSTRAINT field_option_deleted_check CHECK (deleted_at IS NULL OR NOT active);
-- Of a deleted field. In the rows themselves, as the values are read far more often than any field is deleted.
ALTER TABLE app.field_value ADD COLUMN trashed boolean NOT NULL DEFAULT false;
ALTER TABLE app.project_field ADD COLUMN trashed boolean NOT NULL DEFAULT false;

CREATE INDEX field_definition_trash_idx ON app.field_definition (workspace_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX field_definition_deleted_by_idx ON app.field_definition (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX field_definition_deleted_by_token_idx ON app.field_definition (deleted_by_token) WHERE deleted_by_token IS NOT NULL;
CREATE INDEX field_option_trash_idx ON app.field_option (workspace_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX field_option_deleted_by_idx ON app.field_option (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX field_option_deleted_by_token_idx ON app.field_option (deleted_by_token) WHERE deleted_by_token IS NOT NULL;

-- Only the operations of the trash and what names the entries of a history open it, see src/lib/fields/trash.ts.
CREATE POLICY field_definition_not_deleted ON app.field_definition AS RESTRICTIVE FOR SELECT
  USING (deleted_at IS NULL OR (SELECT current_setting('app.field_trash', true)) = 'on');
CREATE POLICY field_option_not_deleted ON app.field_option AS RESTRICTIVE FOR SELECT
  USING (deleted_at IS NULL OR (SELECT current_setting('app.field_trash', true)) = 'on'
    OR kept_in && ARRAY(SELECT app.places_with_permission('project.view')));
CREATE POLICY field_option_not_deleted_changed ON app.field_option AS RESTRICTIVE FOR UPDATE
  USING (deleted_at IS NULL OR (SELECT current_setting('app.field_trash', true)) = 'on');
CREATE POLICY field_value_not_trashed ON app.field_value AS RESTRICTIVE USING (NOT trashed);
CREATE POLICY project_field_not_trashed ON app.project_field AS RESTRICTIVE USING (NOT trashed);

CREATE TRIGGER field_definition_deletion BEFORE UPDATE ON app.field_definition
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)) EXECUTE FUNCTION app.stamp_page_deletion();
CREATE TRIGGER field_option_deletion BEFORE UPDATE ON app.field_option
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)) EXECUTE FUNCTION app.stamp_page_deletion();
CREATE TRIGGER field_definition_token_delete BEFORE UPDATE OF deleted_at ON app.field_definition
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.require_token_delete();
CREATE TRIGGER field_option_token_delete BEFORE UPDATE OF deleted_at ON app.field_option
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.require_token_delete();

-- As before, and for fields and their options.
CREATE OR REPLACE FUNCTION app.rename_page_deletion_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.file SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.board SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_table_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_field_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_entry_with_trash SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.base_app SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.field_definition SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.field_option SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  RETURN NULL;
END;
$$;

-- As before, and with the deleted fields and options. Those of a personal area are left out like everything there.
CREATE OR REPLACE FUNCTION app.unconfirmed_trash_loss(
  ws uuid, own integer, most jsonb, shorter boolean, confirmed integer
) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lost.entries
    FROM (SELECT count(*)::integer AS entries
            FROM (SELECT t.workspace_id, t.deleted_at FROM app.task t
                   WHERE t.deleted_at IS NOT NULL AND NOT app.is_private_task(t.id)
                  UNION ALL
                  SELECT p.workspace_id, p.deleted_at FROM app.page p
                   WHERE p.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(p.place_id)
                  UNION ALL
                  SELECT f.workspace_id, f.deleted_at FROM app.file f
                   WHERE f.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(f.place_id)
                  UNION ALL
                  SELECT b.workspace_id, b.deleted_at FROM app.board b
                   WHERE b.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(b.place_id)
                  UNION ALL
                  SELECT x.workspace_id, x.deleted_at FROM app.trashed_place x
                   WHERE x.purge_started_at IS NULL AND NOT app.is_private_place(x.place_id)
                  UNION ALL
                  SELECT bt.workspace_id, bt.deleted_at FROM app.base_table_with_trash bt
                   WHERE bt.deleted_at IS NOT NULL AND bt.purge_started_at IS NULL
                     AND NOT app.is_private_place(bt.base_id)
                  UNION ALL
                  SELECT bf.workspace_id, bf.deleted_at FROM app.base_field_with_trash bf
                   WHERE bf.deleted_at IS NOT NULL AND bf.purge_started_at IS NULL
                     AND NOT app.is_private_place(bf.base_id)
                  UNION ALL
                  SELECT be.workspace_id, be.deleted_at FROM app.base_entry_with_trash be
                   WHERE be.deleted_at IS NOT NULL AND NOT app.is_private_place(be.base_id)
                  UNION ALL
                  SELECT ba.workspace_id, ba.deleted_at FROM app.base_app ba
                   WHERE ba.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(ba.base_id)
                  UNION ALL
                  SELECT fd.workspace_id, fd.deleted_at FROM app.field_definition fd
                   WHERE fd.deleted_at IS NOT NULL AND fd.purge_started_at IS NULL
                     AND (fd.project_id IS NULL OR NOT app.is_private_place(fd.project_id))
                  UNION ALL
                  SELECT fo.workspace_id, fo.deleted_at FROM app.field_option fo
                    JOIN app.field_definition od ON od.id = fo.definition_id AND od.deleted_at IS NULL
                   WHERE fo.deleted_at IS NOT NULL
                     AND (od.project_id IS NULL OR NOT app.is_private_place(od.project_id))) e
            JOIN app.workspace_setting s ON s.workspace_id = e.workspace_id
           WHERE (ws IS NULL OR e.workspace_id = ws)
             AND app.trash_end(e.deleted_at, app.effective_trash_days(
                   CASE WHEN ws IS NULL THEN s.trash_days ELSE own END, most)) <= now()
             AND app.trash_until(e.workspace_id, e.deleted_at) > now()) lost
   WHERE (shorter OR lost.entries > 0) AND confirmed IS DISTINCT FROM lost.entries
$$;

-- -------------------------------------------------------- what reads values and bindings past the policies, as before

CREATE OR REPLACE FUNCTION app.task_requirements() RETURNS TABLE (task_id uuid, project_id uuid, field_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT tp.task_id, tp.project_id, b.definition_id
    FROM app.task_project tp
    JOIN app.project_field b ON b.project_id = tp.project_id AND b.target = 'task' AND b.required AND NOT b.trashed
    JOIN app.field_definition d ON d.id = b.definition_id AND NOT d.archived
   WHERE tp.grants AND tp.project_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x))
$$;

CREATE OR REPLACE VIEW app.visible_task_value AS
  SELECT v.task_id, v.definition_id, v.text_value, v.number_value, v.date_value, v.boolean_value,
         v.option_id, v.option_ids, v.account_id
    FROM app.field_value v
   WHERE NOT v.trashed
     AND (v.private_in IS NULL OR EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = v.task_id AND tp.grants AND tp.project_id = ANY (v.private_in)
              AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE))
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = v.task_id AND tp.grants
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE)
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = v.task_id AND x.deleted_at IS NOT NULL);

CREATE OR REPLACE FUNCTION app.automation_fault(account uuid, place uuid, field text, action jsonb) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.auth_user u
                  WHERE u.id = account AND u.locked_at IS NULL AND u.deleted_at IS NULL)
     OR NOT app.account_has_place_permission(account, place, 'project.manage') THEN
    RETURN 'access_lost';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY[field, CASE WHEN action ->> 'type' = 'set_field' THEN action ->> 'field' END]) AS n (name)
     WHERE n.name LIKE 'customFields.%' AND NOT EXISTS (
       SELECT 1 FROM app.project_field b JOIN app.field_definition d ON d.id = b.definition_id AND NOT d.archived
        WHERE b.project_id = place AND b.target = 'task' AND NOT b.trashed AND b.definition_id = substr(n.name, 14)::uuid)) THEN
    RETURN 'field_unavailable';
  END IF;
  IF action ->> 'type' = 'create_task'
     AND (app.project_is_archived((action ->> 'projectId')::uuid)
       OR NOT app.account_has_place_permission(account, (action ->> 'projectId')::uuid, 'project.edit')) THEN
    RETURN 'project_unavailable';
  END IF;
  IF action ->> 'type' = 'call_webhook' AND NOT EXISTS (
    SELECT 1 FROM app.webhook w WHERE w.id = (action ->> 'webhookId')::uuid
                                  AND COALESCE(w.project_id, w.base_id) = place) THEN
    RETURN 'webhook_unavailable';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.page_field_values(page uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(jsonb_object_agg(v.definition_id, app.field_value_json(v)), '{}')
    FROM app.field_value v WHERE v.page_id = page AND NOT v.trashed
$$;

-- The next three have to agree on which pages have values.
CREATE OR REPLACE FUNCTION app.page_has_values(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.field_value v WHERE v.page_id = p AND NOT v.trashed) $$;

CREATE OR REPLACE FUNCTION app.search_page_values(page uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT string_agg(l.text, E'\n' ORDER BY lower(l.name), l.id)
    FROM (
      SELECT f.id, f.name, normalize(CASE v.type
               WHEN 'text' THEN v.text_value
               WHEN 'single_select' THEN (SELECT o.name FROM app.field_option o WHERE o.id = v.option_id)
               WHEN 'multi_select' THEN (
                 SELECT string_agg(o.name, ', ' ORDER BY o.position, o.id)
                   FROM app.field_option o WHERE o.definition_id = v.definition_id AND o.id = ANY (v.option_ids))
               WHEN 'person' THEN (SELECT u.name FROM app.auth_user u WHERE u.id = v.account_id)
               -- As in the entry of a base: the search takes both signs for the end of a word.
               WHEN 'number' THEN replace(app.field_value_json(v) #>> '{}', '.', ',')
               WHEN 'date' THEN to_char(v.date_value, 'DD.MM.YYYY') END, NFC) AS text
        FROM app.field_value v JOIN app.field_definition f ON f.id = v.definition_id
       WHERE v.page_id = page AND NOT v.trashed) l
   WHERE l.text <> ''
$$;

CREATE OR REPLACE FUNCTION app.search_source_shared_page(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, type_id uuid, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.object_id, s.workspace_id, ARRAY[s.object_id], NULL, NULL::uuid, s.title,
         CASE WHEN x.is_told THEN left(s.body, greatest(s.starts[x.n] - 2, 0)) ELSE s.body END,
         NULL::uuid, NULL, false, s.changed_at, NULL::uuid, '{}'::uuid[], false, NULL::uuid,
         CASE WHEN x.is_told THEN s.starts[:x.n - 1] ELSE s.starts END,
         CASE WHEN x.is_told THEN s.headings[:x.n - 1] ELSE s.headings END
    FROM app.search_source_page(ARRAY(
           SELECT v.page_id FROM app.field_value v
            WHERE v.page_id IS NOT NULL AND NOT v.trashed AND (ids IS NULL OR v.page_id = ANY (ids)))) s
   -- A checkbox alone adds no part.
   CROSS JOIN LATERAL (
     SELECT cardinality(s.headings) AS n, (s.headings[cardinality(s.headings)] = ':values') IS TRUE AS is_told) x
$$;

-- -------------------------------------------------------------------------------------------------- the audit log

-- As before, and a field that goes into the trash is told like one that is gone, one that comes back like a new one.
CREATE OR REPLACE FUNCTION app.audit_field() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  columns   CONSTANT text[] := ARRAY(SELECT c FROM unnest(TG_ARGV) c WHERE c <> 'description');
  happened  text := TG_OP;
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
    IF (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL) THEN
      happened := CASE WHEN NEW.deleted_at IS NULL THEN 'INSERT' ELSE 'DELETE' END;
    END IF;
  END IF;
  IF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  IF happened <> 'INSERT' THEN
    its := OLD;
    old_state := app.audit_values(to_jsonb(OLD), columns);
  END IF;
  IF happened <> 'DELETE' THEN
    its := NEW;
    new_state := app.audit_values(to_jsonb(NEW), columns);
  END IF;
  IF its.project_id IS NOT NULL AND app.place_is_new(its.project_id) THEN
    RETURN NULL;
  END IF;
  IF happened = 'UPDATE' THEN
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
  ELSIF happened = 'INSERT' THEN
    word := app.audit_word(NULL, NULLIF(NEW.description, ''));
  END IF;
  PERFORM app.write_audit('settings', 'field', false, NULL,
    ARRAY[ROW(its.workspace_id, CASE WHEN its.project_id IS NOT NULL THEN ARRAY[its.project_id] END, its.id, NULL,
      its.name, NULL, NULL)::app.audit_object],
    CASE happened WHEN 'UPDATE' THEN app.audit_part(old_state, new_state) ELSE old_state END,
    CASE happened WHEN 'UPDATE' THEN app.audit_part(new_state, old_state) ELSE new_state END
      || jsonb_strip_nulls(jsonb_build_object('description', word)));
  RETURN NULL;
END;
$$;

-- As before, and a deleted option counts as gone.
CREATE OR REPLACE FUNCTION app.audit_field_options() RETURNS trigger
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
  signed  boolean;
BEGIN
  IF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(o)), '[]') INTO gone FROM old_options o WHERE o.deleted_at IS NULL;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(n)), '[]') INTO added FROM new_options n WHERE n.deleted_at IS NULL;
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
    signed := EXISTS (
      SELECT 1 FROM jsonb_array_elements(gone) g JOIN jsonb_array_elements(added) a ON a ->> 'id' = g ->> 'id'
       WHERE (a ->> 'definition_id')::uuid = field.id AND a ->> 'icon' IS DISTINCT FROM g ->> 'icon');
    CONTINUE WHEN before = after AND NOT colored AND NOT signed;
    PERFORM app.write_audit('settings', 'field', false, NULL,
      ARRAY[ROW(field.workspace_id, CASE WHEN field.project_id IS NOT NULL THEN ARRAY[field.project_id] END, field.id,
        NULL, field.name, NULL, NULL)::app.audit_object],
      app.audit_part(before, after),
      app.audit_part(after, before) || CASE WHEN colored THEN '{"optionColor": "changed"}'::jsonb ELSE '{}' END
        || CASE WHEN signed THEN '{"optionIcon": "changed"}'::jsonb ELSE '{}' END);
  END LOOP;
  RETURN NULL;
END;
$$;

-- As before, but silent about what follows from the deletion of a field or an option, as in V202701020351: it would show
-- that there are projects which the reader does not know of.
DROP TRIGGER field_definition_audit ON app.field_definition;
CREATE TRIGGER field_definition_audit AFTER INSERT OR DELETE ON app.field_definition
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND current_setting('app.is_consequence', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION app.audit_field('name', 'type', 'archived', 'description');
DROP TRIGGER field_definition_audit_changed ON app.field_definition;
CREATE TRIGGER field_definition_audit_changed
  AFTER UPDATE OF name, type, archived, description, project_id, deleted_at ON app.field_definition
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_field('name', 'type', 'archived', 'description');
DROP TRIGGER field_option_audit_added ON app.field_option;
CREATE TRIGGER field_option_audit_added AFTER INSERT ON app.field_option REFERENCING NEW TABLE AS new_options
  FOR EACH STATEMENT
  WHEN (pg_trigger_depth() = 0 AND current_setting('app.is_consequence', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION app.audit_field_options('name', 'color', 'icon', 'active');
DROP TRIGGER field_option_audit_changed ON app.field_option;
CREATE TRIGGER field_option_audit_changed AFTER UPDATE ON app.field_option
  REFERENCING OLD TABLE AS old_options NEW TABLE AS new_options
  FOR EACH STATEMENT WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.audit_field_options('name', 'color', 'icon', 'active', 'deleted_at');
DROP TRIGGER project_field_audit_changed ON app.project_field;
CREATE TRIGGER project_field_audit_changed AFTER UPDATE OF target, required, always_shown, default_value ON app.project_field
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND current_setting('app.is_consequence', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION app.audit_field_binding('target', 'required', 'always_shown', 'default_value');

-- -------------------------------------------------------------------------------------- a field of its own for a project

-- A copy of the field f for the project p alone, with its options. One that is deleted only comes along where a value or
-- a default still has it. ids: the former ids of the field and of its options with the new ones, option_ids: without the
-- field.
CREATE FUNCTION app.copy_field(f uuid, p uuid, OUT made uuid, OUT option_ids jsonb, OUT ids jsonb, OUT options jsonb)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  INSERT INTO app.field_definition (workspace_id, project_id, name, description, type, archived)
  SELECT d.workspace_id, p, d.name, d.description, d.type, d.archived FROM app.field_definition d WHERE d.id = f
  RETURNING id INTO made;
  -- Another type only has options of a former one, which keep the history of f readable.
  SELECT COALESCE(jsonb_object_agg(x.id, gen_random_uuid()), '{}') INTO option_ids
    FROM app.field_option x JOIN app.field_definition d ON d.id = x.definition_id
   WHERE x.definition_id = f AND d.type IN ('single_select', 'multi_select')
     AND (x.deleted_at IS NULL
       OR EXISTS (SELECT 1 FROM app.field_value v
                   WHERE v.definition_id = f AND (v.option_id = x.id OR x.id = ANY (v.option_ids)))
       OR EXISTS (SELECT 1 FROM app.project_field b
                   WHERE b.definition_id = f AND b.default_value @> to_jsonb(x.id)));
  ids := option_ids || jsonb_build_object(f::text, made);
  WITH added AS (
    INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, icon, position, active,
                                  deleted_at, deleted_by, deleted_by_token, deleted_token_name, kept_in)
    SELECT (option_ids ->> x.id::text)::uuid, x.workspace_id, made, x.name, x.color, x.icon, x.position, x.active,
           x.deleted_at, x.deleted_by, x.deleted_by_token, x.deleted_token_name, x.kept_in
      FROM app.field_option x WHERE x.definition_id = f AND option_ids ? x.id::text
    RETURNING id, version, deleted_at
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'version', a.version)) FILTER (WHERE a.deleted_at IS NULL), '[]')
    INTO options FROM added a;
END;
$$;

-- Gives the owners of these values the same of the field made, a copy with these options.
CREATE FUNCTION app.copy_field_values(of_values uuid[], made uuid, option_ids jsonb) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, project_id, page_id, text_value, number_value,
                               date_value, boolean_value, option_id, option_ids, account_id)
  SELECT v.workspace_id, copy_field_values.made, v.type, v.task_id, v.project_id, v.page_id, v.text_value, v.number_value,
         v.date_value, v.boolean_value, (copy_field_values.option_ids ->> v.option_id::text)::uuid,
         CASE WHEN v.option_ids IS NOT NULL THEN ARRAY(
           SELECT (copy_field_values.option_ids ->> x.id::text)::uuid
             FROM unnest(v.option_ids) WITH ORDINALITY x (id, n) ORDER BY x.n) END,
         v.account_id
    FROM app.field_value v WHERE v.id = ANY (copy_field_values.of_values)
$$;

-- The saved views and the rules of the project that name the field f name its copy from then on, also the personal views
-- of others. A rule goes on acting for whom it did. Returns the views.
CREATE FUNCTION app.follow_copied_field(p uuid, f uuid, ids jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  field_key CONSTANT text := 'customFields.' || f;
  changed   jsonb;
BEGIN
  WITH turned AS (
    UPDATE app.saved_view s SET options = app.swap_ids(s.options::text, ids)::jsonb
     WHERE s.project_id = p AND strpos(s.options::text, f::text) > 0
    RETURNING s.id, s.version, s.shared, s.created_by
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', c.id, 'version', c.version, 'onlyFor', CASE WHEN NOT c.shared THEN c.created_by END)), '[]')
    INTO changed FROM turned c;
  UPDATE app.automation r
     SET trigger_field = app.swap_ids(r.trigger_field, ids),
         trigger_value = app.swap_ids(r.trigger_value::text, ids)::jsonb,
         action = app.swap_ids(r.action::text, ids)::jsonb
   WHERE r.place_id = p AND (r.trigger_field = field_key OR r.action ->> 'field' = field_key);
  RETURN changed;
END;
$$;

-- As before, from the parts above.
CREATE OR REPLACE FUNCTION app.detach_field(f uuid, p uuid, expected_version integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  field_key     CONSTANT text := 'customFields.' || f;
  its           app.field_definition;
  bound         app.project_field;
  held          uuid[];
  -- Those of held that keep their value of f.
  elsewhere     uuid[];
  own           record;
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
   WHERE b.project_id = p AND b.definition_id = f AND b.target = 'task' AND NOT b.trashed;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_bound');
  END IF;
  SELECT d.* INTO its FROM app.field_definition d WHERE d.id = f;
  IF its.version <> expected_version THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', its.version);
  END IF;
  IF its.project_id IS NOT NULL OR its.archived OR its.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'only a field of the workspace in use can be detached' USING ERRCODE = 'check_violation';
  END IF;
  -- The rules would change with it, and this function passes their policies by.
  IF NOT app.acting_token_may_automate() AND EXISTS (
    SELECT 1 FROM app.automation r
     WHERE r.place_id = p AND (r.trigger_field = field_key OR r.action ->> 'field' = field_key)) THEN
    RETURN jsonb_build_object('status', 'automations_forbidden');
  END IF;

  BEGIN
    SELECT c.* INTO own FROM app.copy_field(f, p) c;
    -- Anew with its id, so that the audit log tells that one field goes and another one comes.
    DELETE FROM app.project_field b WHERE b.id = bound.id;
    INSERT INTO app.project_field (id, workspace_id, project_id, definition_id, target, required, always_shown, position,
                                   default_value, version, created_at)
    VALUES (bound.id, bound.workspace_id, p, own.made, bound.target, bound.required, bound.always_shown, bound.position,
            app.swap_ids(bound.default_value::text, own.option_ids)::jsonb, bound.version + 1, bound.created_at);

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
    PERFORM app.copy_field_values(ARRAY(
      SELECT v.id FROM app.field_value v WHERE v.definition_id = f AND v.task_id = ANY (elsewhere)),
      own.made, own.option_ids);
    UPDATE app.field_value v
       SET definition_id = own.made,
           option_id = (own.option_ids ->> v.option_id::text)::uuid,
           option_ids = CASE WHEN v.option_ids IS NOT NULL THEN ARRAY(
             SELECT (own.option_ids ->> o.id::text)::uuid
               FROM unnest(v.option_ids) WITH ORDINALITY o (id, n) ORDER BY o.n) END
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
          WHERE v.task_id = t.id AND v.definition_id = own.made AND NOT app.is_hidden_value(v))
      RETURNING t.id
    )
    SELECT COALESCE(jsonb_agg(c.id ORDER BY c.id), '[]') INTO changed_tasks FROM counted c;
    changed_views := app.follow_copied_field(p, f, own.ids);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'the field could not be detached' USING ERRCODE = SQLSTATE;
  END;
  RETURN jsonb_build_object('status', 'detached', 'fieldId', own.made, 'projectFieldId', bound.id,
                            'options', own.options, 'tasks', changed_tasks, 'views', changed_views);
END;
$$;

-- ----------------------------------------------------------------------------------------------- deleting a field

-- Whatever a deletion or its end changes: until the end of the transaction nobody else writes a value of the field, and
-- no binding, view or rule that names it changes. The same for a field in the trash.
--
-- Call it before any other lock, and not in a transaction with other operations. It never waits for a lock while it holds
-- another, as others take them in different orders, see app.detach_field.
CREATE FUNCTION app.hold_field(f uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  field_key CONSTANT text := 'customFields.' || f;
  ws        CONSTANT uuid := (SELECT d.workspace_id FROM app.field_definition d WHERE d.id = f);
  places    uuid[];
  -- Tasks, projects and pages.
  held      uuid[];
BEGIN
  IF NOT app.can_convert_field(f) OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to delete or restore the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    -- Leaving the block with an error gives back the locks taken in it.
    BEGIN
      -- Pages are changed under the lock of their tree, which comes before that of any page.
      IF EXISTS (SELECT 1 FROM app.field_value v WHERE v.definition_id = f AND v.page_id IS NOT NULL)
         AND NOT pg_try_advisory_xact_lock(hashtextextended('page_tree:' || ws, 0)) THEN
        RAISE lock_not_available;
      END IF;
      places := ARRAY(
        SELECT b.project_id FROM app.project_field b WHERE b.definition_id = f
        UNION SELECT v.project_id FROM app.field_value v WHERE v.definition_id = f AND v.project_id IS NOT NULL
        UNION SELECT g.place_id FROM app.field_value v JOIN app.page g ON g.id = v.page_id WHERE v.definition_id = f
        ORDER BY 1);
      PERFORM 1 FROM app.automation r
        WHERE r.place_id = ANY (places) AND (r.trigger_field = field_key OR r.action ->> 'field' = field_key)
          FOR NO KEY UPDATE NOWAIT;
      PERFORM 1 FROM app.saved_view s
        WHERE s.project_id = ANY (places) AND strpos(s.options::text, f::text) > 0 FOR NO KEY UPDATE NOWAIT;
      held := ARRAY(
        SELECT t.id FROM app.task t
         WHERE t.id IN (SELECT v.task_id FROM app.field_value v WHERE v.definition_id = f)
           FOR NO KEY UPDATE OF t NOWAIT);
      held := held || ARRAY(
        SELECT j.id FROM app.project j
         WHERE j.id IN (SELECT v.project_id FROM app.field_value v WHERE v.definition_id = f)
           FOR NO KEY UPDATE OF j NOWAIT);
      held := held || ARRAY(
        SELECT g.id FROM app.page g
         WHERE g.id IN (SELECT v.page_id FROM app.field_value v WHERE v.definition_id = f)
           FOR UPDATE OF g NOWAIT);
      PERFORM 1 FROM app.field_definition d WHERE d.id = f FOR UPDATE NOWAIT;
      PERFORM 1 FROM app.project_field b WHERE b.definition_id = f FOR UPDATE NOWAIT;
      -- The locks of the lists of bindings, as in src/lib/fields. And nothing may have got a value or a binding before
      -- the definition was locked.
      IF EXISTS (SELECT 1 FROM unnest(places) x (id)
                  WHERE NOT pg_try_advisory_xact_lock(hashtextextended('project_field:' || x.id, 0)))
         OR EXISTS (SELECT b.project_id FROM app.project_field b WHERE b.definition_id = f EXCEPT SELECT unnest(places))
         OR EXISTS (SELECT COALESCE(v.task_id, v.project_id, v.page_id) FROM app.field_value v WHERE v.definition_id = f
                    EXCEPT SELECT unnest(held)) THEN
        RAISE lock_not_available;
      END IF;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END;
$$;

-- Counts the versions of what has one of these values, after they have come or gone. Returns what the sequence of changes
-- has to tell.
CREATE FUNCTION app.count_field_owners(tasks uuid[], projects uuid[], pages uuid[]) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  changed_projects jsonb;
  changed_pages    jsonb;
BEGIN
  -- Values are part of the object: the new time makes the trigger count the version of the task.
  UPDATE app.task t SET updated_at = clock_timestamp() WHERE t.id = ANY (tasks);
  WITH counted AS (
    UPDATE app.project j SET version = j.version + 1 WHERE j.id = ANY (projects) RETURNING j.id, j.version
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'version', c.version) ORDER BY c.id), '[]')
    INTO changed_projects FROM counted c;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e.id, 'placeId', e.place_id, 'version', e.version) ORDER BY e.id), '[]')
    INTO changed_pages
    FROM app.add_page_entries(pages, app.acting_account(), app.acting_token()) e WHERE NOT e.deleted;
  RETURN jsonb_build_object('tasks', to_jsonb(tasks), 'projects', changed_projects, 'pages', changed_pages);
END;
$$;

-- Puts the field into the trash with its values. Every project that uses a field of the workspace, by a binding or by the
-- value of a page in it, gets a field of its own instead, with all of its values there, also where the acting account does
-- not see them. A value that has gone to such a field is not kept twice, so it does not come back with this one.
--
-- As in app.detach_field the history of the tasks stays silent, and the result is only for the sequence of changes. The
-- rules of these projects go on as they did, so a token needs no right to change them: to refuse it would tell of them.
CREATE FUNCTION app.trash_field(f uuid, expected_version integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  silent   CONSTANT text := COALESCE(current_setting('app.is_consequence', true), '');
  its      app.field_definition;
  p        uuid;
  own      record;
  -- The values that go to the field of one project, and to those of all.
  taken    uuid[];
  settled  uuid[] := '{}';
  tasks    uuid[];
  projects uuid[];
  pages    uuid[];
  moved    jsonb;
  bindings jsonb := '[]';
  copies   jsonb := '[]';
BEGIN
  PERFORM app.hold_field(f);
  SELECT d.* INTO its FROM app.field_definition d WHERE d.id = f;
  IF its.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  IF its.version <> expected_version THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', its.version);
  END IF;

  BEGIN
    SELECT COALESCE(array_agg(v.task_id) FILTER (WHERE v.task_id IS NOT NULL AND NOT app.is_hidden_value(v)), '{}'),
           COALESCE(array_agg(v.project_id) FILTER (WHERE v.project_id IS NOT NULL), '{}'),
           COALESCE(array_agg(v.page_id) FILTER (WHERE v.page_id IS NOT NULL), '{}')
      INTO tasks, projects, pages
      FROM app.field_value v WHERE v.definition_id = f;

    IF its.project_id IS NULL THEN
      PERFORM set_config('app.is_consequence', 'on', true);
      FOREACH p IN ARRAY ARRAY(
        SELECT b.project_id FROM app.project_field b WHERE b.definition_id = f
        UNION SELECT v.project_id FROM app.field_value v WHERE v.definition_id = f AND v.project_id IS NOT NULL
        UNION SELECT j.id FROM app.field_value v JOIN app.page g ON g.id = v.page_id JOIN app.project j ON j.id = g.place_id
               WHERE v.definition_id = f)
      LOOP
        SELECT c.* INTO own FROM app.copy_field(f, p) c;
        WITH turned AS (
          UPDATE app.project_field b
             SET definition_id = own.made, default_value = app.swap_ids(b.default_value::text, own.option_ids)::jsonb
           WHERE b.project_id = p AND b.definition_id = f
          RETURNING b.id, b.version
        )
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'projectId', p, 'version', c.version)), '[]')
          INTO moved FROM turned c;
        bindings := bindings || moved;
        -- A value that only other projects in personal areas know is none of this project, see app.field_value.private_in.
        taken := ARRAY(
          SELECT v.id FROM app.task_project tp JOIN app.field_value v ON v.task_id = tp.task_id AND v.definition_id = f
           WHERE tp.project_id = p AND (v.private_in IS NULL OR p = ANY (v.private_in))
             AND EXISTS (SELECT 1 FROM app.project_field b
                          WHERE b.project_id = p AND b.definition_id = own.made AND b.target = 'task')
          UNION ALL
          SELECT v.id FROM app.page g JOIN app.field_value v ON v.page_id = g.id AND v.definition_id = f
           WHERE g.place_id = p
          UNION ALL
          SELECT v.id FROM app.field_value v WHERE v.project_id = p AND v.definition_id = f);
        PERFORM app.copy_field_values(taken, own.made, own.option_ids);
        settled := settled || taken;
        copies := copies || jsonb_build_object('projectId', p, 'id', own.made, 'options', own.options,
          'version', (SELECT d.version FROM app.field_definition d WHERE d.id = own.made),
          'views', app.follow_copied_field(p, f, own.ids));
      END LOOP;
      DELETE FROM app.field_value v WHERE v.definition_id = f AND v.id = ANY (settled);
      PERFORM set_config('app.is_consequence', silent, true);
    END IF;

    UPDATE app.field_value v SET trashed = true WHERE v.definition_id = f;
    WITH gone AS (
      UPDATE app.project_field b SET trashed = true WHERE b.definition_id = f RETURNING b.id, b.project_id, b.version
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'projectId', c.project_id, 'version', c.version)), '[]')
      INTO moved FROM gone c;
    UPDATE app.field_definition d SET deleted_at = clock_timestamp() WHERE d.id = f;
    RETURN app.count_field_owners(tasks, projects, pages) || jsonb_build_object(
      'status', 'deleted', 'version', (SELECT d.version FROM app.field_definition d WHERE d.id = f),
      'bindings', bindings, 'goneBindings', moved, 'copies', copies);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'the field could not be deleted' USING ERRCODE = SQLSTATE;
  END;
END;
$$;

-- Tells the sequence of changes of the views that app.trash_field has turned, also in projects that the acting account does
-- not see, which app.record_view_change refuses. Call it last, as that.
CREATE FUNCTION app.record_turned_views(f uuid, views uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.can_convert_field(f) OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to delete the field' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.append_change(s.workspace_id, s.project_id, 'saved_view', s.id, 'upsert', s.version,
                            CASE WHEN NOT s.shared THEN s.created_by END)
     FROM app.field_definition d JOIN app.saved_view s ON s.workspace_id = d.workspace_id
    WHERE d.id = f AND d.deleted_at IS NOT NULL AND s.project_id IS NOT NULL AND s.id = ANY (views);
END;
$$;

-- Takes the field out of the trash with the values and bindings that it has there. Projects that have got a field of their
-- own in its place keep that one. Returns what changed, as app.trash_field does.
CREATE FUNCTION app.restore_field(f uuid, expected_version integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its      app.field_definition;
  tasks    uuid[];
  projects uuid[];
  pages    uuid[];
  back     jsonb;
BEGIN
  PERFORM app.hold_field(f);
  SELECT d.* INTO its FROM app.field_definition d
   WHERE d.id = f AND d.deleted_at IS NOT NULL AND d.purge_started_at IS NULL
     AND app.trash_until(d.workspace_id, d.deleted_at) > now();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  IF its.version <> expected_version THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', its.version);
  END IF;
  UPDATE app.field_definition d SET deleted_at = NULL WHERE d.id = f;
  UPDATE app.field_value v SET trashed = false WHERE v.definition_id = f;
  WITH shown AS (
    UPDATE app.project_field b SET trashed = false WHERE b.definition_id = f RETURNING b.id, b.project_id, b.version
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'projectId', c.project_id, 'version', c.version)), '[]')
    INTO back FROM shown c;
  SELECT COALESCE(array_agg(v.task_id) FILTER (WHERE v.task_id IS NOT NULL AND NOT app.is_hidden_value(v)), '{}'),
         COALESCE(array_agg(v.project_id) FILTER (WHERE v.project_id IS NOT NULL), '{}'),
         COALESCE(array_agg(v.page_id) FILTER (WHERE v.page_id IS NOT NULL), '{}')
    INTO tasks, projects, pages
    FROM app.field_value v WHERE v.definition_id = f;
  RETURN app.count_field_owners(tasks, projects, pages) || jsonb_build_object('status', 'restored', 'bindings', back);
END;
$$;

-- Deletes for good at most so many values of a field whose time in the trash is over, and in the end the rest of it but
-- its name. Whether there may be more. For the worker.
CREATE FUNCTION app.purge_trashed_fields(most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f uuid;
BEGIN
  PERFORM app.only_for_worker();
  SELECT d.id INTO f FROM app.field_definition d
   WHERE d.deleted_at IS NOT NULL
     AND CASE WHEN d.purge_started_at IS NULL THEN app.trash_until(d.workspace_id, d.deleted_at) <= now()
              ELSE EXISTS (SELECT 1 FROM app.field_value v WHERE v.definition_id = d.id) END
   ORDER BY d.deleted_at, d.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Nothing brings it back from here on.
  UPDATE app.field_definition d SET purge_started_at = now(), description = ''
   WHERE d.id = f AND d.purge_started_at IS NULL;
  DELETE FROM app.project_field b WHERE b.definition_id = f;
  DELETE FROM app.field_value v
   WHERE v.id IN (SELECT x.id FROM app.field_value x WHERE x.definition_id = f LIMIT most);
  RETURN true;
END;
$$;

-- ---------------------------------------------------------------------------------------------- deleting an option

-- How many tasks, projects and pages have a value of the field, with of_option only one that has this option, and how many
-- bindings have the option as their default. projects_using: those that would get a field of their own. What is concealed
-- in personal areas is not even counted.
CREATE FUNCTION app.field_usage(f uuid, of_option uuid,
    OUT tasks integer, OUT projects integer, OUT pages integer, OUT defaults integer, OUT projects_using integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM app.demand_field_conversion(f);
  SELECT count(v.task_id), count(v.project_id), count(v.page_id) INTO tasks, projects, pages
    FROM app.field_value v
   WHERE v.definition_id = f AND NOT v.trashed
     AND (field_usage.of_option IS NULL OR v.option_id = field_usage.of_option OR field_usage.of_option = ANY (v.option_ids))
     AND NOT app.is_concealed_value(v);
  SELECT count(*) INTO defaults FROM app.project_field b
   WHERE b.definition_id = f AND NOT b.trashed AND b.default_value @> to_jsonb(field_usage.of_option)
     AND NOT app.is_concealed(b.project_id);
  SELECT count(*) INTO projects_using
    FROM (SELECT b.project_id AS id FROM app.project_field b WHERE b.definition_id = f AND NOT b.trashed
          UNION
          SELECT j.id FROM app.field_value v JOIN app.page g ON g.id = v.page_id JOIN app.project j ON j.id = g.place_id
           WHERE v.definition_id = f AND NOT v.trashed) x
   WHERE NOT app.is_concealed(x.id);
END;
$$;

-- Deletes an option, after every value and default that has it got the replacement, if there is one. Without it, one that
-- is still in use is no longer active instead and stays where it is. Where only personal areas that the acting account
-- does not see use it, it is deleted and stays readable there, so that the answer does not tell of them.
--
-- Call it before any other lock, and not in a transaction with other operations. Returns what changed, also hidden from the
-- acting account: the result is only for the sequence of changes.
CREATE FUNCTION app.delete_field_option(f uuid, gone uuid, expected_version integer, replacement uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  silent   CONSTANT text := COALESCE(current_setting('app.is_consequence', true), '');
  its      app.field_option;
  previous app.field_value[];
  changed  jsonb := '{}';
  turned   jsonb := '[]';
  places   uuid[];
  is_used  boolean;
  latest   integer;
BEGIN
  IF NOT app.can_convert_field(f) OR app.acting_token_is_read_only() THEN
    RAISE EXCEPTION 'no permission to delete the option' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Also where the option stays in the end, which the trigger on it does not notice.
  IF app.acting_token() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.api_token t WHERE t.id = app.acting_token() AND t.can_delete) THEN
    RAISE EXCEPTION 'the token may not delete' USING ERRCODE = 'BZ003';
  END IF;
  IF replacement IS NOT NULL THEN
    PERFORM app.lock_field_conversion(f);
  ELSE
    -- Whoever writes a value holds the definition since before looking at the options.
    PERFORM 1 FROM app.field_definition d WHERE d.id = f FOR UPDATE;
  END IF;
  SELECT x.* INTO its FROM app.field_option x JOIN app.field_definition d ON d.id = x.definition_id
   WHERE x.id = gone AND x.definition_id = f AND x.deleted_at IS NULL AND d.deleted_at IS NULL
     FOR UPDATE OF x;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  IF its.version <> expected_version THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', its.version);
  END IF;
  -- Those of a former type only keep the history readable.
  IF NOT EXISTS (SELECT 1 FROM app.field_definition d WHERE d.id = f AND d.type IN ('single_select', 'multi_select')) THEN
    RETURN jsonb_build_object('status', 'no_options');
  END IF;
  IF replacement IS NOT NULL AND (replacement = gone OR NOT EXISTS (
    SELECT 1 FROM app.field_option x WHERE x.id = replacement AND x.definition_id = f AND x.active)) THEN
    RETURN jsonb_build_object('status', 'invalid_replacement');
  END IF;

  BEGIN
    IF replacement IS NOT NULL THEN
      previous := ARRAY(
        SELECT v FROM app.field_value v WHERE v.definition_id = f AND (v.option_id = gone OR gone = ANY (v.option_ids)));
      UPDATE app.field_value v
         SET option_id = CASE WHEN v.option_id IS NOT NULL THEN replacement END,
             option_ids = CASE WHEN replacement = ANY (v.option_ids) THEN array_remove(v.option_ids, gone)
                               ELSE array_replace(v.option_ids, gone, replacement) END
       WHERE v.definition_id = f AND (v.option_id = gone OR gone = ANY (v.option_ids));
      INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value)
      SELECT v.task_id, v.workspace_id, 'customFields.' || f, app.field_value_json(v), app.field_value_json(n)
        FROM unnest(previous) v JOIN app.field_value n ON n.id = v.id
       WHERE v.task_id IS NOT NULL AND NOT app.is_hidden_value(v)
       ORDER BY v.task_id;
      changed := app.count_field_owners(
        ARRAY(SELECT v.task_id FROM unnest(previous) v WHERE v.task_id IS NOT NULL AND NOT app.is_hidden_value(v)),
        ARRAY(SELECT v.project_id FROM unnest(previous) v WHERE v.project_id IS NOT NULL),
        ARRAY(SELECT v.page_id FROM unnest(previous) v WHERE v.page_id IS NOT NULL));
      PERFORM set_config('app.is_consequence', 'on', true);
      WITH bound AS (
        UPDATE app.project_field b
           SET default_value = CASE WHEN jsonb_typeof(b.default_value) = 'array'
                 THEN (b.default_value - gone::text)
                      || CASE WHEN b.default_value @> to_jsonb(replacement) THEN '[]' ELSE jsonb_build_array(replacement) END
                 ELSE to_jsonb(replacement) END
         WHERE b.definition_id = f AND b.default_value @> to_jsonb(gone)
        RETURNING b.id, b.project_id, b.version
      )
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'projectId', c.project_id, 'version', c.version)), '[]')
        INTO turned FROM bound c;
      PERFORM set_config('app.is_consequence', silent, true);
    END IF;

    is_used := EXISTS (
        SELECT 1 FROM app.field_value v
         WHERE v.definition_id = f AND (v.option_id = gone OR gone = ANY (v.option_ids)) AND NOT app.is_concealed_value(v))
      OR EXISTS (
        SELECT 1 FROM app.project_field b
         WHERE b.definition_id = f AND b.default_value @> to_jsonb(gone) AND NOT app.is_concealed(b.project_id));
    IF is_used THEN
      UPDATE app.field_option x SET active = false WHERE x.id = gone;
    ELSE
      places := ARRAY(
        SELECT b.project_id FROM app.project_field b WHERE b.definition_id = f AND b.default_value @> to_jsonb(gone)
        UNION
        SELECT COALESCE(v.project_id, (SELECT g.place_id FROM app.page g WHERE g.id = v.page_id), t.id)
          FROM app.field_value v
          LEFT JOIN LATERAL (
            SELECT tp.project_id AS id FROM app.task_project tp
             WHERE tp.task_id = v.task_id AND (v.private_in IS NULL OR tp.project_id = ANY (v.private_in))) t ON true
         WHERE v.definition_id = f AND (v.option_id = gone OR gone = ANY (v.option_ids)));
      places := ARRAY(
        SELECT x.id FROM unnest(places) x (id) WHERE x.id IS NOT NULL
        UNION SELECT pl.area_id FROM app.place pl WHERE pl.id = ANY (places) AND pl.area_id IS NOT NULL);
      UPDATE app.field_option x
         SET active = false, deleted_at = clock_timestamp(), kept_in = NULLIF(places, '{}') WHERE x.id = gone;
    END IF;
    SELECT x.version INTO latest FROM app.field_option x WHERE x.id = gone;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'the option could not be deleted' USING ERRCODE = SQLSTATE;
  END;
  RETURN changed || jsonb_build_object(
    'status', CASE WHEN is_used THEN 'deactivated' ELSE 'deleted' END, 'version', latest, 'bindings', turned);
END;
$$;

REVOKE EXECUTE ON FUNCTION app.copy_field(uuid, uuid), app.copy_field_values(uuid[], uuid, jsonb),
  app.follow_copied_field(uuid, uuid, jsonb), app.count_field_owners(uuid[], uuid[], uuid[]) FROM PUBLIC;

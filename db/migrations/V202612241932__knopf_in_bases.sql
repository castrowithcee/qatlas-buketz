-- Fields of type button: no value, a label and at most one rule, which a press sets off for one entry. A
-- press leaves a row in app.automation_run that the worker carries out like any other.

ALTER TABLE app.base_field_with_trash
  DROP CONSTRAINT base_field_type_check,
  ADD CONSTRAINT base_field_type_check CHECK (type IN (
    'text', 'number', 'date', 'checkbox', 'single_select', 'multi_select', 'person',
    'long_text', 'url', 'email', 'created_at', 'updated_at', 'created_by', 'updated_by', 'link', 'lookup',
    'formula', 'file', 'button')),
  ADD CHECK (type <> 'button' OR (NOT required AND default_value IS NULL));

-- Apart from app.base_field, so that the views of the trash stay as they are.
CREATE TABLE app.base_button (
  field_id     uuid NOT NULL PRIMARY KEY,
  workspace_id uuid NOT NULL,
  base_id      uuid NOT NULL,
  table_id     uuid NOT NULL,
  label        text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 50),
  FOREIGN KEY (field_id, table_id, base_id, workspace_id)
    REFERENCES app.base_field_with_trash (id, table_id, base_id, workspace_id) ON DELETE CASCADE
);

REVOKE UPDATE, DELETE ON app.base_button FROM buketz_app;
GRANT UPDATE (label) ON app.base_button TO buketz_app;
ALTER TABLE app.base_button ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_button_select ON app.base_button FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.base_field f WHERE f.id = field_id));
CREATE POLICY base_button_insert ON app.base_button FOR INSERT
  WITH CHECK (app.has_place_permission(base_id, 'project.manage'));
CREATE POLICY base_button_update ON app.base_button FOR UPDATE
  USING (app.has_place_permission(base_id, 'project.manage'))
  WITH CHECK (app.has_place_permission(base_id, 'project.manage'));

-- Another label is another field: the version and the sync of the field follow.
CREATE FUNCTION app.count_base_button_label() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.base_field_with_trash SET version = version + 1 WHERE id = NEW.field_id;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.count_base_button_label() FROM PUBLIC;
CREATE TRIGGER base_button_label AFTER UPDATE OF label ON app.base_button
  FOR EACH ROW WHEN (OLD.label IS DISTINCT FROM NEW.label)
  EXECUTE FUNCTION app.count_base_button_label();

CREATE UNIQUE INDEX automation_button_idx ON app.automation (trigger_field)
  WHERE trigger_type = 'entry.button_pressed';

ALTER TABLE app.automation_run
  -- Who pressed, for the log of the managers.
  ADD COLUMN pressed_by         uuid REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN pressed_token_id   uuid REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN pressed_token_name text,
  -- Every account that a press was answered with this run, each may ask what became of it.
  ADD COLUMN pressers           uuid[];
CREATE INDEX automation_run_pressed_by_idx ON app.automation_run (pressed_by) WHERE pressed_by IS NOT NULL;
CREATE INDEX automation_run_pressed_token_idx ON app.automation_run (pressed_token_id)
  WHERE pressed_token_id IS NOT NULL;

-- --------------------------------------------------------------------------- the values and the rules

-- As before (V202612241442), a button has no value either.
CREATE OR REPLACE FUNCTION app.check_base_values(t uuid, entries jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  id_form CONSTANT text := '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  accounts uuid[];
BEGIN
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      LEFT JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field
     WHERE NOT CASE
       WHEN f.id IS NULL OR f.type IN ('created_at', 'updated_at', 'created_by', 'updated_by', 'link', 'lookup', 'formula',
                                        'file', 'button')
         THEN false
       WHEN v.value = 'null'::jsonb THEN true
       WHEN f.type = 'number' THEN jsonb_typeof(v.value) = 'number'
       WHEN f.type = 'checkbox' THEN jsonb_typeof(v.value) = 'boolean'
       WHEN f.type = 'multi_select' THEN
         CASE WHEN jsonb_typeof(v.value) = 'array' THEN
           jsonb_array_length(v.value) > 0
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v.value) o(id)
                            WHERE jsonb_typeof(o.id) <> 'string' OR (o.id #>> '{}') !~ id_form)
         ELSE false END
       WHEN jsonb_typeof(v.value) <> 'string' THEN false
       WHEN f.type IN ('single_select', 'person') THEN (v.value #>> '{}') ~ id_form
       WHEN f.type = 'date' THEN (v.value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       ELSE (v.value #>> '{}') ~ '\S'
     END) THEN
    RAISE EXCEPTION 'a value does not fit the fields of the table' USING ERRCODE = 'check_violation';
  END IF;
  accounts := ARRAY(
    SELECT DISTINCT (v.value #>> '{}')::uuid
      FROM jsonb_array_elements(entries) e(entry)
     CROSS JOIN LATERAL jsonb_each(e.entry -> 'values') v(field, value)
      JOIN app.base_field f ON f.table_id = t AND f.id::text = v.field AND f.type = 'person'
     WHERE v.value <> 'null'::jsonb);
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (accounts) ORDER BY u.id FOR SHARE;
  IF EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = ANY (accounts) AND u.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the account is locked or deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_open';
  END IF;
END;
$$;

-- As before (V202612241930), the field of a button rule has to be a button.
CREATE OR REPLACE FUNCTION app.automation_fault(rule app.automation) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  fault text;
BEGIN
  IF rule.table_id IS NULL THEN
    RETURN app.automation_fault(rule.account_id, rule.place_id, rule.trigger_field, rule.action);
  END IF;
  -- The account and what the action leads to.
  fault := app.automation_fault(rule.account_id, rule.place_id, NULL, rule.action);
  IF fault IS NOT NULL THEN
    RETURN fault;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        (rule.trigger_field, CASE
           WHEN rule.trigger_type = 'entry.button_pressed' THEN ARRAY['button']
           WHEN rule.trigger_type = 'entry.choice_changed' THEN ARRAY['single_select', 'multi_select']
           WHEN rule.trigger_type = 'entry.date_reached' THEN ARRAY['date', 'formula date']
           WHEN rule.trigger_comparison <> 'eq' THEN ARRAY['number', 'date', 'formula number', 'formula date'] END),
        (CASE rule.action ->> 'type' WHEN 'set_field' THEN rule.action ->> 'fieldId' END,
           ARRAY['text', 'long_text', 'url', 'email', 'number', 'date', 'checkbox', 'single_select', 'multi_select',
                 'person']),
        (CASE rule.action ->> 'type' WHEN 'notify' THEN rule.action ->> 'fieldId' END, ARRAY['person'])) n (id, types)
     CROSS JOIN LATERAL (SELECT app.automation_field_type(rule.table_id, n.id::uuid) AS type) f
     WHERE n.id IS NOT NULL AND (f.type IS NULL OR f.type <> ALL (n.types))) THEN
    RETURN 'field_unavailable';
  END IF;
  RETURN NULL;
END;
$$;

-- --------------------------------------------------------------------------- pressing

-- Whether pressing the button does something now. Tells nothing else of the rule, to whoever sees the base.
CREATE FUNCTION app.is_base_button_usable(field uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.base_field f
      JOIN app.automation r ON r.table_id = f.table_id AND r.trigger_type = 'entry.button_pressed'
                           AND r.trigger_field = f.id::text
     WHERE f.id = field AND app.has_place_permission(f.base_id, 'project.view') AND r.paused_at IS NULL
       AND NOT app.is_automation_at_rest(r) AND app.automation_fault(r) IS NULL)
$$;

-- Sets off the rule of the button for the entry, or answers with the run that stands for this press already:
-- one that still waits, or one of the last five seconds. outcome: pressed, not_found, forbidden or unavailable,
-- the last without a difference between no rule, one that is off or rests and one that cannot act.
CREATE FUNCTION app.press_base_button(base uuid, t uuid, entry uuid, field uuid)
  RETURNS TABLE (outcome text, run uuid, status text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor CONSTANT uuid := app.acting_account();
  rule  app.automation;
  found_run uuid;
  found_status text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.base_entry e WHERE e.id = entry AND e.table_id = t AND e.base_id = base)
     OR NOT app.sees_base_entry(entry)
     OR NOT EXISTS (SELECT 1 FROM app.base_field f WHERE f.id = field AND f.table_id = t AND f.type = 'button') THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  IF app.has_place_permission(base, 'project.edit') IS NOT TRUE THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  SELECT r.* INTO rule FROM app.automation r
   WHERE r.table_id = t AND r.trigger_type = 'entry.button_pressed' AND r.trigger_field = field::text;
  IF rule.id IS NOT NULL AND rule.paused_at IS NULL AND NOT app.is_automation_at_rest(rule)
     AND app.automation_fault(rule) IS NOT NULL THEN
    -- Halts it now instead of with the next hour, before this transaction holds the rule.
    PERFORM app.check_automation(rule.id);
  END IF;
  -- Waits for a change of the rule, which drops what waits.
  SELECT r.* INTO rule FROM app.automation r WHERE r.id = rule.id FOR SHARE;
  IF rule.id IS NULL OR rule.paused_at IS NOT NULL OR rule.trigger_type <> 'entry.button_pressed'
     OR rule.trigger_field <> field::text OR app.is_automation_at_rest(rule)
     OR app.automation_fault(rule) IS NOT NULL THEN
    RETURN QUERY SELECT 'unavailable', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  -- One after the other for this rule and entry, also when pressed at the same time.
  PERFORM pg_advisory_xact_lock(hashtextextended('button:' || rule.id || ':' || entry, 0));
  SELECT w.id, w.status INTO found_run, found_status FROM app.automation_run w
   WHERE w.automation_id = rule.id AND w.object_id = entry AND w.pressers IS NOT NULL
     AND (w.status = 'waiting'
          OR w.status <> 'canceled' AND w.created_at > clock_timestamp() - interval '5 seconds')
   ORDER BY w.seq DESC LIMIT 1;
  IF found_run IS NOT NULL THEN
    UPDATE app.automation_run w SET pressers = w.pressers || actor
     WHERE w.id = found_run AND actor <> ALL (w.pressers);
  ELSE
    INSERT INTO app.automation_run AS w (automation_id, workspace_id, object_type, object_id, occasion,
      happened_at, created_at, pressed_by, pressed_token_id, pressed_token_name, pressers)
    VALUES (rule.id, rule.workspace_id, 'base_entry', entry, 'event:' || gen_random_uuid(), clock_timestamp(),
      clock_timestamp(), actor, app.acting_token(),
      (SELECT a.name FROM app.api_token a WHERE a.id = app.acting_token()), ARRAY[actor])
    RETURNING w.id, w.status INTO found_run, found_status;
  END IF;
  RETURN QUERY SELECT 'pressed', found_run, found_status;
END;
$$;

-- What became of a press of the acting account, without anything of what the rule does. No row for any
-- other run, or without the right to edit.
CREATE FUNCTION app.base_button_run(base uuid, t uuid, entry uuid, field uuid, run uuid)
  RETURNS TABLE (status text, reason text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.status,
         CASE WHEN w.status = 'waiting' THEN NULL
              WHEN w.reason = 'entry_unavailable' THEN w.reason
              WHEN w.status = 'done' THEN CASE WHEN w.reason IS NOT NULL THEN 'nothing_to_do' END
              ELSE 'not_possible' END
    FROM app.automation_run w
    JOIN app.automation r ON r.id = w.automation_id
   WHERE w.id = run AND w.object_id = entry AND r.place_id = base AND r.table_id = t
     AND r.trigger_field = field::text AND app.acting_account() = ANY (w.pressers)
     AND app.has_place_permission(base, 'project.edit') AND app.sees_base_entry(entry)
$$;

-- What the audit log hears of the settings of a workspace and its places, of webhooks and of rules, see app.write_audit.
--
-- before and after hold only what changed, all of it when something is created or deleted, and null on the side where
-- there is nothing. What must not be told, or says nothing by itself, is only 'set', 'changed' or 'removed' in after:
-- keys, secrets, the address of a webhook but its host, and what exactly a rule is about, which can name what the reader
-- does not see. Without an acting account nothing counts, but that Buketz halts a webhook or a rule. What a trigger or a
-- foreign key takes along is left out.

-- ------------------------------------------------------------------------------------- helpers

-- The columns as the log names them: trash_days is trashDays. Of a time only whether there is one: archived_at is archived.
CREATE FUNCTION app.audit_values(its jsonb, columns text[]) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT jsonb_object_agg(lower(left(n.name, 1)) || substr(replace(initcap(n.name), '_', ''), 2),
                          CASE WHEN n.name = c.name THEN its -> c.name ELSE to_jsonb(its ->> c.name IS NOT NULL) END)
    FROM unnest(columns) c (name) CROSS JOIN LATERAL (SELECT regexp_replace(c.name, '_at$', '') AS name) n
$$;

-- What of the state is not the same in the other one.
CREATE FUNCTION app.audit_part(state jsonb, other jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT COALESCE(jsonb_object_agg(s.key, s.value), '{}') FROM jsonb_each(state) s
   WHERE s.value IS DISTINCT FROM other -> s.key
$$;

-- Of something whose value is not told. Null while it stays.
CREATE FUNCTION app.audit_word(before text, after text) RETURNS text
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN before IS NOT DISTINCT FROM after THEN NULL
              WHEN before IS NULL THEN 'set' WHEN after IS NULL THEN 'removed' ELSE 'changed' END
$$;

CREATE FUNCTION app.audit_workspace(ws uuid) RETURNS app.audit_object[]
  LANGUAGE sql STABLE
AS $$
  SELECT ARRAY(SELECT ROW(w.id, NULL, w.id, NULL, w.name, NULL, NULL)::app.audit_object FROM app.workspace w WHERE w.id = ws)
$$;

-- ------------------------------------------------------------------------------------- workspace and places

-- Tells of the columns that the trigger names in UPDATE OF. That is how a new setting gets its source.
CREATE FUNCTION app.audit_setting() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_place CONSTANT boolean := TG_TABLE_NAME IN ('project', 'teamspace', 'base');
  its      CONSTANT jsonb := to_jsonb(NEW);
  columns  CONSTANT text[] := ARRAY(
    SELECT a.attname::text FROM pg_trigger t JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr)
     WHERE t.tgrelid = TG_RELID AND t.tgname = TG_NAME);
  old_state CONSTANT jsonb := app.audit_values(to_jsonb(OLD), columns);
  new_state CONSTANT jsonb := app.audit_values(its, columns);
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
CREATE TRIGGER workspace_audit_setting AFTER UPDATE OF name ON app.workspace
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();
-- audit_months has a source of its own, see app.audit_retention.
CREATE TRIGGER workspace_setting_audit_setting
  AFTER UPDATE OF trash_days, history_days, public_shares, public_apps, board_guests ON app.workspace_setting
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();
CREATE TRIGGER project_audit_setting AFTER UPDATE OF name, archived_at, history_access ON app.project
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();
CREATE TRIGGER teamspace_audit_setting AFTER UPDATE OF name, archived_at ON app.teamspace
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();
CREATE TRIGGER base_audit_setting AFTER UPDATE OF name, archived_at ON app.base
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();

-- The public key of Turnstile is as silent as the secret one.
CREATE FUNCTION app.audit_bot_protection() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  before CONSTANT jsonb := jsonb_build_object('botProtection', OLD.protection);
  after  CONSTANT jsonb := jsonb_strip_nulls(jsonb_build_object('botProtection', NEW.protection, 'turnstileKeys',
    app.audit_word(OLD.site_key || ' ' || OLD.secret, NEW.site_key || ' ' || NEW.secret)));
BEGIN
  IF app.acting_account() IS NOT NULL AND before <> after THEN
    PERFORM app.write_audit('settings', 'workspace', false, NULL, app.audit_workspace(NEW.workspace_id),
      app.audit_part(before, after), app.audit_part(after, before));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_bot_protection_audit AFTER UPDATE ON app.workspace_bot_protection
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_bot_protection();

-- Only of the workspace itself, and only what is shown beside its name. An image that waits for the virus scan changes
-- nothing until the worker releases it: then it is told as done by whoever sent it.
CREATE FUNCTION app.audit_symbol() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_released CONSTANT boolean := app.acting_account() IS NULL AND NEW.image_id IS DISTINCT FROM OLD.image_id;
  before CONSTANT jsonb := jsonb_build_object('symbolIcon', OLD.icon, 'symbolColor', OLD.color);
  after  CONSTANT jsonb := jsonb_build_object('symbolIcon', NEW.icon, 'symbolColor', NEW.color)
    || jsonb_strip_nulls(jsonb_build_object('symbolImage', app.audit_word(
         CASE WHEN OLD.shows_image THEN OLD.image_id END::text, CASE WHEN NEW.shows_image THEN NEW.image_id END::text)));
BEGIN
  IF before = after OR app.acting_account() IS NULL AND NOT is_released THEN
    RETURN NULL;
  END IF;
  IF is_released THEN
    PERFORM set_config('buketz.acting_account',
      COALESCE((SELECT i.created_by::text FROM app.symbol_image i WHERE i.id = NEW.image_id), ''), true);
  END IF;
  PERFORM app.write_audit('settings', 'workspace', false, NULL, app.audit_workspace(NEW.workspace_id),
    app.audit_part(before, after), app.audit_part(after, before));
  IF is_released THEN
    PERFORM set_config('buketz.acting_account', '', true);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER symbol_audit AFTER UPDATE OF icon, color, shows_image, image_id ON app.symbol
  FOR EACH ROW WHEN (NEW.id = NEW.workspace_id AND pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_symbol();

-- Its row is there from the deletion until it is taken back. It also goes with the workspace, which no log outlives.
CREATE FUNCTION app.audit_deleted_workspace() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its CONSTANT app.deleted_workspace := COALESCE(NEW, OLD);
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    PERFORM app.write_audit(CASE TG_OP WHEN 'INSERT' THEN 'deleted' ELSE 'restored' END, 'workspace', false, NULL,
      app.audit_workspace(its.workspace_id));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER deleted_workspace_audit AFTER INSERT OR DELETE ON app.deleted_workspace
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_deleted_workspace();

-- ------------------------------------------------------------------------------------- webhooks and rules

-- Without credentials and port. Null when the address is none.
CREATE FUNCTION app.audit_host(url text) RETURNS text
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT lower(regexp_replace(regexp_replace(substring(url FROM '^[A-Za-z][A-Za-z0-9+.-]*://([^/?#\\]*)'), '^.*@', ''),
                              ':[0-9]*$', ''))
$$;

CREATE FUNCTION app.audit_unattended_state(its jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT jsonb_build_object('paused', its ->> 'paused_at' IS NOT NULL)
      || CASE WHEN its ? 'url' THEN jsonb_build_object('host', app.audit_host(its ->> 'url'), 'events', its -> 'events')
              ELSE jsonb_build_object('trigger', its -> 'trigger_type', 'action', its #> '{action,type}') END
      || CASE WHEN its ->> 'base_id' IS NOT NULL
              THEN jsonb_build_object('allTables', its ->> 'table_ids' IS NULL) ELSE '{}' END
$$;

-- Of both. Whoever changes one also takes it over: from then on it runs for that account.
CREATE FUNCTION app.audit_unattended() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its     CONSTANT jsonb := to_jsonb(COALESCE(NEW, OLD));
  place   CONSTANT uuid := COALESCE(its ->> 'place_id', its ->> 'project_id', its ->> 'base_id');
  account CONSTANT uuid := app.acting_account();
  token   CONSTANT uuid := app.acting_token();
  halted  boolean := false;
  before  jsonb;
  after   jsonb;
  silent  jsonb := '{}';
BEGIN
  IF TG_OP <> 'INSERT' THEN
    before := app.audit_unattended_state(to_jsonb(OLD));
  END IF;
  IF TG_OP <> 'DELETE' THEN
    after := app.audit_unattended_state(to_jsonb(NEW));
  END IF;
  IF TG_OP = 'UPDATE' THEN
    halted := OLD.paused_at IS NULL AND NEW.pause_reason <> 'manual';
    IF TG_TABLE_NAME = 'webhook' THEN
      silent := jsonb_build_object(
        'address', CASE WHEN before -> 'host' = after -> 'host' THEN app.audit_word(OLD.url, NEW.url) END,
        'secret', app.audit_word(OLD.secret, NEW.secret),
        'tables', CASE WHEN OLD.table_ids IS NOT NULL AND NEW.table_ids IS NOT NULL
                        AND NOT (OLD.table_ids @> NEW.table_ids AND OLD.table_ids <@ NEW.table_ids) THEN 'changed' END);
    ELSE
      silent := jsonb_build_object(
        'triggerDetails', CASE WHEN OLD.trigger_type = NEW.trigger_type THEN app.audit_word(
          jsonb_build_array(OLD.table_id, OLD.trigger_field, OLD.trigger_comparison, OLD.trigger_value)::text,
          jsonb_build_array(NEW.table_id, NEW.trigger_field, NEW.trigger_comparison, NEW.trigger_value)::text) END,
        'actionDetails', CASE WHEN before -> 'action' = after -> 'action'
                              THEN app.audit_word(OLD.action::text, NEW.action::text) END);
    END IF;
    silent := jsonb_strip_nulls(silent || jsonb_build_object(
      'account', app.audit_word(OLD.account_id::text, NEW.account_id::text), 'cause', CASE WHEN halted THEN NEW.pause_reason END));
    SELECT app.audit_part(before, after), app.audit_part(after, before) || silent INTO before, after;
  END IF;

  IF halted OR account IS NOT NULL AND before IS DISTINCT FROM after THEN
    IF halted THEN
      -- Also as a consequence of what somebody does it is Buketz.
      PERFORM set_config('buketz.acting_account', '', true), set_config('buketz.acting_token', '', true);
    END IF;
    PERFORM app.write_audit('settings', TG_TABLE_NAME, false, NULL,
      ARRAY[ROW((its ->> 'workspace_id')::uuid, ARRAY[place], (its ->> 'id')::uuid, NULL, app.audit_host(its ->> 'url'),
                NULL, NULL)::app.audit_object], before, after);
    IF halted THEN
      PERFORM set_config('buketz.acting_account', COALESCE(account::text, ''), true),
              set_config('buketz.acting_token', COALESCE(token::text, ''), true);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

-- Also of one that goes with its place, its table or its account, which nobody is told.
CREATE FUNCTION app.end_audit_unattended() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its CONSTANT jsonb := to_jsonb(OLD);
BEGIN
  PERFORM app.end_audit_titles(ARRAY[ROW((its ->> 'workspace_id')::uuid,
    ARRAY[COALESCE(its ->> 'place_id', its ->> 'project_id', its ->> 'base_id')::uuid], (its ->> 'id')::uuid,
    NULL, NULL, NULL, NULL)::app.audit_object]);
  RETURN NULL;
END;
$$;

CREATE TRIGGER webhook_audit AFTER INSERT OR DELETE ON app.webhook
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_unattended();
-- Nothing of how it is delivered: its worker, failures and next attempt.
CREATE TRIGGER webhook_audit_changed
  AFTER UPDATE OF account_id, url, events, table_ids, secret, paused_at ON app.webhook
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 OR OLD.paused_at IS NULL AND NEW.pause_reason <> 'manual')
  EXECUTE FUNCTION app.audit_unattended();
-- By its name after webhook_audit.
CREATE TRIGGER webhook_audit_ended AFTER DELETE ON app.webhook
  FOR EACH ROW EXECUTE FUNCTION app.end_audit_unattended();
CREATE TRIGGER automation_audit AFTER INSERT OR DELETE ON app.automation
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_unattended();
CREATE TRIGGER automation_audit_changed
  AFTER UPDATE OF account_id, trigger_type, table_id, trigger_field, trigger_comparison, trigger_value, action, paused_at
  ON app.automation
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 OR OLD.paused_at IS NULL AND NEW.pause_reason <> 'manual')
  EXECUTE FUNCTION app.audit_unattended();
CREATE TRIGGER automation_audit_ended AFTER DELETE ON app.automation
  FOR EACH ROW EXECUTE FUNCTION app.end_audit_unattended();

-- Not even for a table of one's own.
REVOKE EXECUTE ON FUNCTION app.audit_values(jsonb, text[]), app.audit_part(jsonb, jsonb), app.audit_word(text, text),
  app.audit_workspace(uuid), app.audit_setting(), app.audit_bot_protection(), app.audit_symbol(),
  app.audit_deleted_workspace(), app.audit_host(text), app.audit_unattended_state(jsonb), app.audit_unattended(),
  app.end_audit_unattended() FROM PUBLIC;

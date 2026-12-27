-- The log of the instance also tells of new workspaces, invited accounts, second factors, changed settings and
-- another version of Buketz. As before, only the functions and triggers of the database write it.

ALTER TABLE app.account_event
  -- No foreign key and no address: the invitation and the account are read as they are now.
  ADD COLUMN invitation_id uuid,
  -- The key of the changed setting.
  ADD COLUMN subject       text,
  ADD COLUMN details       jsonb,
  DROP CONSTRAINT account_event_action_check,
  ADD CONSTRAINT account_event_action_check CHECK (CASE
    WHEN action IN ('locked', 'unlocked', 'password_reset', 'second_factor_reset', 'deleted', 'second_factor_enabled')
      THEN actor_id IS NOT NULL AND target_id IS NOT NULL AND workspace_id IS NULL
    WHEN action IN ('workspace_deleted', 'workspace_restored')
      THEN actor_id IS NOT NULL AND target_id IS NULL AND workspace_id IS NOT NULL
    WHEN action = 'workspace_purged' THEN actor_id IS NULL AND target_id IS NULL AND workspace_id IS NOT NULL
    -- The target is the first owner.
    WHEN action = 'workspace_created' THEN actor_id IS NOT NULL AND workspace_id IS NOT NULL
    WHEN action = 'account_invited' THEN actor_id IS NOT NULL AND invitation_id IS NOT NULL AND workspace_id IS NULL
    WHEN action = 'setting_changed' THEN actor_id IS NOT NULL AND subject IS NOT NULL AND details IS NOT NULL
      AND target_id IS NULL AND workspace_id IS NULL
    ELSE action = 'version_changed' AND actor_id IS NULL AND details IS NOT NULL
      AND target_id IS NULL AND workspace_id IS NULL END);

CREATE INDEX account_event_invitation_idx ON app.account_event (invitation_id) WHERE invitation_id IS NOT NULL;

-- At the commit, when the first owner is there. Only what an instance admin creates.
CREATE FUNCTION app.log_workspace_created() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.is_account_admin() THEN
    INSERT INTO app.account_event (actor_id, target_id, workspace_id, action)
    VALUES (app.acting_account(),
            (SELECT m.user_id FROM app.workspace_member m JOIN app.role r ON r.id = m.role_id
              WHERE m.workspace_id = NEW.id AND r.workspace_id IS NULL AND r.key = 'owner'
              ORDER BY m.user_id LIMIT 1),
            NEW.id, 'workspace_created');
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER workspace_logged AFTER INSERT ON app.workspace
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.log_workspace_created();

-- Called once the mail is out, so that a failed invitation leaves nothing.
CREATE FUNCTION app.record_account_invited(address text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_account_admin() THEN
    RAISE EXCEPTION 'only an instance admin invites accounts' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO app.account_event (actor_id, target_id, invitation_id, action)
  SELECT app.acting_account(), (SELECT u.id FROM app.auth_user u WHERE u.email = i.email), i.id, 'account_invited'
    FROM app.invitation i
   WHERE i.email = address AND i.workspace_id IS NULL AND i.accepted_at IS NULL
     AND i.invited_by = app.acting_account();
END;
$$;

-- Keeps the account of the entry once the invitation and its address are gone.
CREATE FUNCTION app.log_invitation_accepted() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.account_event e SET target_id = (SELECT u.id FROM app.auth_user u WHERE u.email = NEW.email)
   WHERE e.invitation_id = NEW.id AND e.target_id IS NULL;
  RETURN NULL;
END;
$$;

CREATE TRIGGER invitation_logged AFTER UPDATE OF accepted_at ON app.invitation
  FOR EACH ROW WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL)
  EXECUTE FUNCTION app.log_invitation_accepted();

CREATE FUNCTION app.log_second_factor_enabled() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.account_event (actor_id, target_id, action) VALUES (NEW.id, NEW.id, 'second_factor_enabled');
  RETURN NULL;
END;
$$;

CREATE TRIGGER auth_user_two_factor_logged AFTER UPDATE OF two_factor_enabled ON app.auth_user
  FOR EACH ROW WHEN (NEW.two_factor_enabled AND NOT COALESCE(OLD.two_factor_enabled, false))
  EXECUTE FUNCTION app.log_second_factor_enabled();

-- Whether a value may hold a secret. In doubt it does: a string under a name that sounds like one, or one that
-- looks like a key. Numbers and booleans are none.
CREATE FUNCTION app.may_hold_secret(name text, value jsonb) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  sensitive constant text := 'encrypt|secret|pass|pwd|token|key|credential|cipher|private|sealed|auth';
  text_value text;
BEGIN
  CASE jsonb_typeof(value)
    WHEN 'string' THEN
      text_value := value #>> '{}';
      RETURN name ~* sensitive OR text_value ~ '^[A-Za-z0-9+/=_-]{32,}$' OR text_value ~ '://[^/]*@';
    WHEN 'array' THEN
      RETURN EXISTS (SELECT 1 FROM jsonb_array_elements(value) x WHERE app.may_hold_secret(name, x));
    WHEN 'object' THEN
      RETURN EXISTS (SELECT 1 FROM jsonb_each(value) x
                      WHERE app.may_hold_secret(name || '.' || x.key, x.value));
    ELSE
      RETURN false;
  END CASE;
END;
$$;

-- Every setting, also a new one. Before the first change the fallback of the app counts, which
-- changeInstanceSetting puts into buketz.setting_fallback.
CREATE FUNCTION app.log_instance_setting() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    previous := OLD.value;
  ELSE
    previous := NULLIF(current_setting('buketz.setting_fallback', true), '')::jsonb;
  END IF;
  IF app.acting_account() IS NULL OR previous IS NOT DISTINCT FROM NEW.value THEN
    RETURN NULL;
  END IF;
  INSERT INTO app.account_event (actor_id, subject, details, action)
  VALUES (app.acting_account(), NEW.key,
    CASE WHEN app.may_hold_secret(NEW.key, previous) OR app.may_hold_secret(NEW.key, NEW.value)
      THEN jsonb_build_object('secret', true, 'change', CASE
        WHEN NEW.value = 'null' THEN 'removed'
        WHEN previous IS NULL OR previous = 'null' THEN 'set'
        ELSE 'changed' END)
      ELSE jsonb_build_object('before', previous, 'after', NEW.value) END,
    'setting_changed');
  RETURN NULL;
END;
$$;

CREATE TRIGGER instance_setting_logged AFTER INSERT OR UPDATE OF value ON app.instance_setting
  FOR EACH ROW EXECUTE FUNCTION app.log_instance_setting();

-- The worker tells which version runs. An entry only when it is another one than the last told.
CREATE FUNCTION app.record_version(version text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text;
BEGIN
  PERFORM app.only_for_worker();
  -- Two workers that start together run one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('instance-version', 0));
  SELECT e.details ->> 'after' INTO previous FROM app.account_event e
   WHERE e.action = 'version_changed' ORDER BY e.id DESC LIMIT 1;
  IF previous IS DISTINCT FROM version THEN
    INSERT INTO app.account_event (details, action)
    VALUES (jsonb_build_object('before', previous, 'after', version), 'version_changed');
  END IF;
END;
$$;

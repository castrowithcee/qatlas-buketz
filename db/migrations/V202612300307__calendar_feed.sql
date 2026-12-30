-- The calendar that an account subscribes to, under a secret address. The address is stored sealed, so that it can be
-- copied again, and as its SHA-256 to find it. Personal, so it belongs to no workspace.

CREATE TABLE app.calendar_feed (
  account_id             uuid        NOT NULL PRIMARY KEY REFERENCES app.auth_user (id) ON DELETE CASCADE,
  token_hash             text        NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  token_sealed           bytea       NOT NULL,
  -- Left out instead of chosen, so that a workspace that is new to the account is in it.
  excluded_workspace_ids uuid[]      NOT NULL DEFAULT '{}',
  include_watched        boolean     NOT NULL DEFAULT false,
  created_at             timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER calendar_feed_person BEFORE INSERT OR UPDATE OF account_id ON app.calendar_feed
  FOR EACH ROW EXECUTE FUNCTION app.refuse_agent_account('account_id');

-- Only the person itself, in person.
ALTER TABLE app.calendar_feed ENABLE ROW LEVEL SECURITY;
CREATE POLICY calendar_feed_own ON app.calendar_feed FOR ALL
  USING ((SELECT app.acting_token()) IS NULL AND account_id = (SELECT app.acting_account()))
  WITH CHECK ((SELECT app.acting_token()) IS NULL AND account_id = (SELECT app.acting_account()));

-- Whose address it is, for a request without a session. Nothing for a locked or deleted account.
CREATE FUNCTION app.calendar_feed_owner(hash text)
  RETURNS TABLE (account_id uuid, excluded_workspace_ids uuid[], include_watched boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.account_id, f.excluded_workspace_ids, f.include_watched
    FROM app.calendar_feed f JOIN app.auth_user u ON u.id = f.account_id
   WHERE app.acting_account() IS NULL AND f.token_hash = hash AND u.locked_at IS NULL AND u.deleted_at IS NULL
$$;

CREATE FUNCTION app.end_calendar_feed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.calendar_feed WHERE account_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER account_calendar_feed AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.end_calendar_feed();

-- A workspace that is gone for good must not be named any more.
CREATE FUNCTION app.forget_calendar_workspace() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.calendar_feed SET excluded_workspace_ids = array_remove(excluded_workspace_ids, OLD.id)
   WHERE OLD.id = ANY (excluded_workspace_ids);
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_calendar_feed AFTER DELETE ON app.workspace
  FOR EACH ROW EXECUTE FUNCTION app.forget_calendar_workspace();

REVOKE EXECUTE ON FUNCTION app.end_calendar_feed(), app.forget_calendar_workspace() FROM PUBLIC;

-- ------------------------------------------------------------------------------------ the titles

-- Whether calendar subscriptions show what the tasks of the workspace are about.
ALTER TABLE app.workspace_setting
  ADD COLUMN calendar_titles boolean NOT NULL DEFAULT true;

CREATE FUNCTION app.change_calendar_titles(ws uuid, shown boolean, expected integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.workspace_setting;
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'workspace_settings.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an admin of the workspace changes its settings'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO stored FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF expected IS DISTINCT FROM stored.version THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  UPDATE app.workspace_setting s SET calendar_titles = shown WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed');
END;
$$;

-- As before, and of the titles in calendars.
DROP TRIGGER workspace_setting_audit_setting ON app.workspace_setting;
CREATE TRIGGER workspace_setting_audit_setting
  AFTER UPDATE OF trash_days, history_days, public_shares, public_apps, board_guests, blocked_assistants, calendar_titles
  ON app.workspace_setting
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();

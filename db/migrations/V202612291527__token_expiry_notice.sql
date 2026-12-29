-- The account of a token is told before it ends. The notification belongs to the account alone, to no
-- workspace: a token may reach several of them or none, and the reminder must tell of none.

-- Since when the token has its end, so that a short life is told later. Kept by the trigger below.
ALTER TABLE app.api_token ADD COLUMN expires_set_at timestamptz;
UPDATE app.api_token SET expires_set_at = created_at WHERE expires_at IS NOT NULL;

CREATE FUNCTION app.note_token_expiry_set() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    NEW.expires_set_at := CASE WHEN NEW.expires_at IS NOT NULL THEN now() END;
  ELSE
    NEW.expires_set_at := OLD.expires_set_at;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.note_token_expiry_set() FROM PUBLIC;
CREATE TRIGGER api_token_expiry_set BEFORE INSERT OR UPDATE ON app.api_token
  FOR EACH ROW EXECUTE FUNCTION app.note_token_expiry_set();

CREATE INDEX api_token_expires_at_idx ON app.api_token (expires_at) WHERE expires_at IS NOT NULL;

-- Once for each end of a token, also when the notification is long gone.
CREATE TABLE app.token_expiry_told (
  token_id   uuid        NOT NULL REFERENCES app.api_token (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (token_id, expires_at)
);
REVOKE ALL ON app.token_expiry_told FROM buketz_app;
ALTER TABLE app.token_expiry_told ENABLE ROW LEVEL SECURITY;

-- token_expires_at: the end that was told, which the token may have left meanwhile.
ALTER TABLE app.notification
  ADD COLUMN api_token_id     uuid REFERENCES app.api_token (id) ON DELETE CASCADE,
  ADD COLUMN token_expires_at timestamptz,
  DROP CONSTRAINT notification_object_check,
  ADD CONSTRAINT notification_object_check
    CHECK (num_nonnulls(task_id, page_id, project_id, workspace_id, base_entry_id, api_token_id) = 1),
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation', 'inspection', 'inspection_rule', 'area_deletion',
                    'domain_lost', 'domain_ended', 'workspace_deleted', 'workspace_restored', 'app_limit',
                    'mass_action', 'token_expiry']
    AND event = ANY (events)),
  ADD CONSTRAINT notification_token_expiry_check CHECK (
    (api_token_id IS NOT NULL) = (event = 'token_expiry')
    AND (token_expires_at IS NOT NULL) = (api_token_id IS NOT NULL));
CREATE INDEX notification_api_token_id_idx ON app.notification (api_token_id) WHERE api_token_id IS NOT NULL;

-- Only for the person, never for a token.
CREATE POLICY notification_token_expiry_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND (SELECT app.acting_token()) IS NULL
         AND api_token_id IS NOT NULL);
CREATE POLICY notification_token_expiry_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND (SELECT app.acting_token()) IS NULL
         AND api_token_id IS NOT NULL);

-- As before, and for the end of a token.
CREATE OR REPLACE FUNCTION app.notification_default(what text, OUT in_app boolean, OUT on_phone boolean)
  RETURNS record
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT true, what IN ('mention', 'assignment', 'deadline_near', 'automation', 'inspection',
                       'workspace_deleted', 'workspace_restored', 'mass_action', 'token_expiry')
$$;

-- Seven days before the end, one day before for a token that got its end at most seven days ahead. The
-- hour on top covers the clock of the app, which names the end, against that of the database.
-- app.token_expiry_told decides between calls at the same time: only who inserts there notifies.
CREATE FUNCTION app.tell_token_expiry(moment timestamptz) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  WITH due AS (
    SELECT t.id, t.expires_at FROM app.api_token t
      JOIN app.auth_user u ON u.id = t.user_id AND u.locked_at IS NULL AND u.deleted_at IS NULL
     WHERE app.token_is_live(t.revoked_at, t.expires_at) AND t.expires_at > moment
       AND t.expires_at <= moment + CASE WHEN t.expires_at - t.expires_set_at <= interval '169 hours'
                                         THEN interval '24 hours' ELSE interval '168 hours' END
  ), fresh AS (
    INSERT INTO app.token_expiry_told (token_id, expires_at)
    SELECT d.id, d.expires_at FROM due d ORDER BY d.id
    ON CONFLICT DO NOTHING
    RETURNING token_id, expires_at
  )
  INSERT INTO app.notification (account_id, event, events, api_token_id, token_expires_at, created_at)
  SELECT t.user_id, 'token_expiry', ARRAY['token_expiry'], t.id, f.expires_at, moment
    FROM fresh f JOIN app.api_token t ON t.id = f.token_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.tell_token_expiry(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tell_token_expiry(timestamptz) TO buketz_app;

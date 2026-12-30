-- Much is told from 100 contents on instead of 20, and an owner can stop the notification for one token and one kind of
-- action. What it did stays an alert in the audit log, only the notification is left out.

ALTER TABLE app.workspace_setting ALTER COLUMN audit_alert_from SET DEFAULT 100;
-- Whoever ever chose a number keeps it, the log says so.
UPDATE app.workspace_setting s SET audit_alert_from = 100
 WHERE s.audit_alert_from = 20
   AND NOT EXISTS (
     SELECT 1 FROM app.audit_entry e
      WHERE e.workspace_id = s.workspace_id AND e.action = 'settings' AND e.object_kind = 'audit_alert');

CREATE TABLE app.audit_alert_mute (
  workspace_id uuid NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  token_id     uuid NOT NULL REFERENCES app.api_token (id) ON DELETE CASCADE,
  action       text NOT NULL CHECK (action IN ('deleted', 'moved', 'exported')),
  PRIMARY KEY (workspace_id, token_id, action)
);
-- For the foreign key.
CREATE INDEX audit_alert_mute_token_idx ON app.audit_alert_mute (token_id);
ALTER TABLE app.audit_alert_mute ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.audit_alert_mute FROM buketz_app;

CREATE FUNCTION app.audit_alert_muted() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  changed app.audit_alert_mute := CASE TG_OP WHEN 'INSERT' THEN NEW ELSE OLD END;
  -- Whether much of this is told, after the change.
  told    boolean := TG_OP = 'DELETE';
BEGIN
  PERFORM app.write_audit('settings', 'audit_alert', false, NULL,
    ARRAY[ROW(changed.workspace_id, NULL, changed.token_id, NULL,
              (SELECT t.name FROM app.api_token t WHERE t.id = changed.token_id), NULL, NULL)::app.audit_object],
    jsonb_build_object(changed.action, NOT told), jsonb_build_object(changed.action, told));
  RETURN NULL;
END;
$$;
-- Not what goes with its workspace or token.
CREATE TRIGGER audit_alert_mute_told AFTER INSERT OR DELETE ON app.audit_alert_mute
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_alert_muted();

-- app.count_audit_entry goes on as before. A muted series gets no notification, neither a new one nor one opened again.
CREATE FUNCTION app.skip_muted_audit_notice() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM app.audit_alert_mute m
      JOIN app.audit_alert a ON a.workspace_id = m.workspace_id AND a.action = m.action
      JOIN app.audit_alert_line l ON l.alert_id = a.id
      JOIN app.audit_entry x ON x.line_id = l.line_id AND x.alert_id = a.id AND x.token_id = m.token_id
     WHERE m.workspace_id = NEW.workspace_id AND a.series = NEW.audit_series AND a.checked_at IS NULL)
  THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notification_muted_audit BEFORE INSERT ON app.notification
  FOR EACH ROW WHEN (NEW.audit_series IS NOT NULL) EXECUTE FUNCTION app.skip_muted_audit_notice();

-- The token and the action of the alert are muted from now on. not_found also for an alert that no token made.
CREATE FUNCTION app.mute_audit_alert(ws uuid, alert uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  of_token  uuid;
  of_action text;
BEGIN
  PERFORM app.only_for_auditing_owner(ws);
  PERFORM 1 FROM app.workspace w WHERE w.id = ws FOR KEY SHARE;
  -- A count that runs has told or sees the choice.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit-alerts:' || ws::text, 0));
  SELECT x.token_id, a.action INTO of_token, of_action
    FROM app.audit_alert a
    JOIN app.audit_alert_line l ON l.alert_id = a.id
    JOIN app.audit_entry x ON x.line_id = l.line_id AND x.alert_id = a.id
    JOIN app.api_token t ON t.id = x.token_id
   WHERE a.id = alert AND a.workspace_id = ws AND a.actor = 'token'
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  INSERT INTO app.audit_alert_mute (workspace_id, token_id, action) VALUES (ws, of_token, of_action)
  ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('status', 'muted');
END;
$$;

CREATE FUNCTION app.unmute_audit_alert(ws uuid, token uuid, of_action text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_auditing_owner(ws);
  PERFORM 1 FROM app.workspace w WHERE w.id = ws FOR KEY SHARE;
  DELETE FROM app.audit_alert_mute m WHERE m.workspace_id = ws AND m.token_id = token AND m.action = of_action;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  RETURN jsonb_build_object('status', 'unmuted');
END;
$$;

-- Without the tokens that are revoked or have run out.
CREATE FUNCTION app.read_audit_mutes(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_auditing_owner(ws);
  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('tokenId', t.id, 'action', m.action, 'name', t.name,
                                                 'account', u.name, 'workspaceAgent', u.is_agent)
                              ORDER BY lower(t.name), t.id, m.action), '[]')
      FROM app.audit_alert_mute m
      JOIN app.api_token t ON t.id = m.token_id AND app.token_is_live(t.revoked_at, t.expires_at)
      JOIN app.auth_user u ON u.id = t.user_id
     WHERE m.workspace_id = ws);
END;
$$;

-- Those of these alerts whose token can still be muted for them. Empty for everybody but an owner in person.
CREATE FUNCTION app.read_mutable_audit_alerts(ws uuid, alerts uuid[]) RETURNS uuid[]
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.owns_workspace_in_person(ws) OR NOT app.acting_totp_is_confirmed() THEN
    RETURN '{}';
  END IF;
  RETURN ARRAY(
    SELECT a.id FROM app.audit_alert a
     WHERE a.id = ANY (alerts) AND a.workspace_id = ws AND a.actor = 'token' AND EXISTS (
       SELECT 1 FROM app.audit_alert_line l
         JOIN app.audit_entry x ON x.line_id = l.line_id AND x.alert_id = a.id
         JOIN app.api_token t ON t.id = x.token_id AND app.token_is_live(t.revoked_at, t.expires_at)
        WHERE l.alert_id = a.id AND NOT EXISTS (
          SELECT 1 FROM app.audit_alert_mute m
           WHERE m.workspace_id = ws AND m.token_id = t.id AND m.action = a.action)));
END;
$$;

REVOKE EXECUTE ON FUNCTION app.audit_alert_muted(), app.skip_muted_audit_notice(), app.mute_audit_alert(uuid, uuid),
  app.unmute_audit_alert(uuid, uuid, text), app.read_audit_mutes(uuid), app.read_mutable_audit_alerts(uuid, uuid[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mute_audit_alert(uuid, uuid), app.unmute_audit_alert(uuid, uuid, text),
  app.read_audit_mutes(uuid), app.read_mutable_audit_alerts(uuid, uuid[]) TO buketz_app;

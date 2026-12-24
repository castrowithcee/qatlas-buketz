-- What an account is told in the app and what on its phone, and the devices that get it. Triggers on
-- app.notification decide, so every way to a notification takes part without knowing of it. They leave
-- a job per device, the worker sends (src/lib/notifications/push/deliver.ts).

-- The one place of the defaults. A kind of event that is not named here only shows in the app.
CREATE FUNCTION app.notification_default(what text, OUT in_app boolean, OUT on_phone boolean)
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT true, what IN ('mention', 'assignment', 'deadline_near')
$$;

-- Only what differs from the default, NULL for a switch that does not.
CREATE TABLE app.notification_setting (
  account_id uuid    NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  event      text    NOT NULL CHECK (char_length(event) <= 50),
  in_app     boolean,
  on_phone   boolean,
  PRIMARY KEY (account_id, event)
);
ALTER TABLE app.notification_setting ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_setting_own ON app.notification_setting FOR ALL
  USING (account_id = (SELECT app.acting_account()));

CREATE FUNCTION app.notification_channels(account uuid, what text, OUT in_app boolean, OUT on_phone boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(s.in_app, d.in_app), COALESCE(s.on_phone, d.on_phone)
    FROM app.notification_default(what) d
    LEFT JOIN app.notification_setting s ON s.account_id = account AND s.event = what
$$;

-- The public key the worker signs with, no row while it has none. Everybody may know it.
CREATE TABLE app.push_key (
  only_one   boolean NOT NULL DEFAULT true PRIMARY KEY CHECK (only_one),
  public_key text    NOT NULL
);
REVOKE INSERT, UPDATE, DELETE ON app.push_key FROM buketz_app;
ALTER TABLE app.push_key ENABLE ROW LEVEL SECURITY;
CREATE POLICY push_key_select ON app.push_key FOR SELECT USING (true);

-- A browser that shows notifications. It belongs to the session in which the person signed it up and
-- goes with that. endpoint, p256dh and auth let anybody who holds them send to it: only
-- app.push_target hands them out.
CREATE TABLE app.push_device (
  id         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  account_id uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  session_id uuid        NOT NULL REFERENCES app.auth_session (id) ON DELETE CASCADE,
  -- Of the instance. The push service accepts nothing signed with another one.
  public_key text        NOT NULL,
  endpoint   text        NOT NULL UNIQUE CHECK (octet_length(endpoint) BETWEEN 1 AND 2000),
  p256dh     text        NOT NULL,
  auth       text        NOT NULL,
  name       text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_device_account_id_idx ON app.push_device (account_id);
CREATE INDEX push_device_session_id_idx ON app.push_device (session_id);
REVOKE ALL ON app.push_device FROM buketz_app;
GRANT SELECT (id, account_id, session_id, name, created_at), DELETE ON app.push_device TO buketz_app;
ALTER TABLE app.push_device ENABLE ROW LEVEL SECURITY;
-- Only in person, never for a token.
CREATE POLICY push_device_select ON app.push_device FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND (SELECT app.acting_token()) IS NULL);
CREATE POLICY push_device_delete ON app.push_device FOR DELETE
  USING (account_id = (SELECT app.acting_account()) AND (SELECT app.acting_token()) IS NULL);

-- The devices that can be reached now. A session that ended by time may still have its row.
CREATE FUNCTION app.live_push_devices(account uuid)
  RETURNS TABLE (id uuid, endpoint text, p256dh text, auth text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT d.id, d.endpoint, d.p256dh, d.auth
    FROM app.push_device d
    JOIN app.push_key k ON k.public_key = d.public_key
    JOIN app.auth_session s ON s.id = d.session_id AND s.expires_at > now()
   WHERE d.account_id = account
$$;
REVOKE EXECUTE ON FUNCTION app.live_push_devices(uuid) FROM PUBLIC;

-- Signs up a device for the session of the acting account. An endpoint is one browser, so whoever
-- signs it up last has it. NULL when the account has 10 others already.
CREATE FUNCTION app.sign_up_push_device(
  of_session uuid, key text, device_endpoint text, device_p256dh text, device_auth text, device_name text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT uuid := app.acting_account();
  made    uuid;
BEGIN
  IF account IS NULL OR app.acting_token() IS NOT NULL THEN
    RAISE EXCEPTION 'only a person signs up a device' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One after the other, for the limit.
  PERFORM 1 FROM app.auth_user u WHERE u.id = account FOR NO KEY UPDATE;
  DELETE FROM app.push_device d USING app.auth_session s
   WHERE d.account_id = account AND s.id = d.session_id AND s.expires_at <= now();
  IF (SELECT count(*) FROM app.push_device d
       WHERE d.account_id = account AND d.endpoint <> device_endpoint) >= 10 THEN
    RETURN NULL;
  END IF;
  INSERT INTO app.push_device AS d (account_id, session_id, public_key, endpoint, p256dh, auth, name)
  SELECT account, s.id, key, device_endpoint, device_p256dh, device_auth, device_name
    FROM app.auth_session s
   WHERE s.id = of_session AND s.user_id = account AND s.expires_at > now()
  ON CONFLICT (endpoint) DO UPDATE SET
    id = CASE WHEN d.account_id = excluded.account_id THEN d.id ELSE excluded.id END,
    account_id = excluded.account_id, session_id = excluded.session_id, public_key = excluded.public_key,
    p256dh = excluded.p256dh, auth = excluded.auth, name = excluded.name, created_at = excluded.created_at
  RETURNING d.id INTO made;
  IF made IS NULL THEN
    RAISE EXCEPTION 'the session has ended' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN made;
END;
$$;

-- The device of the acting account with this endpoint, NULL also when it belongs to somebody else.
CREATE FUNCTION app.own_push_device(device_endpoint text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT d.id FROM app.live_push_devices(app.acting_account()) d
   WHERE d.endpoint = device_endpoint AND app.acting_token() IS NULL
$$;

-- False: chosen for the phone only, or for neither. Such a notification exists, so that it can be sent,
-- bundled and opened, but the app leaves it out of its list and its numbers.
ALTER TABLE app.notification ADD COLUMN in_app boolean NOT NULL DEFAULT true;

-- For every event, as only an event raises the count. What nobody could be told on a phone shows in
-- the app. A notification that shows already stays.
CREATE FUNCTION app.route_notification() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- A kind that is new to the notification is the last one. One that came late is not NEW.event.
  what CONSTANT text := CASE WHEN TG_OP = 'UPDATE' AND cardinality(NEW.events) > cardinality(OLD.events)
                             THEN NEW.events[cardinality(NEW.events)] ELSE NEW.event END;
  wanted  record;
  devices uuid[] := '{}';
  shown   boolean;
BEGIN
  SELECT c.in_app, c.on_phone INTO wanted FROM app.notification_channels(NEW.account_id, what) c;
  IF wanted.on_phone THEN
    devices := ARRAY(SELECT d.id FROM app.live_push_devices(NEW.account_id) d);
  END IF;
  shown := wanted.in_app OR (wanted.on_phone AND cardinality(devices) = 0);
  IF shown <> NEW.in_app AND (shown OR TG_OP = 'INSERT') THEN
    UPDATE app.notification n SET in_app = shown WHERE n.id = NEW.id;
  END IF;
  -- One that waits sends the notification as it is by then. The update locks it, so that it does not
  -- start before this event is there. It keeps its time, which the push service may have asked for.
  INSERT INTO app.job AS j (type, key, payload)
  SELECT 'notifications.push', concat(NEW.id, ':', d.id),
         jsonb_build_object('notificationId', NEW.id, 'deviceId', d.id, 'events', jsonb_build_array(what),
                            'at', now())
    FROM unnest(devices) AS d (id)
  ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL
  DO UPDATE SET payload = excluded.payload || jsonb_build_object('events',
    CASE WHEN (j.payload -> 'events') @> (excluded.payload -> 'events') THEN j.payload -> 'events'
         ELSE (j.payload -> 'events') || (excluded.payload -> 'events') END);
  RETURN NULL;
END;
$$;
CREATE TRIGGER notification_added_route AFTER INSERT ON app.notification
  FOR EACH ROW EXECUTE FUNCTION app.route_notification();
CREATE TRIGGER notification_grown_route AFTER UPDATE ON app.notification
  FOR EACH ROW WHEN (NEW.count > OLD.count) EXECUTE FUNCTION app.route_notification();

-- The row of a deleted account stays, so no cascade removes these.
CREATE FUNCTION app.remove_account_notification_settings() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.notification_setting s WHERE s.account_id = NEW.id;
  DELETE FROM app.push_device d WHERE d.account_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_notification_settings AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_account_notification_settings();

-- The rest is for the worker, which acts for no account.

-- What the worker signs with from now on, NULL for nothing. Devices signed up for another key are gone
-- for good. Without a key they stay, because it may come back.
CREATE FUNCTION app.use_push_key(key text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker has the key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF key IS NULL THEN
    DELETE FROM app.push_key;
    RETURN;
  END IF;
  INSERT INTO app.push_key AS k (public_key) VALUES (key)
  ON CONFLICT (only_one) DO UPDATE SET public_key = excluded.public_key
   WHERE k.public_key <> excluded.public_key;
  DELETE FROM app.push_device d WHERE d.public_key <> key;
END;
$$;

-- Whom to send the notification to and where. Nothing when it is read or gone, and only the account
-- when the device cannot be reached any more.
CREATE FUNCTION app.push_target(note uuid, device uuid)
  RETURNS TABLE (account_id uuid, endpoint text, p256dh text, auth text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker sends' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT n.account_id, d.endpoint, d.p256dh, d.auth
    FROM app.notification n
    LEFT JOIN LATERAL app.live_push_devices(n.account_id) d ON d.id = device
   WHERE n.id = note AND n.read_at IS NULL;
END;
$$;

-- What did not get through shows in the app. gone: the push service does not know the device any more.
CREATE FUNCTION app.give_up_push(note uuid, device uuid, gone boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker sends' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF gone THEN
    DELETE FROM app.push_device d WHERE d.id = device;
  END IF;
  UPDATE app.notification n SET in_app = true WHERE n.id = note AND NOT n.in_app;
END;
$$;

-- Notifications of the chat: direct messages, mentions and replies in threads that somebody takes part in, and every
-- message of a channel for whoever chose that. Whoever has nothing to do with a message costs nothing.
--
-- A message leaves one job, and only when it may concern somebody. It waits for 15 seconds, so whoever reads the
-- conversation in that time hears nothing. Then the worker finds whom to tell, each in a transaction of its own:
-- app.tell_of_chat_message. A conversation is the channel or one of its threads. For each of them, account and event
-- there is at most one unread notification, which counts, and it is read once the conversation is read up to its last
-- message, however that happens: triggers on the four places that keep how far somebody has read see to that.
--
-- Writing holds nothing of others for it. Whoever tells holds how far the account has read, then the message, then the
-- notification. Reading takes them in the same order.
--
-- The bell only shows the mentions. The others are rows for the phone alone, never with in_app.

-- ------------------------------------------------------------------------------------- the notification

ALTER TABLE app.notification
  ADD COLUMN chat_channel_id uuid REFERENCES app.chat_channel (id) ON DELETE CASCADE,
  -- Null for a message of the channel itself.
  ADD COLUMN chat_thread_id  uuid REFERENCES app.chat_thread (id) ON DELETE CASCADE,
  -- The last one that it counts, and the places of the first and the last.
  ADD COLUMN chat_message_id uuid REFERENCES app.chat_message (id) ON DELETE CASCADE,
  ADD COLUMN chat_from       bigint,
  ADD COLUMN chat_position   bigint,
  -- When a phone was told of it last.
  ADD COLUMN pushed_at       timestamptz,
  DROP CONSTRAINT notification_object_check,
  ADD CONSTRAINT notification_object_check CHECK (
    num_nonnulls(task_id, page_id, project_id, workspace_id, base_entry_id, api_token_id, review_page_id,
                 chat_channel_id) = 1),
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation', 'inspection', 'inspection_rule', 'area_deletion',
                    'domain_lost', 'domain_ended', 'workspace_deleted', 'workspace_restored', 'app_limit',
                    'mass_action', 'token_expiry', 'agent_unattended', 'page_review', 'chat_direct', 'chat_mention',
                    'chat_reply', 'chat_message']
    AND event = ANY (events)),
  ADD CONSTRAINT notification_chat_check CHECK (
    CASE WHEN chat_channel_id IS NOT NULL
         THEN event IN ('chat_direct', 'chat_mention', 'chat_reply', 'chat_message') AND cardinality(events) = 1
           AND num_nonnulls(chat_message_id, chat_from, chat_position) = 3
           AND (event = 'chat_mention' OR NOT in_app)
         ELSE event NOT IN ('chat_direct', 'chat_mention', 'chat_reply', 'chat_message')
           AND num_nonnulls(chat_thread_id, chat_message_id, chat_from, chat_position, pushed_at) = 0 END);
CREATE UNIQUE INDEX notification_chat_idx
  ON app.notification (account_id, COALESCE(chat_thread_id, chat_channel_id), event)
  WHERE read_at IS NULL AND chat_channel_id IS NOT NULL;
CREATE INDEX notification_chat_channel_idx ON app.notification (chat_channel_id, account_id)
  WHERE chat_channel_id IS NOT NULL;
CREATE INDEX notification_chat_thread_idx ON app.notification (chat_thread_id) WHERE chat_thread_id IS NOT NULL;
CREATE INDEX notification_chat_message_idx ON app.notification (chat_message_id) WHERE chat_message_id IS NOT NULL;

-- Never for a token, to which no channel exists.
CREATE POLICY notification_chat_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND (SELECT app.acting_token()) IS NULL
    AND chat_channel_id IS NOT NULL AND chat_channel_id IN (SELECT app.readable_chat_channels()));
CREATE POLICY notification_chat_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND (SELECT app.acting_token()) IS NULL
    AND chat_channel_id IS NOT NULL AND chat_channel_id IN (SELECT app.readable_chat_channels()));

-- As before, and for the chat.
CREATE OR REPLACE FUNCTION app.notification_default(what text, OUT in_app boolean, OUT on_phone boolean)
  RETURNS record
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT true, what IN ('mention', 'assignment', 'deadline_near', 'automation', 'inspection',
                       'workspace_deleted', 'workspace_restored', 'mass_action', 'token_expiry', 'page_review',
                       'chat_direct', 'chat_mention', 'chat_reply', 'chat_message')
$$;
-- Every message of a channel is chosen at the channel.
ALTER TABLE app.notification_setting
  DROP CONSTRAINT notification_setting_choice_check,
  ADD CONSTRAINT notification_setting_choice_check CHECK (
    event NOT IN ('inspection', 'inspection_rule', 'area_deletion', 'domain_lost', 'domain_ended',
                  'workspace_deleted', 'workspace_restored', 'app_limit', 'mass_action', 'agent_unattended',
                  'chat_message'));

-- app.tell_of_chat_message decides itself where a notification of the chat goes.
DROP TRIGGER notification_added_route ON app.notification;
CREATE TRIGGER notification_added_route AFTER INSERT ON app.notification
  FOR EACH ROW WHEN (NEW.chat_channel_id IS NULL) EXECUTE FUNCTION app.route_notification();
DROP TRIGGER notification_grown_route ON app.notification;
CREATE TRIGGER notification_grown_route AFTER UPDATE ON app.notification
  FOR EACH ROW WHEN (NEW.count > OLD.count AND NEW.chat_channel_id IS NULL) EXECUTE FUNCTION app.route_notification();

-- ------------------------------------------------------------------------------------- the choice for each channel

-- all: every message on the phone as well. mentions: only what concerns the account. muted: nothing at all. It belongs to
-- being in the channel and goes with that.
ALTER TABLE app.chat_channel_member ADD COLUMN notify_level text NOT NULL DEFAULT 'mentions'
  CHECK (notify_level IN ('all', 'mentions', 'muted'));
ALTER TABLE app.chat_place_state ADD COLUMN notify_level text NOT NULL DEFAULT 'mentions'
  CHECK (notify_level IN ('all', 'mentions', 'muted'));
-- Every direct message concerns the account.
ALTER TABLE app.chat_direct_member ADD COLUMN notify_level text NOT NULL DEFAULT 'all'
  CHECK (notify_level IN ('all', 'muted'));
CREATE INDEX chat_channel_member_all_idx ON app.chat_channel_member (channel_id) WHERE notify_level = 'all';
CREATE INDEX chat_place_state_all_idx ON app.chat_place_state (channel_id) WHERE notify_level = 'all';

-- As before, and what the account chose there.
CREATE OR REPLACE VIEW app.own_chat_channel WITH (security_invoker = true) AS
  SELECT m.channel_id, m.workspace_id, m.user_id, m.manages, m.read_position, m.joined_at, false AS hidden, m.notify_level
    FROM app.chat_channel_member m WHERE m.user_id = app.acting_account()
  UNION ALL
  SELECT c.id, c.workspace_id, app.acting_account(), false, COALESCE(s.read_position, 0), NULL::timestamptz,
         COALESCE(s.hidden, false), COALESCE(s.notify_level, 'mentions')
    FROM app.chat_channel c
    LEFT JOIN app.chat_place_state s ON s.channel_id = c.id AND s.user_id = app.acting_account()
   WHERE c.place_id IS NOT NULL
  UNION ALL
  SELECT m.channel_id, m.workspace_id, m.user_id, false, m.read_position, NULL::timestamptz,
         COALESCE(h.last_position <= m.hidden_through, false), m.notify_level
    FROM app.chat_direct_member m JOIN app.chat_head h ON h.channel_id = m.channel_id
   WHERE m.user_id = app.acting_account();

-- Sets it for the acting account in a channel that it is in. Nobody else learns of it.
CREATE FUNCTION app.set_chat_notify_level(channel uuid, level text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_channel_member m SET notify_level = level
   WHERE m.channel_id = channel AND m.user_id = app.acting_account()
     AND channel IN (SELECT app.readable_chat_channels()) AND m.notify_level <> level;
  UPDATE app.chat_direct_member m SET notify_level = level
   WHERE m.channel_id = channel AND m.user_id = app.acting_account()
     AND channel IN (SELECT app.readable_chat_channels()) AND m.notify_level <> level;
  INSERT INTO app.chat_place_state (channel_id, workspace_id, user_id, notify_level)
    SELECT c.id, c.workspace_id, wm.user_id, level
      FROM app.chat_channel c
      JOIN app.workspace_member wm ON wm.workspace_id = c.workspace_id AND wm.user_id = app.acting_account()
     WHERE c.id = channel AND c.place_id IS NOT NULL AND c.id IN (SELECT app.readable_chat_channels())
       FOR KEY SHARE OF wm
    ON CONFLICT (channel_id, user_id) DO UPDATE SET notify_level = excluded.notify_level;
$$;

-- The other devices of the account follow, as when it has read. app.chat_place_state tells of every change already.
CREATE TRIGGER chat_channel_member_level_notify AFTER UPDATE OF notify_level ON app.chat_channel_member
  FOR EACH ROW WHEN (OLD.notify_level <> NEW.notify_level) EXECUTE FUNCTION app.notify_chat_reads();
CREATE TRIGGER chat_direct_member_level_notify AFTER UPDATE OF notify_level ON app.chat_direct_member
  FOR EACH ROW WHEN (OLD.notify_level <> NEW.notify_level) EXECUTE FUNCTION app.notify_chat_reads();

-- As before, but what somebody wants to hear of concerns nobody else either.
CREATE OR REPLACE FUNCTION app.record_chat_members() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  part record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The rows from before are only there in this branch.
    IF NOT EXISTS (SELECT 1 FROM changed m JOIN before b ON b.channel_id = m.channel_id AND b.user_id = m.user_id
                    WHERE b.read_position = m.read_position AND b.notify_level = m.notify_level) THEN
      RETURN NULL;
    END IF;
    IF EXISTS (
         SELECT 1 FROM changed m JOIN app.chat_channel c ON c.id = m.channel_id
          WHERE NOT m.manages AND c.kind = 'private' AND c.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM app.chat_channel_member o JOIN app.auth_user u ON u.id = o.user_id
                             WHERE o.channel_id = c.id AND o.manages AND u.locked_at IS NULL)) THEN
      RAISE EXCEPTION 'the last manager of a private channel stays one'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'chat_channel_keeps_manager';
    END IF;
  END IF;
  FOR part IN
    SELECT c.workspace_id, array_agg(DISTINCT c.id) AS channels,
           array_agg(c.id ORDER BY c.id, m.user_id) FILTER (WHERE g.gains) AS gained,
           array_agg(m.user_id ORDER BY c.id, m.user_id) FILTER (WHERE g.gains) AS accounts
      FROM changed m
      JOIN app.chat_channel c ON c.id = m.channel_id AND c.deleted_at IS NULL
           AND (TG_OP = 'UPDATE' OR NOT c.is_general)
     CROSS JOIN LATERAL (SELECT TG_OP = 'INSERT'
                                AND (c.kind = 'private' OR NOT app.is_full_member(m.workspace_id, m.user_id)) AS gains) g
     GROUP BY c.workspace_id ORDER BY c.workspace_id
  LOOP
    PERFORM app.append_chat_access(part.workspace_id, 'access_gained',
                                   COALESCE(part.gained, '{}'), COALESCE(part.accounts, '{}'));
    PERFORM app.append_changes(part.workspace_id, NULL, 'chat_channel_member', 'upsert', part.channels, '{}');
  END LOOP;
  RETURN NULL;
END;
$$;

-- As before, and the choice of the account begins anew with its access as well.
CREATE OR REPLACE FUNCTION app.follow_place_in_chat() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.chat_channel;
BEGIN
  SELECT c.* INTO target FROM app.chat_channel c WHERE c.place_id = NEW.project_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF NEW.kind = 'access_gained' AND current_setting('buketz.restored_place', true) IS DISTINCT FROM NEW.project_id::text THEN
    INSERT INTO app.chat_place_state (channel_id, workspace_id, user_id, read_position)
      SELECT h.channel_id, h.workspace_id, NEW.account_id, h.last_position
        FROM app.chat_head h WHERE h.channel_id = target.id
      ON CONFLICT (channel_id, user_id) DO UPDATE
        SET read_position = excluded.read_position, hidden = false, notify_level = excluded.notify_level;
    -- As app.begin_chat_threads.
    UPDATE app.chat_thread_member m SET read_position = t.last_position
      FROM app.chat_thread t
     WHERE m.user_id = NEW.account_id AND m.channel_id = target.id AND t.id = m.thread_id
       AND m.read_position < t.last_position;
  ELSIF NEW.kind = 'access_lost' THEN
    DELETE FROM app.chat_place_state s
     WHERE s.channel_id = target.id AND s.user_id = NEW.account_id
       -- It comes back with the place.
       AND NOT EXISTS (SELECT 1 FROM app.trashed_place x WHERE x.place_id = NEW.project_id);
  END IF;
  IF target.disabled_at IS NOT NULL THEN
    RETURN NULL;
  ELSIF NEW.account_id IS NOT NULL THEN
    PERFORM app.append_chat_access(target.workspace_id, NEW.kind, ARRAY[target.id], ARRAY[NEW.account_id]);
  ELSE
    PERFORM app.append_changes(target.workspace_id, NULL,
      CASE WHEN NEW.object_type IN ('project', 'teamspace') THEN 'chat_channel' ELSE 'chat_channel_member' END,
      'upsert', ARRAY[target.id], '{}');
  END IF;
  RETURN NULL;
END;
$$;

-- ------------------------------------------------------------------------------------- reading ends it

CREATE FUNCTION app.read_chat_notifications() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.notification n SET read_at = now()
   WHERE n.account_id = NEW.user_id AND n.read_at IS NULL AND n.chat_channel_id IS NOT NULL
     AND COALESCE(n.chat_thread_id, n.chat_channel_id)
           = COALESCE((to_jsonb(NEW) ->> 'thread_id')::uuid, NEW.channel_id)
     AND n.chat_position <= NEW.read_position;
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_channel_member_joined_notifications AFTER INSERT ON app.chat_channel_member
  FOR EACH ROW EXECUTE FUNCTION app.read_chat_notifications();
CREATE TRIGGER chat_channel_member_read_notifications AFTER UPDATE OF read_position ON app.chat_channel_member
  FOR EACH ROW WHEN (OLD.read_position < NEW.read_position) EXECUTE FUNCTION app.read_chat_notifications();
CREATE TRIGGER chat_direct_member_read_notifications AFTER UPDATE OF read_position ON app.chat_direct_member
  FOR EACH ROW WHEN (OLD.read_position < NEW.read_position) EXECUTE FUNCTION app.read_chat_notifications();
CREATE TRIGGER chat_place_state_added_notifications AFTER INSERT ON app.chat_place_state
  FOR EACH ROW EXECUTE FUNCTION app.read_chat_notifications();
CREATE TRIGGER chat_place_state_read_notifications AFTER UPDATE OF read_position ON app.chat_place_state
  FOR EACH ROW WHEN (OLD.read_position < NEW.read_position) EXECUTE FUNCTION app.read_chat_notifications();
CREATE TRIGGER chat_thread_member_read_notifications AFTER UPDATE OF read_position ON app.chat_thread_member
  FOR EACH ROW WHEN (OLD.read_position < NEW.read_position) EXECUTE FUNCTION app.read_chat_notifications();

-- Whoever leaves a channel hears no more of it, and has read everything after coming back.
CREATE FUNCTION app.end_chat_notifications() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.notification n SET read_at = now()
   WHERE n.chat_channel_id = OLD.channel_id AND n.account_id = OLD.user_id AND n.read_at IS NULL;
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_channel_member_left_notifications AFTER DELETE ON app.chat_channel_member
  FOR EACH ROW EXECUTE FUNCTION app.end_chat_notifications();

-- ------------------------------------------------------------------------------------- what a message leaves

-- One job for each message, also when several things about it concern somebody. It names the workspace for
-- app.purge_workspace_jobs. Internal.
CREATE FUNCTION app.queue_chat_notice(message uuid, ws uuid, wait interval) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.job (type, key, payload, run_at)
  VALUES ('notifications.chat', message::text, jsonb_build_object('messageId', message, 'workspaceId', ws),
          clock_timestamp() + wait)
  ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL DO UPDATE SET run_at = excluded.run_at
$$;

-- Nothing for a message of a channel that nobody wants to hear all of, however many are in it. Its mentions follow.
CREATE FUNCTION app.note_chat_message() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.chat_channel;
BEGIN
  IF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT c.* INTO target FROM app.chat_channel c WHERE c.id = NEW.channel_id;
  IF NEW.thread_id IS NOT NULL OR target.kind = 'direct'
     OR EXISTS (SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = NEW.channel_id AND m.notify_level = 'all')
     OR EXISTS (SELECT 1 FROM app.chat_place_state s WHERE s.channel_id = NEW.channel_id AND s.notify_level = 'all') THEN
    PERFORM app.queue_chat_notice(NEW.id, target.workspace_id, interval '15 seconds');
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_message_notice AFTER INSERT ON app.chat_message
  FOR EACH ROW EXECUTE FUNCTION app.note_chat_message();

CREATE FUNCTION app.note_chat_mentions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    PERFORM app.queue_chat_notice(a.message_id, c.workspace_id, interval '15 seconds')
       FROM (SELECT DISTINCT x.message_id, x.channel_id FROM added x) a JOIN app.chat_channel c ON c.id = a.channel_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_message_mention_notice AFTER INSERT ON app.chat_message_mention
  REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION app.note_chat_mentions();

-- What tells of a deleted message last tells of the one before it, or of nothing.
CREATE FUNCTION app.note_deleted_chat_message() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.notification n WHERE n.chat_message_id = NEW.id AND n.read_at IS NULL) THEN
    PERFORM app.queue_chat_notice(NEW.id, c.workspace_id, interval '0') FROM app.chat_channel c WHERE c.id = NEW.channel_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_message_deleted_notice AFTER UPDATE OF deleted_at ON app.chat_message
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.note_deleted_chat_message();

-- In a direct conversation both take part in every thread, also in one that somebody begins at an own message. Otherwise
-- nobody would tell the other one of it. Follows whoever writes there first, and what was there before counts as read.
CREATE FUNCTION app.share_direct_thread() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
    SELECT NEW.thread_id, d.other_id, NEW.channel_id, GREATEST(NEW.read_position - 1, 0)
      FROM app.chat_direct_member d
     WHERE d.channel_id = NEW.channel_id AND d.user_id = NEW.user_id AND d.user_id = app.acting_account()
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_thread_member_direct AFTER INSERT ON app.chat_thread_member
  FOR EACH ROW EXECUTE FUNCTION app.share_direct_thread();
INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
  SELECT t.id, d.user_id, t.channel_id, t.last_position
    FROM app.chat_direct_member d JOIN app.chat_thread t ON t.channel_id = d.channel_id
  ON CONFLICT DO NOTHING;

-- ------------------------------------------------------------------------------------- telling

-- The reasons of the chat, the strongest first: of several only that one counts. Internal.
CREATE FUNCTION app.chat_event_rank(what text) RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT array_position(ARRAY['chat_mention', 'chat_direct', 'chat_reply', 'chat_message'], what)
$$;

-- What the account chose in a channel that it may read. Null when it is not in it. Internal.
CREATE FUNCTION app.chat_notify_level(channel uuid, account uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN c.place_id IS NOT NULL
              THEN COALESCE((SELECT s.notify_level FROM app.chat_place_state s
                              WHERE s.channel_id = c.id AND s.user_id = account), 'mentions')
              ELSE COALESCE((SELECT m.notify_level FROM app.chat_channel_member m
                              WHERE m.channel_id = c.id AND m.user_id = account),
                            (SELECT d.notify_level FROM app.chat_direct_member d
                              WHERE d.channel_id = c.id AND d.user_id = account)) END
    FROM app.chat_channel c WHERE c.id = channel
$$;

-- Whom a message may concern and why. Of a deleted one those whom something still tells of it. For the worker.
CREATE FUNCTION app.chat_message_recipients(message uuid) RETURNS TABLE (account_id uuid, event text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  RETURN QUERY
  SELECT DISTINCT ON (r.user_id) r.user_id, r.what
    FROM app.chat_message m
   CROSS JOIN LATERAL (
     SELECT x.user_id, 'chat_mention'::text AS what FROM app.chat_message_mention x
      WHERE x.message_id = m.id AND m.deleted_at IS NULL
     UNION ALL
     SELECT d.user_id, 'chat_direct' FROM app.chat_direct_member d
      WHERE d.channel_id = m.channel_id AND m.deleted_at IS NULL
     UNION ALL
     SELECT p.user_id, 'chat_reply' FROM app.chat_thread_member p
      WHERE p.thread_id = m.thread_id AND m.deleted_at IS NULL
     UNION ALL
     SELECT a.user_id, 'chat_message' FROM app.chat_channel_member a
      WHERE a.channel_id = m.channel_id AND a.notify_level = 'all' AND m.thread_id IS NULL AND m.deleted_at IS NULL
     UNION ALL
     SELECT s.user_id, 'chat_message' FROM app.chat_place_state s
      WHERE s.channel_id = m.channel_id AND s.notify_level = 'all' AND m.thread_id IS NULL AND m.deleted_at IS NULL
   ) r
    JOIN app.auth_user u ON u.id = r.user_id AND u.locked_at IS NULL AND NOT u.is_agent
   WHERE m.id = message AND r.user_id IS DISTINCT FROM m.created_by
   ORDER BY r.user_id, app.chat_event_rank(r.what);
  RETURN QUERY
  SELECT n.account_id, n.event FROM app.notification n JOIN app.chat_message m ON m.id = n.chat_message_id
   WHERE n.chat_message_id = message AND m.deleted_at IS NOT NULL AND n.read_at IS NULL;
END;
$$;

-- Tells one account of a message, unless it has read it by now, may not read the channel any more or has muted it. The
-- number comes from the messages each time, so that doing it again changes nothing. A phone hears of an unread
-- conversation at once and then of what comes more than five minutes later: what comes sooner only counts. For the worker.
CREATE FUNCTION app.tell_of_chat_message(message uuid, account uuid, what text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- As MAX_UNREAD_COUNT.
  most        CONSTANT integer := 100;
  told        app.chat_message;
  is_readable boolean;
  read_to     bigint;
  level       text;
  wanted      record;
  devices     uuid[];
  is_shown    boolean;
  first_place bigint;
  newest      record;
  note        uuid;
BEGIN
  PERFORM app.only_for_worker();
  SELECT m.* INTO told FROM app.chat_message m WHERE m.id = message;
  PERFORM set_config('buketz.acting_account', account::text, true);
  is_readable := told.channel_id IN (SELECT app.readable_chat_channels());
  PERFORM set_config('buketz.acting_account', '', true);
  IF is_readable IS NOT TRUE THEN
    RETURN;
  END IF;

  -- Held, so that whoever reads now either is done or finds the notification, and another worker waits.
  IF told.thread_id IS NOT NULL THEN
    SELECT p.read_position INTO read_to FROM app.chat_thread_member p
     WHERE p.thread_id = told.thread_id AND p.user_id = account FOR NO KEY UPDATE;
  ELSE
    SELECT m.read_position INTO read_to FROM app.chat_channel_member m
     WHERE m.channel_id = told.channel_id AND m.user_id = account FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      SELECT d.read_position INTO read_to FROM app.chat_direct_member d
       WHERE d.channel_id = told.channel_id AND d.user_id = account FOR NO KEY UPDATE;
    END IF;
    IF NOT FOUND THEN
      -- Means the same as none, but can be held.
      INSERT INTO app.chat_place_state (channel_id, workspace_id, user_id)
        SELECT c.id, c.workspace_id, wm.user_id
          FROM app.chat_channel c
          JOIN app.workspace_member wm ON wm.workspace_id = c.workspace_id AND wm.user_id = account
         WHERE c.id = told.channel_id AND c.place_id IS NOT NULL
           FOR KEY SHARE OF wm
        ON CONFLICT (channel_id, user_id) DO NOTHING;
      SELECT s.read_position INTO read_to FROM app.chat_place_state s
       WHERE s.channel_id = told.channel_id AND s.user_id = account FOR NO KEY UPDATE;
    END IF;
  END IF;
  read_to := COALESCE(read_to, 0);
  -- As it is now, until this is over.
  SELECT m.* INTO told FROM app.chat_message m WHERE m.id = message FOR SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT n.chat_from INTO first_place FROM app.notification n
   WHERE n.account_id = account AND n.read_at IS NULL AND n.chat_channel_id IS NOT NULL
     AND COALESCE(n.chat_thread_id, n.chat_channel_id) = COALESCE(told.thread_id, told.channel_id) AND n.event = what;
  devices := ARRAY(SELECT d.id FROM app.live_push_devices(account) d);
  SELECT c.in_app, c.on_phone INTO wanted FROM app.notification_channels(account, what) c;
  -- Only a mention shows in the app, as elsewhere also when no phone could be told.
  is_shown := what = 'chat_mention' AND (wanted.in_app OR (wanted.on_phone AND cardinality(devices) = 0));
  IF told.deleted_at IS NOT NULL THEN
    IF first_place IS NULL THEN
      RETURN;
    END IF;
  ELSE
    level := app.chat_notify_level(told.channel_id, account);
    IF level = 'muted'
       -- Whoever is not in an open channel can only be mentioned there.
       OR (level IS NULL AND what <> 'chat_mention')
       OR (what = 'chat_message' AND level <> 'all')
       OR COALESCE(told.position, told.thread_position) <= read_to
       OR NOT (is_shown OR wanted.on_phone) THEN
      RETURN;
    END IF;
    first_place := LEAST(first_place, COALESCE(told.position, told.thread_position));
  END IF;
  first_place := GREATEST(first_place, read_to + 1);

  SELECT q.*, count(*) OVER () AS total INTO newest
    FROM ((SELECT m.id, m.created_by, m.created_at, COALESCE(m.position, m.thread_position) AS place
             FROM app.chat_message_mention x JOIN app.chat_message m ON m.id = x.message_id
            WHERE what = 'chat_mention' AND x.user_id = account AND x.channel_id = told.channel_id
              AND m.thread_id IS NOT DISTINCT FROM told.thread_id
              AND COALESCE(m.position, m.thread_position) >= first_place
              AND m.deleted_at IS NULL AND m.created_by IS DISTINCT FROM account
            ORDER BY COALESCE(m.position, m.thread_position) DESC LIMIT most)
          UNION ALL
          (SELECT m.id, m.created_by, m.created_at, m.position
             FROM app.chat_message m
            WHERE what <> 'chat_mention' AND told.thread_id IS NULL
              AND m.channel_id = told.channel_id AND m.position >= first_place
              AND m.deleted_at IS NULL AND m.created_by IS DISTINCT FROM account
              AND NOT EXISTS (SELECT 1 FROM app.chat_message_mention x WHERE x.message_id = m.id AND x.user_id = account)
            ORDER BY m.position DESC LIMIT most)
          UNION ALL
          (SELECT m.id, m.created_by, m.created_at, m.thread_position
             FROM app.chat_message m
            WHERE what <> 'chat_mention' AND m.thread_id = told.thread_id AND m.thread_position >= first_place
              AND m.deleted_at IS NULL AND m.created_by IS DISTINCT FROM account
              AND NOT EXISTS (SELECT 1 FROM app.chat_message_mention x WHERE x.message_id = m.id AND x.user_id = account)
            ORDER BY m.thread_position DESC LIMIT most)) q
   ORDER BY q.place DESC LIMIT 1;
  IF NOT FOUND THEN
    DELETE FROM app.notification n
     WHERE n.account_id = account AND n.read_at IS NULL AND n.chat_channel_id IS NOT NULL
       AND COALESCE(n.chat_thread_id, n.chat_channel_id) = COALESCE(told.thread_id, told.channel_id) AND n.event = what;
    RETURN;
  END IF;

  INSERT INTO app.notification AS n (account_id, event, events, count, actor_id, created_at, in_app, chat_channel_id,
                                     chat_thread_id, chat_message_id, chat_from, chat_position)
  VALUES (account, what, ARRAY[what], newest.total, newest.created_by, newest.created_at, is_shown, told.channel_id,
          told.thread_id, newest.id, first_place, newest.place)
  ON CONFLICT (account_id, (COALESCE(chat_thread_id, chat_channel_id)), event)
    WHERE read_at IS NULL AND chat_channel_id IS NOT NULL
  DO UPDATE SET count = excluded.count, actor_id = excluded.actor_id, created_at = excluded.created_at,
    -- One that shows already stays.
    in_app = n.in_app OR excluded.in_app, chat_message_id = excluded.chat_message_id, chat_from = excluded.chat_from,
    chat_position = excluded.chat_position
  RETURNING n.id INTO note;

  IF told.deleted_at IS NOT NULL OR NOT wanted.on_phone OR cardinality(devices) = 0
     -- Something about the same conversation that is no weaker, a moment ago.
     OR EXISTS (SELECT 1 FROM app.notification n
                 WHERE n.account_id = account AND n.read_at IS NULL AND n.chat_channel_id IS NOT NULL
                   AND COALESCE(n.chat_thread_id, n.chat_channel_id) = COALESCE(told.thread_id, told.channel_id)
                   AND app.chat_event_rank(n.event) <= app.chat_event_rank(what)
                   AND n.pushed_at > now() - interval '5 minutes') THEN
    RETURN;
  END IF;
  UPDATE app.notification n SET pushed_at = now() WHERE n.id = note;
  -- As app.route_notification. One that waits for the end of the quiet hours keeps its time.
  INSERT INTO app.job (type, key, payload)
  SELECT 'notifications.push', concat(note, ':', d.id),
         jsonb_build_object('notificationId', note, 'deviceId', d.id, 'events', jsonb_build_array(what), 'at', now(),
                            'workspaceId', c.workspace_id)
    FROM unnest(devices) AS d (id) CROSS JOIN app.chat_channel c WHERE c.id = told.channel_id
  ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL DO UPDATE SET payload = excluded.payload;
END;
$$;

-- Whether a notification of the chat is still to be sent: not from a channel that was muted or left since, and not when
-- something stronger tells of the same conversation at the same time. Internal.
CREATE FUNCTION app.may_push_chat(note uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.notification n
     CROSS JOIN LATERAL (SELECT app.chat_notify_level(n.chat_channel_id, n.account_id) AS level) l
     WHERE n.id = note
       AND CASE n.event WHEN 'chat_mention' THEN l.level IS DISTINCT FROM 'muted'
                        WHEN 'chat_message' THEN l.level = 'all'
                        ELSE l.level <> 'muted' END
       AND NOT EXISTS (
         SELECT 1 FROM app.notification o
          WHERE o.account_id = n.account_id AND o.read_at IS NULL AND o.chat_channel_id IS NOT NULL
            AND COALESCE(o.chat_thread_id, o.chat_channel_id) = COALESCE(n.chat_thread_id, n.chat_channel_id)
            AND app.chat_event_rank(o.event) < app.chat_event_rank(n.event)
            AND (o.pushed_at > n.pushed_at - interval '5 minutes'
              -- Both waited for the end of the quiet hours.
              OR EXISTS (SELECT 1 FROM app.job j
                          WHERE j.type = 'notifications.push' AND j.status IN ('queued', 'running')
                            AND starts_with(j.key, o.id || ':')))))
$$;

-- As before, and nothing of the chat that is not to be sent any more.
CREATE OR REPLACE FUNCTION app.push_target(note uuid, device uuid)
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
   WHERE n.id = note AND n.read_at IS NULL AND (n.chat_channel_id IS NULL OR app.may_push_chat(n.id));
END;
$$;

-- As before, but of the chat only a mention shows in the app.
CREATE OR REPLACE FUNCTION app.give_up_push(note uuid, device uuid, gone boolean) RETURNS void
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
  UPDATE app.notification n SET in_app = true
   WHERE n.id = note AND NOT n.in_app AND n.read_at IS NULL
     AND (n.chat_channel_id IS NULL OR n.event = 'chat_mention');
END;
$$;

-- A phone has just been told, which may be long after it was queued. For the worker.
CREATE FUNCTION app.note_chat_push(note uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  UPDATE app.notification n SET pushed_at = now() WHERE n.id = note AND n.chat_channel_id IS NOT NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.read_chat_notifications(), app.end_chat_notifications(),
  app.queue_chat_notice(uuid, uuid, interval), app.note_chat_message(), app.note_chat_mentions(),
  app.note_deleted_chat_message(), app.share_direct_thread(), app.chat_event_rank(text),
  app.chat_notify_level(uuid, uuid), app.may_push_chat(uuid) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- quiet hours

-- When no phone of the account is told anything. Without a row never. In the time zone of the account, a window that
-- begins on one of the days, 1 for Monday to 7 for Sunday, and ends on the next one unless ends_at is later than
-- starts_at. The worker applies it, see quietUntil.
CREATE TABLE app.notification_quiet_hours (
  account_id uuid       NOT NULL PRIMARY KEY REFERENCES app.auth_user (id) ON DELETE CASCADE,
  enabled    boolean    NOT NULL,
  days       smallint[] NOT NULL CHECK (cardinality(days) BETWEEN 1 AND 7 AND days <@ '{1,2,3,4,5,6,7}'::smallint[]),
  starts_at  time       NOT NULL,
  ends_at    time       NOT NULL
);
ALTER TABLE app.notification_quiet_hours ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_quiet_hours_own ON app.notification_quiet_hours FOR ALL
  USING (account_id = (SELECT app.acting_account()));
CREATE TRIGGER notification_quiet_hours_person BEFORE INSERT OR UPDATE OF account_id ON app.notification_quiet_hours
  FOR EACH ROW WHEN (NEW.account_id IS NOT NULL) EXECUTE FUNCTION app.refuse_agent_account('account_id');

-- As before, and the quiet hours.
CREATE OR REPLACE FUNCTION app.remove_account_notification_settings() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.notification_setting s WHERE s.account_id = NEW.id;
  DELETE FROM app.notification_quiet_hours q WHERE q.account_id = NEW.id;
  DELETE FROM app.push_device d WHERE d.account_id = NEW.id;
  RETURN NULL;
END;
$$;

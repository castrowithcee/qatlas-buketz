-- Deleting a workspace locks it first and then what belongs to its chat. What the worker does in the chat holds the
-- workspace first as well, otherwise each of them can wait for the other.

-- As before, but holds the workspace first.
CREATE OR REPLACE FUNCTION app.tell_of_chat_message(message uuid, account uuid, what text) RETURNS void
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

  PERFORM 1 FROM app.workspace w
    WHERE w.id = (SELECT c.workspace_id FROM app.chat_channel c WHERE c.id = told.channel_id) FOR KEY SHARE;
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
      SELECT g.read_position INTO read_to FROM app.chat_with_agent g
       WHERE g.channel_id = told.channel_id AND g.user_id = account FOR NO KEY UPDATE;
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
    FROM ((SELECT m.id, m.created_by, m.agent_id, m.created_at, COALESCE(m.position, m.thread_position) AS place
             FROM app.chat_message_mention x JOIN app.chat_message m ON m.id = x.message_id
            WHERE what = 'chat_mention' AND x.user_id = account AND x.channel_id = told.channel_id
              AND m.thread_id IS NOT DISTINCT FROM told.thread_id
              AND COALESCE(m.position, m.thread_position) >= first_place
              AND m.deleted_at IS NULL AND (m.created_by IS DISTINCT FROM account OR m.agent_id IS NOT NULL)
            ORDER BY COALESCE(m.position, m.thread_position) DESC LIMIT most)
          UNION ALL
          (SELECT m.id, m.created_by, m.agent_id, m.created_at, m.position
             FROM app.chat_message m
            WHERE what <> 'chat_mention' AND told.thread_id IS NULL
              AND m.channel_id = told.channel_id AND m.position >= first_place
              AND m.deleted_at IS NULL AND (m.created_by IS DISTINCT FROM account OR m.agent_id IS NOT NULL)
              AND NOT EXISTS (SELECT 1 FROM app.chat_message_mention x WHERE x.message_id = m.id AND x.user_id = account)
            ORDER BY m.position DESC LIMIT most)
          UNION ALL
          (SELECT m.id, m.created_by, m.agent_id, m.created_at, m.thread_position
             FROM app.chat_message m
            WHERE what <> 'chat_mention' AND m.thread_id = told.thread_id AND m.thread_position >= first_place
              AND m.deleted_at IS NULL AND (m.created_by IS DISTINCT FROM account OR m.agent_id IS NOT NULL)
              AND NOT EXISTS (SELECT 1 FROM app.chat_message_mention x WHERE x.message_id = m.id AND x.user_id = account)
            ORDER BY m.thread_position DESC LIMIT most)) q
   ORDER BY q.place DESC LIMIT 1;
  IF NOT FOUND THEN
    DELETE FROM app.notification n
     WHERE n.account_id = account AND n.read_at IS NULL AND n.chat_channel_id IS NOT NULL
       AND COALESCE(n.chat_thread_id, n.chat_channel_id) = COALESCE(told.thread_id, told.channel_id) AND n.event = what;
    RETURN;
  END IF;

  INSERT INTO app.notification AS n (account_id, event, events, count, actor_id, token_name, created_at, in_app,
                                     chat_channel_id, chat_thread_id, chat_message_id, chat_from, chat_position)
  VALUES (account, what, ARRAY[what], newest.total, newest.created_by,
          (SELECT a.name FROM app.agent a WHERE a.id = newest.agent_id), newest.created_at, is_shown, told.channel_id,
          told.thread_id, newest.id, first_place, newest.place)
  ON CONFLICT (account_id, (COALESCE(chat_thread_id, chat_channel_id)), event)
    WHERE read_at IS NULL AND chat_channel_id IS NOT NULL
  DO UPDATE SET count = excluded.count, actor_id = excluded.actor_id, token_name = excluded.token_name,
    created_at = excluded.created_at,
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

-- As before, but holds the workspace first.
CREATE OR REPLACE FUNCTION app.begin_chat_days() RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws  uuid;
  due app.workspace_setting;
  now_version integer;
BEGIN
  PERFORM app.only_for_worker();
  SELECT s.workspace_id INTO ws FROM app.workspace_setting s
   WHERE s.chat_next_from <= now()
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = s.workspace_id)
   ORDER BY s.workspace_id LIMIT 1;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM app.workspace w WHERE w.id = ws FOR KEY SHARE;
  SELECT s.* INTO due FROM app.workspace_setting s
   WHERE s.workspace_id = ws AND s.chat_next_from <= now()
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws)
     FOR UPDATE;
  IF NOT FOUND THEN
    -- Changed or deleted meanwhile. There may be another one.
    RETURN true;
  END IF;
  IF due.chat_next_from < now() - interval '6 hours' THEN
    UPDATE app.workspace_setting s SET chat_next_from = now() + interval '7 days'
     WHERE s.workspace_id = due.workspace_id RETURNING s.version INTO now_version;
  ELSE
    UPDATE app.workspace_setting s SET chat_days = s.chat_next_days, chat_next_days = NULL, chat_next_from = NULL
     WHERE s.workspace_id = due.workspace_id RETURNING s.version INTO now_version;
  END IF;
  PERFORM app.append_change(due.workspace_id, NULL, 'chat_retention', due.workspace_id, 'upsert', now_version, NULL);
  RETURN true;
END;
$$;

-- As before, but holds the workspace first.
CREATE OR REPLACE FUNCTION app.purge_expired_chat(channel uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  cutoff  timestamptz;
  head    app.chat_head;
  -- What is before it goes in this step.
  horizon timestamptz;
  through bigint;
  doomed  uuid[];
BEGIN
  PERFORM app.only_for_worker();
  PERFORM 1 FROM app.workspace w
    WHERE w.id = (SELECT c.workspace_id FROM app.chat_channel c WHERE c.id = channel) FOR KEY SHARE;
  SELECT app.chat_cutoff(s.chat_days, now()) INTO cutoff FROM app.workspace_setting s
   WHERE s.workspace_id = (SELECT c.workspace_id FROM app.chat_channel c WHERE c.id = channel) AND s.chat_days IS NOT NULL
     FOR SHARE;
  -- Without a choice of an owner nothing goes, and never anything younger than the shortest one, whatever the cause.
  IF cutoff IS NULL OR cutoff > now() - interval '30 days' THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM app.chat_channel c WHERE c.id = channel AND app.is_chat_kept_up(c) FOR SHARE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT h.* INTO head FROM app.chat_head h WHERE h.channel_id = channel FOR NO KEY UPDATE;

  -- The next messages by their position and the threads left behind by their last reply, together in the order of time.
  WITH ahead AS MATERIALIZED (
    -- Never back, also when the clock was.
    SELECT n.id, max(n.created_at) OVER (ORDER BY n.position) AS at
      FROM (SELECT m.id, m.position, m.created_at FROM app.chat_message m
             WHERE m.channel_id = channel AND m.position > head.expired_through ORDER BY m.position LIMIT most + 1) n
  ), behind AS MATERIALIZED (
    SELECT t.id, t.last_reply_at AS at
      FROM app.chat_thread t JOIN app.chat_message m ON m.id = t.id
     WHERE t.channel_id = channel AND m.position <= head.expired_through
       AND t.last_reply_at < LEAST(cutoff, (SELECT max(a.at) FROM ahead a HAVING count(*) > most))
     ORDER BY t.last_reply_at LIMIT most + 1
  ), counted AS (
    SELECT u.at, sum(w.weight) OVER (ORDER BY u.at, u.id) - w.weight AS before
      FROM (SELECT a.id, a.at FROM ahead a UNION ALL SELECT b.id, b.at FROM behind b) u
      LEFT JOIN app.chat_thread t ON t.id = u.id
     CROSS JOIN LATERAL (
       SELECT 1 + COALESCE(t.last_position, 0)
                + 5 * (SELECT count(*) FROM app.chat_message_file f WHERE f.message_id = u.id)
                + 5 * (SELECT count(*) FROM app.chat_message r JOIN app.chat_message_file f ON f.message_id = r.id
                        WHERE r.thread_id = t.id) AS weight) w
  )
  -- In the milliseconds that everybody else sees, and at least one of them, so that every step takes something.
  SELECT LEAST(cutoff, GREATEST(
           date_trunc('milliseconds', COALESCE(min(c.at) FILTER (WHERE c.before >= most), cutoff)),
           date_trunc('milliseconds', min(c.at)) + interval '1 millisecond'))
    INTO horizon FROM counted c;
  through := COALESCE(
    (SELECT m.position - 1 FROM app.chat_message m
      WHERE m.channel_id = channel AND m.position > head.expired_through AND m.created_at >= horizon
      ORDER BY m.position LIMIT 1), head.last_position);

  doomed := ARRAY(
    SELECT m.id FROM app.chat_message m LEFT JOIN app.chat_thread t ON t.id = m.id
     WHERE m.channel_id = channel AND m.position > head.expired_through AND m.position <= through
       AND COALESCE(t.last_reply_at, m.created_at) < horizon
    UNION ALL
    SELECT t.id FROM app.chat_thread t JOIN app.chat_message m ON m.id = t.id
     WHERE t.channel_id = channel AND t.last_reply_at < horizon AND m.position <= head.expired_through
    UNION ALL
    -- Left behind for a thread that has lost all of its replies since.
    SELECT t.id FROM app.chat_thread t JOIN app.chat_message m ON m.id = t.id
     WHERE t.channel_id = channel AND t.last_reply_at IS NULL AND m.position <= head.expired_through
       AND m.created_at < horizon);

  IF cardinality(doomed) > 0 THEN
    -- Files before messages, as everywhere. One that lies in a place stays there.
    PERFORM app.delete_chat_files(ARRAY(
      SELECT f.id FROM (SELECT d.id FROM unnest(doomed) d (id)
                        UNION ALL
                        SELECT r.id FROM unnest(doomed) d (id) JOIN app.chat_message r ON r.thread_id = d.id) x
        JOIN app.chat_message_file a ON a.message_id = x.id
        JOIN app.file f ON f.id = a.file_id AND f.channel_id = channel));
    -- Everything that hangs on them goes along, and a task that was made from one stays.
    DELETE FROM app.chat_message m WHERE m.id = ANY (doomed);
  END IF;
  UPDATE app.chat_head h
     SET expired_through = through, expired_before = GREATEST(h.expired_before, horizon),
         last_seq = CASE WHEN cardinality(doomed) > 0 THEN h.last_seq + 1 ELSE h.last_seq END,
         expired_seq = CASE WHEN cardinality(doomed) > 0 THEN h.last_seq + 1 ELSE h.expired_seq END
   WHERE h.channel_id = channel;
  RETURN horizon < cutoff;
END;
$$;

-- As before, but holds the workspace first.
CREATE OR REPLACE FUNCTION app.purge_spare_chat_files() RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  channel uuid;
BEGIN
  PERFORM app.only_for_worker();
  SELECT a.channel_id INTO channel
    FROM app.chat_message_file a JOIN app.file f ON f.id = a.file_id AND f.channel_id = a.channel_id
   WHERE a.message_id IS NULL AND app.file_upload_until(f.created_at) <= now() LIMIT 1;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM app.workspace w
    WHERE w.id = (SELECT c.workspace_id FROM app.chat_channel c WHERE c.id = channel) FOR KEY SHARE;
  -- Whoever is just sending one holds it too.
  PERFORM 1 FROM app.chat_head h WHERE h.channel_id = channel FOR NO KEY UPDATE;
  PERFORM app.delete_chat_files(ARRAY(
    SELECT f.id FROM app.chat_message_file a JOIN app.file f ON f.id = a.file_id AND f.channel_id = a.channel_id
     WHERE a.channel_id = channel AND a.message_id IS NULL AND app.file_upload_until(f.created_at) <= now() LIMIT 100));
  RETURN true;
END;
$$;

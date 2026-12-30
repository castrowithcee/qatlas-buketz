-- How long the messages of a workspace stay, in channels and direct conversations alike. Without an end unless an owner
-- chose otherwise. A shorter time counts only after seven days, in which everybody who reads the chat is told of it and an
-- owner can take it back.
--
-- Nothing here deletes by itself. Only app.purge_expired_chat does, for the worker. It takes no time from the caller but
-- reads what the workspace has chosen, and without that it does nothing.
--
-- A message goes with its thread, once the last reply that is not deleted is over. Its row is gone, so the positions of a
-- channel get gaps, and only there. The head tells of them:
--   expired_through: up to this position messages may be missing. What is unread there is counted by the rows, beyond it
--                    by the numbers of the head as before.
--   expired_before:  whatever has its last reply, or else itself, before this moment is gone. By this whoever holds
--                    messages knows which to let go, without a trace of each of them.
--   expired_seq:     the number of the last deletion, so that whoever reads on learns of it.

ALTER TABLE app.workspace_setting
  -- Null keeps without an end. Ten years are 3653 days.
  ADD COLUMN chat_days      integer CHECK (chat_days BETWEEN 30 AND 3653),
  -- A shorter time that was chosen and does not count yet.
  ADD COLUMN chat_next_days integer CHECK (chat_next_days BETWEEN 30 AND 3653),
  ADD COLUMN chat_next_from timestamptz,
  ADD CONSTRAINT workspace_setting_chat_next_check
    CHECK ((chat_next_days IS NULL) = (chat_next_from IS NULL) AND (chat_next_days < chat_days) IS NOT FALSE);

ALTER TABLE app.chat_head
  ADD COLUMN expired_through bigint NOT NULL DEFAULT 0,
  ADD COLUMN expired_before  timestamptz,
  ADD COLUMN expired_seq     bigint NOT NULL DEFAULT 0;

-- The threads whose last reply is over, and those that have lost all of them.
CREATE INDEX chat_thread_last_reply_idx ON app.chat_thread (channel_id, last_reply_at);

-- What is older is over at that moment. Null keeps everything: no comparison with it is true. By whole days, so that there
-- is something to delete only once a day.
CREATE FUNCTION app.chat_cutoff(days integer, moment timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT date_trunc('day', moment, 'UTC') - make_interval(hours => days * 24)
$$;
REVOKE EXECUTE ON FUNCTION app.chat_cutoff(integer, timestamptz) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- the setting

-- As it was chosen, also while that does not count yet.
CREATE FUNCTION app.audit_chat_state(its app.workspace_setting) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN its.chat_next_days IS NULL THEN jsonb_build_object('chatDays', its.chat_days)
              ELSE jsonb_build_object('chatDays', its.chat_next_days, 'chatDaysFrom',
                     to_char(its.chat_next_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END
$$;
CREATE FUNCTION app.audit_chat_days() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  old_row CONSTANT app.workspace_setting := OLD;
  new_row CONSTANT app.workspace_setting := NEW;
  before  CONSTANT jsonb := app.audit_chat_state(old_row);
  after   CONSTANT jsonb := app.audit_chat_state(new_row);
BEGIN
  -- That it counts from now on is no change of anybody.
  IF app.acting_account() IS NOT NULL AND before <> after THEN
    PERFORM app.write_audit('settings', 'workspace', false, NULL, app.audit_workspace(NEW.workspace_id), before, after);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.audit_chat_state(app.workspace_setting), app.audit_chat_days() FROM PUBLIC;
CREATE TRIGGER workspace_setting_audit_chat AFTER UPDATE OF chat_days, chat_next_days, chat_next_from
  ON app.workspace_setting
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_chat_days();

-- Changes how long messages stay, null for without an end. A longer time counts at once and takes back a shorter one that
-- does not count yet. confirmed is the number of messages that somebody agreed to lose, null when nobody was asked. It is
-- of the whole workspace, as nobody may learn how much there is in a private channel or a direct conversation. Only an
-- owner in person with a confirmed second factor, never for a token.
CREATE FUNCTION app.change_chat_days(ws uuid, wanted integer, expected integer, confirmed integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  starts    CONSTANT timestamptz := now() + interval '7 days';
  -- What will be over then, and what would be anyway.
  last_kept CONSTANT timestamptz := app.chat_cutoff(wanted, starts);
  anyway    timestamptz;
  stored    app.workspace_setting;
  lost      bigint;
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'places.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an owner of the workspace decides how long messages are kept'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whoever deletes holds it too, so nothing more goes once a longer time is stored.
  SELECT * INTO stored FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  IF stored.chat_next_days IS NOT NULL AND wanted = stored.chat_next_days THEN
    -- Chosen already.
    NULL;
  ELSIF wanted IS NOT NULL AND (stored.chat_days IS NULL OR wanted < stored.chat_days) THEN
    anyway := app.chat_cutoff(stored.chat_days, starts);
    lost := (
      SELECT COALESCE(sum((m.deleted_at IS NULL)::integer + COALESCE(t.replies, 0)), 0)
        FROM app.chat_channel c
        JOIN app.chat_message m ON m.channel_id = c.id AND m.thread_id IS NULL AND m.created_at < last_kept
        LEFT JOIN app.chat_thread t ON t.id = m.id
       WHERE c.workspace_id = ws AND COALESCE(t.last_reply_at, m.created_at) < last_kept
         AND (anyway IS NULL OR COALESCE(t.last_reply_at, m.created_at) >= anyway));
    IF confirmed IS DISTINCT FROM lost THEN
      RETURN jsonb_build_object('status', 'confirmation_required', 'messages', lost);
    END IF;
    -- Always the whole seven days, whatever was to begin before.
    UPDATE app.workspace_setting s SET chat_next_days = wanted, chat_next_from = starts WHERE s.workspace_id = ws;
  ELSIF stored.chat_next_days IS NOT NULL OR wanted IS DISTINCT FROM stored.chat_days THEN
    UPDATE app.workspace_setting s SET chat_days = wanted, chat_next_days = NULL, chat_next_from = NULL
     WHERE s.workspace_id = ws;
  END IF;
  RETURN jsonb_build_object('status', 'changed',
    'changed', (SELECT s.version <> stored.version FROM app.workspace_setting s WHERE s.workspace_id = ws));
END;
$$;

-- For the worker: lets a shorter time count whose seven days are over, of one workspace, and returns whether there may be
-- more. One that is long over although the worker looks every hour begins anew: none ran, or this is a backup from before
-- somebody took it back.
CREATE FUNCTION app.begin_chat_days() RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  due app.workspace_setting;
  now_version integer;
BEGIN
  PERFORM app.only_for_worker();
  SELECT s.* INTO due FROM app.workspace_setting s
   WHERE s.chat_next_from <= now()
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = s.workspace_id)
   ORDER BY s.workspace_id LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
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

-- ------------------------------------------------------------------------------------- the deletion

-- Whether the messages of the channel can go by their time: not while it is deleted for good itself, or with its place or
-- workspace, and not while its workspace is in the trash. Internal.
CREATE FUNCTION app.is_chat_kept_up(channel app.chat_channel) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT channel.purge_started_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = channel.workspace_id)
     AND NOT EXISTS (SELECT 1 FROM app.trashed_place x
                      WHERE x.place_id = channel.place_id AND x.purge_started_at IS NOT NULL)
$$;
REVOKE EXECUTE ON FUNCTION app.is_chat_kept_up(app.chat_channel) FROM PUBLIC;

-- For the worker: the channels and direct conversations with messages that are over. The creation of the messages grows with
-- their position, so the first one beyond the gaps tells for all of them.
CREATE FUNCTION app.expired_chats() RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  RETURN QUERY
    SELECT c.id
      FROM app.workspace_setting s
     CROSS JOIN LATERAL (SELECT app.chat_cutoff(s.chat_days, now()) AS cutoff) k
      JOIN app.chat_channel c ON c.workspace_id = s.workspace_id
      JOIN app.chat_head h ON h.channel_id = c.id
     WHERE s.chat_days IS NOT NULL AND app.is_chat_kept_up(c)
       AND ((SELECT m.created_at FROM app.chat_message m
              WHERE m.channel_id = c.id AND m.position > h.expired_through ORDER BY m.position LIMIT 1) < k.cutoff
         OR EXISTS (SELECT 1 FROM app.chat_thread t WHERE t.channel_id = c.id AND t.last_reply_at < k.cutoff)
         OR EXISTS (SELECT 1 FROM app.chat_thread t JOIN app.chat_message m ON m.id = t.id
                     WHERE t.channel_id = c.id AND t.last_reply_at IS NULL
                       AND m.position <= h.expired_through AND m.created_at < k.cutoff));
END;
$$;

-- For the worker: deletes messages of a channel that are over, with their threads and the files that belong to the chat
-- alone, and returns whether there may be more. Each step is complete by itself: up to one moment everything is gone, and
-- after it nothing. So it can stop after every one, and whoever reads in between sees no half of a thread.
--
-- It holds the setting, the channel and the head, in this order. By the setting an owner who takes the time back is
-- answered only once nothing more goes. By the channel nobody makes a task from what goes. By the head nobody writes, as
-- for every message: whoever replied before keeps the thread, whoever comes after finds none. So a step has to be short:
-- most is about how many messages it takes, a file counts for five. A thread goes as a whole.
-- shortcut: a thread with many thousand replies holds up the channel for its whole deletion, split it once there are such.
CREATE FUNCTION app.purge_expired_chat(channel uuid, most integer) RETURNS boolean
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

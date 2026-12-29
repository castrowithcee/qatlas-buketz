-- Threads and reactions. A thread hangs on a message of a channel and has one level. Its replies are messages without a
-- place in the channel: they have one in their thread. Everything that happens takes its number from the sequence of
-- the channel, and a message that gets a reply or a reaction takes a new one as well, so whoever reads on by the
-- number learns of it.
--
-- Whoever writes holds the head of the channel until the commit, as for a message, and only then touches a thread or a
-- reaction. Marking a thread as read changes nothing but the own row and holds nothing else.
--
-- app.purge_chat_channel and app.purge_workspace need not know the new tables: they go with their messages.

-- A row without a reply is as good as none.
CREATE TABLE app.chat_thread (
  -- The message of the channel that it hangs on.
  id            uuid        PRIMARY KEY REFERENCES app.chat_message (id) ON DELETE CASCADE,
  -- That of the message, for the policy.
  channel_id    uuid        NOT NULL,
  last_position bigint      NOT NULL DEFAULT 0,
  -- Those that are not deleted, and the time of the last of them.
  replies       bigint      NOT NULL DEFAULT 0,
  last_reply_at timestamptz,
  CHECK ((replies = 0) = (last_reply_at IS NULL))
-- With room on its page a row changes in place.
) WITH (fillfactor = 80);

ALTER TABLE app.chat_message
  ALTER COLUMN position DROP NOT NULL,
  ADD COLUMN thread_id       uuid REFERENCES app.chat_thread (id) ON DELETE CASCADE,
  ADD COLUMN thread_position bigint,
  -- Counts everything that happened to the message, not only to its text as the version does.
  ADD COLUMN revision        integer     NOT NULL DEFAULT 1,
  -- When it got its number.
  ADD COLUMN changed_at      timestamptz NOT NULL DEFAULT clock_timestamp();
UPDATE app.chat_message m SET revision = m.version, changed_at = GREATEST(m.created_at, m.edited_at, m.deleted_at);
ALTER TABLE app.chat_message
  ADD CHECK ((position IS NULL) = (thread_id IS NOT NULL)),
  ADD CHECK ((thread_position IS NULL) = (thread_id IS NULL));
CREATE UNIQUE INDEX chat_message_thread_idx ON app.chat_message (thread_id, thread_position)
  WHERE thread_id IS NOT NULL;
-- What does not count as unread, as for the channel.
CREATE INDEX chat_message_thread_deleted_idx ON app.chat_message (thread_id, thread_position)
  WHERE thread_id IS NOT NULL AND deleted_at IS NOT NULL;
CREATE INDEX chat_message_thread_own_idx ON app.chat_message (created_by, thread_id, thread_position)
  WHERE thread_id IS NOT NULL AND deleted_at IS NULL;

-- Who takes part: whoever wrote the message or a reply. Whoever else shall take part only needs a row here. It stays
-- after leaving the channel, but counts only for those who are in it.
CREATE TABLE app.chat_thread_member (
  thread_id     uuid        NOT NULL REFERENCES app.chat_thread (id) ON DELETE CASCADE,
  user_id       uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  channel_id    uuid        NOT NULL,
  read_position bigint      NOT NULL DEFAULT 0,
  -- Null until it marked something as read.
  read_at       timestamptz,
  joined_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (thread_id, user_id)
);
CREATE INDEX chat_thread_member_account_idx ON app.chat_thread_member (user_id, read_at);

CREATE TABLE app.chat_reaction (
  message_id uuid             NOT NULL REFERENCES app.chat_message (id) ON DELETE CASCADE,
  -- Checked before to be a single emoji. By its bytes, as a locale takes some for alike.
  emoji      text COLLATE "C" NOT NULL CHECK (octet_length(emoji) BETWEEN 1 AND 64),
  user_id    uuid             NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  channel_id uuid             NOT NULL,
  created_at timestamptz      NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (message_id, emoji, user_id)
);
CREATE INDEX chat_reaction_account_idx ON app.chat_reaction (user_id);

ALTER TABLE app.chat_thread ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.chat_thread_member ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.chat_reaction ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_thread_select ON app.chat_thread FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
CREATE POLICY chat_thread_member_select ON app.chat_thread_member FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
CREATE POLICY chat_reaction_select ON app.chat_reaction FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
-- Only the functions below write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_thread, app.chat_thread_member, app.chat_reaction FROM buketz_app;

CREATE FUNCTION app.count_chat_revision() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.revision := OLD.revision + 1;
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER chat_message_revision BEFORE UPDATE ON app.chat_message
  FOR EACH ROW WHEN (OLD.seq <> NEW.seq) EXECUTE FUNCTION app.count_chat_revision();

-- Gives a message the next number of its channel, whose head the caller holds.
CREATE FUNCTION app.renumber_chat_message(message uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH head AS (
    UPDATE app.chat_head h SET last_seq = h.last_seq + 1
      FROM app.chat_message m WHERE m.id = message AND h.channel_id = m.channel_id
    RETURNING h.last_seq
  )
  UPDATE app.chat_message m SET seq = head.last_seq FROM head WHERE m.id = message
$$;
REVOKE EXECUTE ON FUNCTION app.renumber_chat_message(uuid) FROM PUBLIC;

-- As app.write_chat_message, but as a reply to a message of a channel, which may be deleted. A reply has none.
CREATE FUNCTION app.write_chat_reply(message uuid, thread uuid, written text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  first_one app.chat_message;
  place     bigint;
BEGIN
  SELECT m.* INTO first_one FROM app.chat_message m WHERE m.id = thread;
  IF written IS NULL OR first_one.thread_id IS NOT NULL OR app.hold_chat_channel(first_one.channel_id) <> 'open' THEN
    RAISE EXCEPTION 'may not write in the thread' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO app.chat_thread (id, channel_id) VALUES (thread, first_one.channel_id) ON CONFLICT (id) DO NOTHING;
  INSERT INTO app.chat_message (id, channel_id, thread_id, thread_position, seq, created_by, body)
    SELECT message, t.channel_id, t.id, t.last_position + 1, h.last_seq + 1, app.acting_account(), written
      FROM app.chat_thread t JOIN app.chat_head h ON h.channel_id = t.channel_id WHERE t.id = thread
    ON CONFLICT (id) DO NOTHING
    RETURNING thread_position INTO place;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE app.chat_head h SET last_seq = h.last_seq + 1 WHERE h.channel_id = first_one.channel_id;
  UPDATE app.chat_thread t SET last_position = place, replies = t.replies + 1, last_reply_at = r.created_at
    FROM app.chat_message r WHERE t.id = thread AND r.id = message;
  PERFORM app.renumber_chat_message(thread);
  -- Whoever begins to take part by writing has read what is there.
  INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
    SELECT thread, first_one.created_by, first_one.channel_id,
           CASE WHEN first_one.created_by = app.acting_account() THEN place ELSE 0 END
     WHERE first_one.created_by IS NOT NULL
    ON CONFLICT DO NOTHING;
  INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
    VALUES (thread, app.acting_account(), first_one.channel_id, place)
    ON CONFLICT DO NOTHING;
  RETURN true;
END;
$$;

-- As before. What is deleted loses its reactions, and a deleted reply no longer counts in its thread.
CREATE OR REPLACE FUNCTION app.change_chat_message(message uuid, written text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  channel   CONSTANT uuid := (SELECT m.channel_id FROM app.chat_message m WHERE m.id = message);
  of_thread uuid;
BEGIN
  IF app.hold_chat_channel(channel) = 'open' THEN
    UPDATE app.chat_message m
       SET body = written, seq = h.last_seq + 1,
           edited_at = CASE WHEN written IS NULL THEN m.edited_at ELSE clock_timestamp() END,
           deleted_at = CASE WHEN written IS NULL THEN clock_timestamp() END
      FROM app.chat_head h
     WHERE m.id = message AND h.channel_id = m.channel_id AND m.deleted_at IS NULL
       AND (m.created_by = app.acting_account() OR (written IS NULL AND app.manages_chat_channel(channel)))
    RETURNING m.thread_id INTO of_thread;
    IF FOUND THEN
      UPDATE app.chat_head h SET last_seq = h.last_seq + 1 WHERE h.channel_id = channel;
      IF written IS NULL THEN
        DELETE FROM app.chat_reaction r WHERE r.message_id = message;
        IF of_thread IS NOT NULL THEN
          UPDATE app.chat_thread t
             SET replies = t.replies - 1,
                 last_reply_at = (SELECT r.created_at FROM app.chat_message r
                                   WHERE r.thread_id = of_thread AND r.deleted_at IS NULL
                                   ORDER BY r.thread_position DESC LIMIT 1)
           WHERE t.id = of_thread;
          PERFORM app.renumber_chat_message(of_thread);
        END IF;
      END IF;
      RETURN;
    END IF;
  END IF;
  RAISE EXCEPTION 'may not change the message' USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- Sets or takes back the reaction of the acting account. The emoji is checked before. Nothing happens when it is so
-- already, or to a deleted message.
CREATE FUNCTION app.set_chat_reaction(message uuid, sign text, wanted boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.hold_chat_channel((SELECT m.channel_id FROM app.chat_message m WHERE m.id = message)) <> 'open' THEN
    RAISE EXCEPTION 'may not react to the message' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF wanted THEN
    INSERT INTO app.chat_reaction (message_id, emoji, user_id, channel_id)
      SELECT m.id, sign, app.acting_account(), m.channel_id
        FROM app.chat_message m WHERE m.id = message AND m.deleted_at IS NULL
      ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM app.chat_reaction r
     WHERE r.message_id = message AND r.emoji = sign AND r.user_id = app.acting_account();
  END IF;
  IF FOUND THEN
    PERFORM app.renumber_chat_message(message);
  END IF;
END;
$$;

-- Marks what the acting account has read in a thread it takes part in, never back and never beyond the end.
CREATE FUNCTION app.read_chat_thread(thread uuid, through bigint) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_thread_member m SET read_position = LEAST(through, t.last_position), read_at = clock_timestamp()
    FROM app.chat_thread t
   WHERE t.id = thread AND m.thread_id = thread AND m.user_id = app.acting_account()
     AND t.channel_id IN (SELECT app.readable_chat_channels()) AND m.read_position < LEAST(through, t.last_position)
$$;

-- Whoever comes back into a channel has read its threads, as it has the channel.
CREATE FUNCTION app.begin_chat_threads() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.chat_thread_member m SET read_position = t.last_position
    FROM app.chat_thread t
   WHERE m.user_id = NEW.user_id AND m.channel_id = NEW.channel_id AND t.id = m.thread_id
     AND m.read_position < t.last_position;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.begin_chat_threads() FROM PUBLIC;
CREATE TRIGGER chat_channel_member_threads AFTER INSERT ON app.chat_channel_member
  FOR EACH ROW EXECUTE FUNCTION app.begin_chat_threads();

-- As for a channel, see app.notify_chat_reads, and the thread after it.
CREATE FUNCTION app.notify_chat_thread_reads() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_chat_reads', NEW.user_id || ' ' || NEW.channel_id || ' ' || NEW.thread_id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_thread_member_read_notify AFTER UPDATE OF read_position ON app.chat_thread_member
  FOR EACH ROW WHEN (OLD.read_position <> NEW.read_position) EXECUTE FUNCTION app.notify_chat_thread_reads();

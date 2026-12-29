-- What messages and replies name: tasks, pages, files, bases and boards, and the people they mention. Both follow from
-- the text, which only the application can read, and are written with it. A message can also have the task that was made
-- from it.
--
-- A target has no foreign key: it is only looked at for whoever reads, so that one that is hidden, in the trash, gone or
-- was never there makes no difference, not even for whoever writes.
--
-- Whoever makes a task from a message holds the channel, then what a new task takes, then the head of the channel and
-- the sequence of changes last. That is the order of whatever closes a channel, and nobody who writes waits for the
-- task.
--
-- app.purge_chat_channel and app.purge_workspace need not know the new tables: they go with their messages.

CREATE TABLE app.chat_message_link (
  message_id  uuid     NOT NULL REFERENCES app.chat_message (id) ON DELETE CASCADE,
  kind        text     NOT NULL CHECK (kind IN ('page', 'task', 'file', 'base', 'board')),
  target_id   uuid     NOT NULL,
  -- That of the message, for the policy.
  channel_id  uuid     NOT NULL,
  -- In the order of the text.
  place       smallint NOT NULL,
  -- Only named by something like WEB-12, which stays text for whoever does not see the task.
  by_short_id boolean  NOT NULL,
  PRIMARY KEY (message_id, kind, target_id)
);
CREATE INDEX chat_message_link_target_idx ON app.chat_message_link (target_id, kind);

-- Those who may read the channel and are mentioned. Whoever tells them of it finds them here without the text.
CREATE TABLE app.chat_message_mention (
  message_id uuid NOT NULL REFERENCES app.chat_message (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  channel_id uuid NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX chat_message_mention_account_idx ON app.chat_message_mention (user_id);

-- The task that was made from the message. Another one may take its place once it is in the trash.
ALTER TABLE app.chat_message ADD COLUMN task_id uuid;
CREATE INDEX chat_message_task_idx ON app.chat_message (task_id) WHERE task_id IS NOT NULL;

ALTER TABLE app.chat_message_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.chat_message_mention ENABLE ROW LEVEL SECURITY;
-- The subselect is subject to the policies of the tasks.
CREATE POLICY chat_message_link_select ON app.chat_message_link FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels())
    AND (NOT by_short_id OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_id AND t.deleted_at IS NULL)));
CREATE POLICY chat_message_mention_select ON app.chat_message_mention FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
-- Only the functions below write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_message_link, app.chat_message_mention FROM buketz_app;

-- Whom the acting account can mention in a channel: whoever may read it and can sign in. A guest only learns of those
-- who are in it, which in the channel of a place is whoever sees the place.
CREATE FUNCTION app.mentionable_in_chat(channel uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id
    FROM app.chat_channel c
   CROSS JOIN LATERAL unnest(app.chat_channel_readers(c.id)) r (id)
    JOIN app.auth_user u ON u.id = r.id AND u.locked_at IS NULL
   WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
     AND (c.place_id IS NOT NULL OR app.is_full_member(c.workspace_id, app.acting_account())
       OR EXISTS (SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = c.id AND m.user_id = u.id))
$$;

-- Replaces what an own message or reply names and whom it mentions, after its text was written. Whoever may not be
-- mentioned is left out. Whoever is mentioned for the first time takes part in the thread, where everything from the
-- message on is unread.
CREATE FUNCTION app.set_chat_links(message uuid, kinds text[], targets uuid[], short boolean[], mentioned uuid[])
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  channel CONSTANT uuid := (SELECT m.channel_id FROM app.chat_message m WHERE m.id = message);
  written app.chat_message;
  people  uuid[];
  added   uuid[];
BEGIN
  IF app.hold_chat_channel(channel) = 'open' THEN
    SELECT m.* INTO written FROM app.chat_message m
     WHERE m.id = message AND m.deleted_at IS NULL AND m.created_by = app.acting_account();
  END IF;
  IF written.id IS NULL THEN
    RAISE EXCEPTION 'may not change the message' USING ERRCODE = 'insufficient_privilege';
  END IF;

  DELETE FROM app.chat_message_link l WHERE l.message_id = message;
  INSERT INTO app.chat_message_link (message_id, kind, target_id, channel_id, place, by_short_id)
    SELECT message, n.kind, n.target, channel, n.place, n.is_short
      FROM unnest(kinds, targets, short) WITH ORDINALITY n (kind, target, is_short, place);

  -- Held, so that nobody deletes the account meanwhile.
  people := ARRAY(
    SELECT u.id FROM app.auth_user u
     WHERE u.id = ANY (mentioned) AND u.id <> written.created_by AND u.id IN (SELECT app.mentionable_in_chat(channel))
     ORDER BY u.id FOR KEY SHARE);
  DELETE FROM app.chat_message_mention x WHERE x.message_id = message AND x.user_id <> ALL (people);
  WITH fresh AS (
    INSERT INTO app.chat_message_mention (message_id, user_id, channel_id)
      SELECT message, p.id, channel FROM unnest(people) p (id)
      ON CONFLICT DO NOTHING
      RETURNING user_id
  )
  SELECT array_agg(f.user_id) INTO added FROM fresh f;
  IF added IS NULL THEN
    RETURN;
  END IF;

  IF written.thread_id IS NULL THEN
    INSERT INTO app.chat_thread (id, channel_id) VALUES (message, channel) ON CONFLICT (id) DO NOTHING;
    -- As with the first reply, and ahead of the others.
    INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id) VALUES (message, written.created_by, channel)
      ON CONFLICT DO NOTHING;
  END IF;
  INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
    SELECT COALESCE(written.thread_id, message), a.id, channel, COALESCE(written.thread_position, 1) - 1
      FROM unnest(added) a (id)
    ON CONFLICT DO NOTHING;
END;
$$;

-- As before. What is deleted also loses what it named, whom it mentioned and the task that was made from it.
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
           deleted_at = CASE WHEN written IS NULL THEN clock_timestamp() END,
           task_id = CASE WHEN written IS NOT NULL THEN m.task_id END
      FROM app.chat_head h
     WHERE m.id = message AND h.channel_id = m.channel_id AND m.deleted_at IS NULL
       AND (m.created_by = app.acting_account() OR (written IS NULL AND app.manages_chat_channel(channel)))
    RETURNING m.thread_id INTO of_thread;
    IF FOUND THEN
      UPDATE app.chat_head h SET last_seq = h.last_seq + 1 WHERE h.channel_id = channel;
      IF written IS NULL THEN
        DELETE FROM app.chat_reaction r WHERE r.message_id = message;
        DELETE FROM app.chat_message_link l WHERE l.message_id = message;
        DELETE FROM app.chat_message_mention x WHERE x.message_id = message;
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

-- The task that was made from a message the acting account may read, also one that it does not see. Null without one and
-- once that is in the trash.
CREATE FUNCTION app.task_of_chat_message(message uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id FROM app.chat_message m JOIN app.task t ON t.id = m.task_id AND t.deleted_at IS NULL
   WHERE m.id = message AND m.channel_id IN (SELECT app.readable_chat_channels())
$$;

-- Gives a message or reply, whoever wrote it, the task that the acting account has just made from it. Its text, version
-- and time of the last edit stay. Refused when it has one already.
CREATE FUNCTION app.link_chat_task(message uuid, made uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.hold_chat_channel((SELECT m.channel_id FROM app.chat_message m WHERE m.id = message)) = 'open' THEN
    UPDATE app.chat_message m SET task_id = made
      FROM app.chat_channel c, app.task t
     WHERE m.id = message AND m.deleted_at IS NULL AND c.id = m.channel_id
       AND t.id = made AND t.workspace_id = c.workspace_id AND t.deleted_at IS NULL
       AND t.created_by = app.acting_account()
       AND NOT EXISTS (SELECT 1 FROM app.task o WHERE o.id = m.task_id AND o.deleted_at IS NULL);
    IF FOUND THEN
      PERFORM app.renumber_chat_message(message);
      RETURN;
    END IF;
  END IF;
  RAISE EXCEPTION 'may not add a task to the message' USING ERRCODE = 'insufficient_privilege';
END;
$$;

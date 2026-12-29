-- Direct conversations: a channel between exactly two people of a workspace, at most one for each pair. Nobody else reads
-- it, whatever they may do in the workspace or the instance, and nothing tells that it exists. It has no name, nobody
-- manages, joins or leaves it, and it is neither archived nor deleted.
--
-- Both stay in it whatever becomes of them: who has left the workspace reads nothing there, and has everything again after
-- coming back. Whether somebody may write is asked each time, see app.direct_chat_people. Once both accounts are deleted,
-- the worker removes it.
--
-- Until the first message it is there only for whoever has opened it.

ALTER TABLE app.chat_channel
  ALTER COLUMN name DROP NOT NULL,
  DROP CONSTRAINT chat_channel_kind_check,
  ADD CONSTRAINT chat_channel_kind_check CHECK (kind IN ('open', 'private', 'place', 'direct')),
  -- So no operation of the other kinds can do anything to it.
  ADD CONSTRAINT chat_channel_direct_check CHECK (CASE WHEN kind = 'direct'
    THEN name IS NULL AND description = '' AND created_by IS NULL AND NOT is_general AND archived_at IS NULL
      AND deleted_at IS NULL
    ELSE name IS NOT NULL END);

-- One row for each of the two.
CREATE TABLE app.chat_direct_member (
  channel_id     uuid    NOT NULL,
  workspace_id   uuid    NOT NULL,
  -- Not the membership in the workspace, which may end before the conversation.
  user_id        uuid    NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  other_id       uuid    NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  -- It has opened the conversation, or somebody has written in it. Before that it does not learn of it.
  shown          boolean NOT NULL DEFAULT false,
  read_position  bigint  NOT NULL DEFAULT 0,
  -- Hidden from its list as long as this is the last message.
  hidden_through bigint,
  PRIMARY KEY (channel_id, user_id),
  -- As there is a row for each direction, this keeps a second conversation of the pair out.
  UNIQUE (user_id, workspace_id, other_id),
  FOREIGN KEY (channel_id, workspace_id) REFERENCES app.chat_channel (id, workspace_id) ON DELETE CASCADE,
  CHECK (user_id <> other_id)
) WITH (fillfactor = 80);
CREATE INDEX chat_direct_member_other_idx ON app.chat_direct_member (other_id);

-- ------------------------------------------------------------------------------------- rights

-- Whom the acting account can write to in the workspace, and so whom it can find for that: everybody but itself, locked
-- accounts and agents. With a guest on either side only those who have a place or a channel in common right now, by being
-- in the channel. A direct conversation is none. Without a second argument all of them, otherwise only these.
CREATE FUNCTION app.direct_chat_people(ws uuid, among uuid[] DEFAULT NULL) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 100
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH people AS MATERIALIZED (
    SELECT wm.user_id, EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id) AS is_full
      FROM app.workspace_member wm
      -- The account of an agent has 'agent:' and its id in place of an address, which no person can have.
      JOIN app.auth_user u ON u.id = wm.user_id AND u.locked_at IS NULL AND u.email !~ '^agent:'
     WHERE wm.workspace_id = ws AND app.acting_token() IS NULL AND app.is_workspace_member(ws)
       AND (among IS NULL OR wm.user_id = ANY (among) OR wm.user_id = app.acting_account())
  ), pair AS (
    SELECT o.user_id, me.is_full AND o.is_full AS is_free
      FROM people me JOIN people o ON o.user_id <> me.user_id
     WHERE me.user_id = app.acting_account()
  ), own_place AS MATERIALIZED (
    SELECT a.place_id FROM app.account_places(app.acting_account(), 'project.view') a
     WHERE a.workspace_id = ws AND EXISTS (SELECT 1 FROM pair p WHERE NOT p.is_free)
  ), own_channel AS MATERIALIZED (
    SELECT m.channel_id
      FROM app.chat_channel_member m JOIN app.chat_channel c ON c.id = m.channel_id AND c.deleted_at IS NULL
     WHERE m.user_id = app.acting_account() AND m.workspace_id = ws
  )
  SELECT p.user_id FROM pair p
   WHERE CASE WHEN p.is_free THEN true
         ELSE EXISTS (SELECT 1 FROM app.chat_channel_member m
                       WHERE m.user_id = p.user_id AND m.workspace_id = ws
                         AND m.channel_id IN (SELECT o.channel_id FROM own_channel o))
           OR EXISTS (SELECT 1 FROM app.account_places(p.user_id, 'project.view') a
                       WHERE a.place_id IN (SELECT o.place_id FROM own_place o)) END
$$;

-- As before, and the direct conversations of the account.
CREATE OR REPLACE FUNCTION app.readable_chat_channels() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 100
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH own AS MATERIALIZED (
    SELECT wm.workspace_id, wm.user_id,
           EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id) AS is_full
      FROM app.workspace_member wm
     WHERE wm.user_id = app.acting_account() AND app.acting_token() IS NULL
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = wm.workspace_id)
  )
  SELECT c.id FROM own JOIN app.chat_channel c ON c.workspace_id = own.workspace_id
   WHERE own.is_full AND c.kind = 'open' AND c.deleted_at IS NULL
  UNION ALL
  SELECT c.id
    FROM own
    JOIN app.chat_channel_member m ON m.user_id = own.user_id AND m.workspace_id = own.workspace_id
    JOIN app.chat_channel c ON c.id = m.channel_id AND c.deleted_at IS NULL
   WHERE (own.is_full AND c.kind = 'private') OR (NOT own.is_full AND m.invited)
  UNION ALL
  SELECT c.id FROM app.chat_channel c
   WHERE c.disabled_at IS NULL AND app.acting_token() IS NULL
     AND c.place_id IN (SELECT app.places_with_permission('project.view'))
  UNION ALL
  SELECT m.channel_id
    FROM own JOIN app.chat_direct_member m ON m.user_id = own.user_id AND m.workspace_id = own.workspace_id
   WHERE m.shown
$$;

-- As before, and the direct conversations with whom the account can write to.
CREATE OR REPLACE FUNCTION app.writable_chat_channels() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 100
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.id
    FROM app.chat_channel_member m JOIN app.chat_channel c ON c.id = m.channel_id AND c.archived_at IS NULL
   WHERE m.user_id = app.acting_account() AND c.id IN (SELECT app.readable_chat_channels())
  UNION ALL
  SELECT c.id FROM app.chat_channel c
   WHERE c.disabled_at IS NULL AND app.acting_token() IS NULL AND NOT app.is_place_archived(c.place_id)
     AND c.place_id IN (SELECT app.places_with_permission('project.comment'))
  UNION ALL
  SELECT m.channel_id
    FROM (SELECT x.workspace_id, array_agg(x.other_id) AS others
            FROM app.chat_direct_member x WHERE x.user_id = app.acting_account() AND x.shown GROUP BY x.workspace_id) w
   CROSS JOIN LATERAL app.direct_chat_people(w.workspace_id, w.others) p (id)
    JOIN app.chat_direct_member m
      ON m.user_id = app.acting_account() AND m.workspace_id = w.workspace_id AND m.other_id = p.id AND m.shown
$$;

-- As before, and the two of a direct conversation, as far as they are in the workspace and know of it.
CREATE OR REPLACE FUNCTION app.chat_channel_readers(channel uuid) RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(array_agg(r.user_id ORDER BY r.user_id), '{}')
    FROM (SELECT p.user_id
            FROM (SELECT wm.user_id, c.kind, m.user_id IS NOT NULL AS is_in, m.invited,
                         EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id) AS is_full
                    FROM app.chat_channel c
                    JOIN app.workspace_member wm ON wm.workspace_id = c.workspace_id
                    LEFT JOIN app.chat_channel_member m ON m.channel_id = c.id AND m.user_id = wm.user_id
                   WHERE c.id = channel) p
           WHERE (p.kind = 'open' AND p.is_full) OR (p.is_in AND (p.is_full OR p.invited))
          UNION ALL
          SELECT a.id FROM app.chat_channel c CROSS JOIN LATERAL app.accounts_with_permission(c.place_id, 'project.view') a (id)
           WHERE c.id = channel AND c.place_id IS NOT NULL
          UNION ALL
          SELECT m.user_id
            FROM app.chat_direct_member m
            JOIN app.workspace_member wm ON wm.workspace_id = m.workspace_id AND wm.user_id = m.user_id
           WHERE m.channel_id = channel AND m.shown) r
$$;

-- As before, and the two of a direct conversation, also for a guest.
CREATE OR REPLACE FUNCTION app.mentionable_in_chat(channel uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id
    FROM app.chat_channel c
   CROSS JOIN LATERAL unnest(app.chat_channel_readers(c.id)) r (id)
    JOIN app.auth_user u ON u.id = r.id AND u.locked_at IS NULL
   WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
     AND (c.place_id IS NOT NULL OR c.kind = 'direct' OR app.is_full_member(c.workspace_id, app.acting_account())
       OR EXISTS (SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = c.id AND m.user_id = u.id))
$$;

ALTER TABLE app.chat_direct_member ENABLE ROW LEVEL SECURITY;
-- Only the own row: how far the other one has read and what it hides is nobody's business.
CREATE POLICY chat_direct_member_select ON app.chat_direct_member FOR SELECT
  USING (user_id = (SELECT app.acting_account()) AND channel_id IN (SELECT app.readable_chat_channels()));
-- Only the functions below write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_direct_member FROM buketz_app;

-- As before, and the direct conversations of the acting account.
CREATE OR REPLACE VIEW app.own_chat_channel WITH (security_invoker = true) AS
  SELECT m.channel_id, m.workspace_id, m.user_id, m.manages, m.read_position, m.joined_at, false AS hidden
    FROM app.chat_channel_member m WHERE m.user_id = app.acting_account()
  UNION ALL
  SELECT c.id, c.workspace_id, app.acting_account(), false, COALESCE(s.read_position, 0), NULL::timestamptz,
         COALESCE(s.hidden, false)
    FROM app.chat_channel c
    LEFT JOIN app.chat_place_state s ON s.channel_id = c.id AND s.user_id = app.acting_account()
   WHERE c.place_id IS NOT NULL
  UNION ALL
  SELECT m.channel_id, m.workspace_id, m.user_id, false, m.read_position, NULL::timestamptz,
         COALESCE(h.last_position <= m.hidden_through, false)
    FROM app.chat_direct_member m JOIN app.chat_head h ON h.channel_id = m.channel_id
   WHERE m.user_id = app.acting_account();

-- ------------------------------------------------------------------------------------- opening

-- Lets the account know of a direct conversation from now on. Holds the sequence of changes, so it comes last. Internal.
CREATE FUNCTION app.show_direct_chat(channel uuid, account uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH told AS (
    UPDATE app.chat_direct_member m SET shown = true
     WHERE m.channel_id = channel AND m.user_id = account AND NOT m.shown
    RETURNING m.workspace_id
  )
  SELECT app.append_chat_access(t.workspace_id, 'access_gained', ARRAY[channel], ARRAY[account]) FROM told t
$$;
REVOKE EXECUTE ON FUNCTION app.show_direct_chat(uuid, uuid) FROM PUBLIC;

-- The direct conversation of the acting account with somebody, a new one when there is none. Null when it can neither
-- write to that person nor reads one with it already, whatever the reason. The answer does not tell whether the other one
-- has opened it before.
CREATE FUNCTION app.open_direct_chat(ws uuid, person uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me      CONSTANT uuid := app.acting_account();
  channel uuid;
BEGIN
  SELECT m.channel_id INTO channel FROM app.chat_direct_member m
   WHERE m.user_id = me AND m.workspace_id = ws AND m.other_id = person
     AND m.channel_id IN (SELECT app.readable_chat_channels());
  IF FOUND THEN
    RETURN channel;
  END IF;
  -- So that neither of them leaves the workspace meanwhile.
  PERFORM 1 FROM app.workspace_member wm
    WHERE wm.workspace_id = ws AND wm.user_id IN (me, person) ORDER BY wm.user_id FOR KEY SHARE;
  IF NOT EXISTS (SELECT 1 FROM app.direct_chat_people(ws, ARRAY[person])) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'direct-chat:' || ws || ' ' || LEAST(me, person) || ' ' || GREATEST(me, person), 0));
  -- A statement of its own sees what the other one did who held it before.
  SELECT m.channel_id INTO channel FROM app.chat_direct_member m
   WHERE m.user_id = me AND m.workspace_id = ws AND m.other_id = person;
  IF NOT FOUND THEN
    INSERT INTO app.chat_channel (workspace_id, kind) VALUES (ws, 'direct') RETURNING id INTO channel;
    INSERT INTO app.chat_direct_member (channel_id, workspace_id, user_id, other_id)
      VALUES (channel, ws, me, person), (channel, ws, person, me);
  END IF;
  PERFORM app.show_direct_chat(channel, me);
  RETURN channel;
END;
$$;

-- With the first message the other one learns of the conversation.
CREATE FUNCTION app.begin_direct_chat() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.show_direct_chat(m.channel_id, m.user_id)
     FROM app.chat_direct_member m WHERE m.channel_id = NEW.channel_id AND NOT m.shown;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.begin_direct_chat() FROM PUBLIC;
CREATE TRIGGER chat_head_first_message AFTER UPDATE OF last_position ON app.chat_head
  FOR EACH ROW WHEN (OLD.last_position = 0 AND NEW.last_position > 0) EXECUTE FUNCTION app.begin_direct_chat();

-- ------------------------------------------------------------------------------------- writing and reading

-- As before. In a direct conversation it holds the memberships of both in the workspace, so that whoever ends one waits,
-- and read_only tells that the account cannot write to the other one.
CREATE OR REPLACE FUNCTION app.hold_chat_channel(channel uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_in boolean;
BEGIN
  PERFORM 1 FROM app.chat_channel_member m
    WHERE m.channel_id = channel AND m.user_id = app.acting_account() AND app.acting_token() IS NULL FOR KEY SHARE;
  is_in := FOUND;
  PERFORM 1 FROM app.chat_direct_member m
    JOIN app.workspace_member wm ON wm.workspace_id = m.workspace_id AND wm.user_id IN (m.user_id, m.other_id)
    WHERE m.channel_id = channel AND m.user_id = app.acting_account() AND app.acting_token() IS NULL
    ORDER BY wm.user_id FOR KEY SHARE OF wm;
  IF is_in OR channel IN (SELECT app.writable_chat_channels()) THEN
    PERFORM 1 FROM app.chat_head h WHERE h.channel_id = channel FOR NO KEY UPDATE;
  END IF;
  -- A statement of its own sees what those did who held it before.
  RETURN COALESCE((
    SELECT CASE WHEN c.id IN (SELECT app.writable_chat_channels()) THEN 'open'
                WHEN c.kind IN ('open', 'private') AND NOT is_in THEN 'not_joined'
                WHEN c.archived_at IS NOT NULL OR app.is_place_archived(c.place_id) THEN 'archived'
                ELSE 'read_only' END
      FROM app.chat_channel c WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())), 'not_found');
END;
$$;

-- As before, also in a direct conversation.
CREATE OR REPLACE FUNCTION app.read_chat_channel(channel uuid, through bigint) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_channel_member m SET read_position = LEAST(through, h.last_position)
    FROM app.chat_head h
   WHERE h.channel_id = channel AND m.channel_id = channel AND m.user_id = app.acting_account()
     AND channel IN (SELECT app.readable_chat_channels()) AND m.read_position < LEAST(through, h.last_position);
  UPDATE app.chat_direct_member m SET read_position = LEAST(through, h.last_position)
    FROM app.chat_head h
   WHERE h.channel_id = channel AND m.channel_id = channel AND m.user_id = app.acting_account()
     AND channel IN (SELECT app.readable_chat_channels()) AND m.read_position < LEAST(through, h.last_position);
  -- Holds the membership, so that one that ends at this moment gives no row instead of an error.
  INSERT INTO app.chat_place_state AS s (channel_id, workspace_id, user_id, read_position)
    SELECT c.id, c.workspace_id, wm.user_id, LEAST(through, h.last_position)
      FROM app.chat_channel c
      JOIN app.chat_head h ON h.channel_id = c.id
      JOIN app.workspace_member wm ON wm.workspace_id = c.workspace_id AND wm.user_id = app.acting_account()
     WHERE c.id = channel AND c.place_id IS NOT NULL AND c.id IN (SELECT app.readable_chat_channels())
       FOR KEY SHARE OF wm
    ON CONFLICT (channel_id, user_id) DO UPDATE SET read_position = excluded.read_position
     WHERE s.read_position < excluded.read_position;
$$;

-- Takes a direct conversation out of the own list until the next message, or back into it.
CREATE FUNCTION app.hide_direct_chat(channel uuid, hide boolean) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_direct_member m SET hidden_through = CASE WHEN hide THEN h.last_position END
    FROM app.chat_head h
   WHERE h.channel_id = channel AND m.channel_id = channel AND m.user_id = app.acting_account()
     AND channel IN (SELECT app.readable_chat_channels())
$$;

-- The other devices of the account follow, as for app.chat_channel_member.
CREATE TRIGGER chat_direct_member_notify AFTER UPDATE ON app.chat_direct_member
  FOR EACH ROW WHEN ((OLD.read_position, OLD.hidden_through) IS DISTINCT FROM (NEW.read_position, NEW.hidden_through))
  EXECUTE FUNCTION app.notify_chat_reads();

-- ------------------------------------------------------------------------------------- what becomes of the two

-- As before, and their direct conversations.
CREATE OR REPLACE FUNCTION app.lock_chat_channels_of(accounts uuid[], ws uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.chat_channel c
    WHERE c.id IN (SELECT m.channel_id FROM app.chat_channel_member m
                    WHERE m.user_id = ANY (accounts) AND (ws IS NULL OR m.workspace_id = ws)
                   UNION ALL
                   SELECT m.channel_id FROM app.chat_direct_member m
                    WHERE m.user_id = ANY (accounts) AND (ws IS NULL OR m.workspace_id = ws))
    ORDER BY c.id FOR NO KEY UPDATE;
END;
$$;

-- Tells the direct conversations of the account in the workspace that who can write there may have changed. Nobody but
-- the two hears of it. Internal.
CREATE FUNCTION app.tell_direct_chats(ws uuid, account uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.append_changes(ws, NULL, 'chat_channel_member', 'upsert', ARRAY(
    SELECT m.channel_id FROM app.chat_direct_member m
     WHERE m.user_id = account AND m.workspace_id = ws ORDER BY m.channel_id), '{}')
$$;
REVOKE EXECUTE ON FUNCTION app.tell_direct_chats(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.follow_member_in_direct_chats() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its CONSTANT app.workspace_member := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
BEGIN
  -- It ends as a whole.
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = its.workspace_id) THEN
    PERFORM app.tell_direct_chats(its.workspace_id, its.user_id);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.follow_member_in_direct_chats() FROM PUBLIC;
-- Named to come last, as it locks the sequence of changes.
CREATE TRIGGER workspace_member_z_direct_chats AFTER INSERT OR DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.follow_member_in_direct_chats();

-- At the end of the transaction, which locks more after the account.
CREATE FUNCTION app.follow_account_in_direct_chats() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.tell_direct_chats(wm.workspace_id, wm.user_id)
     FROM (SELECT m.workspace_id, m.user_id FROM app.workspace_member m WHERE m.user_id = NEW.id ORDER BY m.workspace_id) wm;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.follow_account_in_direct_chats() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER auth_user_direct_chats AFTER UPDATE OF locked_at ON app.auth_user
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN ((OLD.locked_at IS NULL) <> (NEW.locked_at IS NULL) AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app.follow_account_in_direct_chats();

-- What a guest has in common with somebody follows from the places and channels of both, and every way into one or out of
-- it ends here. Whoever becomes a guest or is none any more gets or loses the general channel. For the whole statement, as
-- that one tells of many channels at once.
CREATE FUNCTION app.follow_access_in_direct_chats() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Nearly every change.
  IF NOT EXISTS (SELECT 1 FROM added a WHERE a.account_id IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  PERFORM app.append_changes(t.workspace_id, NULL, 'chat_channel_member', 'upsert', t.channels, '{}')
     FROM (SELECT m.workspace_id, array_agg(DISTINCT m.channel_id ORDER BY m.channel_id) AS channels
             FROM added a
             LEFT JOIN app.chat_channel c ON a.object_type = 'chat_channel' AND c.id = a.object_id
             JOIN app.chat_direct_member m ON m.user_id = a.account_id AND m.workspace_id = a.workspace_id
            WHERE a.kind IN ('access_gained', 'access_lost') AND a.object_type <> 'workspace'
              AND c.kind IS DISTINCT FROM 'direct'
              AND (c.is_general OR EXISTS (
                SELECT 1 FROM app.workspace_member wm
                 WHERE wm.workspace_id = m.workspace_id AND wm.user_id IN (m.user_id, m.other_id)
                   AND NOT EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id)))
            GROUP BY m.workspace_id) t;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.follow_access_in_direct_chats() FROM PUBLIC;
CREATE TRIGGER change_direct_chats AFTER INSERT ON app.change
  REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION app.follow_access_in_direct_chats();

-- ------------------------------------------------------------------------------------- the end

-- Those that nobody can ever read again, as both accounts are deleted. Internal.
CREATE FUNCTION app.abandoned_direct_chats() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.channel_id
    FROM app.auth_user u
    JOIN app.chat_direct_member m ON m.user_id = u.id AND m.user_id < m.other_id
    JOIN app.auth_user o ON o.id = m.other_id AND o.deleted_at IS NOT NULL
   WHERE u.deleted_at IS NOT NULL
$$;
REVOKE EXECUTE ON FUNCTION app.abandoned_direct_chats() FROM PUBLIC;

-- As before, and the abandoned direct conversations.
CREATE OR REPLACE FUNCTION app.expired_chat_channels() RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  RETURN QUERY
    SELECT c.id FROM app.chat_channel c
     WHERE c.deleted_at IS NOT NULL
       AND (c.purge_started_at IS NOT NULL OR app.trash_until(c.workspace_id, c.deleted_at) <= now())
     ORDER BY c.deleted_at, c.id;
  RETURN QUERY SELECT a.id FROM app.abandoned_direct_chats() a (id);
END;
$$;

-- As before, and an abandoned direct conversation, which was never in the trash.
CREATE OR REPLACE FUNCTION app.purge_chat_channel(channel uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.chat_channel;
BEGIN
  PERFORM app.only_for_worker();
  -- Before the audit log, as everywhere.
  PERFORM 1 FROM app.workspace w
    WHERE w.id = (SELECT c.workspace_id FROM app.chat_channel c WHERE c.id = channel) FOR KEY SHARE;
  SELECT c.* INTO target FROM app.chat_channel c
   WHERE c.id = channel
     AND CASE WHEN c.kind = 'direct' THEN c.id IN (SELECT app.abandoned_direct_chats())
              ELSE c.deleted_at IS NOT NULL
                AND (c.purge_started_at IS NOT NULL OR app.trash_until(c.workspace_id, c.deleted_at) <= now()) END
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF target.purge_started_at IS NULL THEN
    UPDATE app.chat_channel c SET purge_started_at = now() WHERE c.id = channel;
    RETURN true;
  END IF;
  IF app.purge_rows(ARRAY[['chat_message', 'x.channel_id = ANY ($1)']], ARRAY[channel], 2000) THEN
    RETURN true;
  END IF;
  DELETE FROM app.chat_channel c WHERE c.id = channel;
  RETURN false;
END;
$$;

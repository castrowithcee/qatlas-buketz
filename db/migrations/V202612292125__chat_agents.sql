-- Agents in the chat: a level of its own at the token, what a token reads and writes there, and the agent as the author.
--
-- An agent writes under its own name, whoever it works for. The account next to it is that of the person, or the virtual one
-- of an agent of the workspace. Direct conversations stay with the two people: for a token there is none, whatever its level.
-- What a person keeps for itself, how far it has read and what it has hidden, is neither shown to a token nor changed by one.

-- ------------------------------------------------------------------------------------- the level

ALTER TABLE app.api_token
  ADD COLUMN chat_level text NOT NULL DEFAULT 'none' CHECK (chat_level IN ('none', 'read', 'write')),
  DROP CONSTRAINT api_token_levels_check,
  ADD CONSTRAINT api_token_levels_check
    CHECK (NOT (projects_level = 'none' AND knowledge_level = 'none' AND bases_level = 'none' AND chat_level = 'none'));
-- read_only goes on telling of everything but the chat: so a token that writes there alone writes nowhere else.
GRANT UPDATE (chat_level) ON app.api_token TO buketz_app;

-- Beside the triggers for the other columns, which count and refuse the same.
CREATE TRIGGER api_token_chat_version BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.chat_level <> NEW.chat_level) EXECUTE FUNCTION app.count_version();
CREATE TRIGGER api_token_chat_immutable BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.chat_level <> NEW.chat_level) EXECUTE FUNCTION app.api_token_keep_restriction();

-- As before, and chat with the level where there is one. A token that only reads elsewhere can delete what it wrote there.
CREATE OR REPLACE FUNCTION app.audit_token_state(t app.api_token, places uuid[]) RETURNS jsonb
  LANGUAGE sql STABLE
AS $$
  SELECT jsonb_build_object('readOnly', t.read_only, 'places', to_jsonb(places))
    || CASE WHEN t.client_id IS NULL THEN '{}' ELSE jsonb_build_object('assistant', t.client_id) END
    || CASE WHEN t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage' THEN '{}'
            ELSE jsonb_build_object('levels', jsonb_build_object(
              'projects', t.projects_level, 'knowledge', t.knowledge_level, 'bases', t.bases_level)) END
    || CASE WHEN t.chat_level = 'none' THEN '{}' ELSE jsonb_build_object('chat', t.chat_level) END
    || (SELECT CASE WHEN cardinality(w.names) = 0 THEN '{}' ELSE jsonb_build_object('withheld', to_jsonb(w.names)) END
          FROM (SELECT ARRAY(
                  SELECT r.name FROM (VALUES ('delete', t.can_delete OR (t.read_only AND t.chat_level <> 'write')),
                                             ('export', t.can_export),
                                             ('import', t.can_import OR t.read_only)) r (name, held)
                   WHERE NOT r.held) AS names) w)
    || CASE WHEN t.expires_at IS NULL THEN '{}' ELSE jsonb_build_object('expiresAt', t.expires_at) END
$$;

-- For every column but those the log says nothing of. app.audit_token_scope passes over what looks the same.
DROP TRIGGER api_token_audit_scope ON app.api_token;
CREATE TRIGGER api_token_audit_scope AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    app.acting_account() IS NOT NULL AND NEW.revoked_at IS NULL
    AND to_jsonb(OLD.*) - '{last_used_at,label,name,version,excludes_personal,request_limit,change_limit,concurrency_limit}'::text[]
        IS DISTINCT FROM
        to_jsonb(NEW.*) - '{last_used_at,label,name,version,excludes_personal,request_limit,change_limit,concurrency_limit}'::text[]
  )
  EXECUTE FUNCTION app.audit_token_scope();

-- For signing in, together with app.find_api_token or app.use_assistant_connection, which say whether the token is valid.
CREATE FUNCTION app.chat_level_of_token(token uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT t.chat_level FROM app.api_token t WHERE t.id = token $$;

-- As before. More of the chat, or a later end while it reaches the chat, needs a creator who is in the workspace: whoever has
-- left it reads no channel there either.
CREATE OR REPLACE FUNCTION app.check_agent_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- What may change without a new look at every place: everything else could widen the token, also what is added later.
  -- The levels and rights may only narrow without that look, which the condition below holds.
  harmless CONSTANT text[] := '{label,name,version,last_used_at,revoked_at,request_limit,change_limit,concurrency_limit,
                                project_ids,follows_agent,read_only,issued_by,projects_level,knowledge_level,bases_level,
                                can_delete,can_export,can_import,expires_at,expires_set_at,chat_level}';
  ranked   CONSTANT text[] := '{none,read,comment,edit,manage}';
  chats    CONSTANT text[] := '{none,read,write}';
  acting   CONSTANT uuid := app.acting_account();
  judged   uuid[] := NEW.project_ids;
  narrows  boolean := false;
BEGIN
  IF NOT app.is_agent_account(NEW.user_id) THEN
    IF num_nonnulls(NEW.issued_by, NEW.follows_agent) > 0 THEN
      RAISE EXCEPTION 'only the token of a workspace agent has a creator' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.client_id IS NOT NULL THEN
    RAISE EXCEPTION 'an assistant acts for a person' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.follows_agent IS NULL OR NEW.workspace_ids IS DISTINCT FROM '{}' OR NOT NEW.excludes_personal
     OR (TG_OP = 'INSERT' AND (NEW.issued_by IS NULL OR NEW.issued_by IS DISTINCT FROM acting
                            OR app.acting_token() IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND NEW.issued_by IS NOT NULL AND NEW.issued_by IS DISTINCT FROM OLD.issued_by) THEN
    RAISE EXCEPTION 'the token of an agent names its places and who created it' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.lock_assignee(NEW.user_id);
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - harmless = to_jsonb(OLD) - harmless
     AND (NEW.read_only OR NOT OLD.read_only)
     AND array_position(ranked, NEW.projects_level) <= array_position(ranked, OLD.projects_level)
     AND array_position(ranked, NEW.knowledge_level) <= array_position(ranked, OLD.knowledge_level)
     AND array_position(ranked, NEW.bases_level) <= array_position(ranked, OLD.bases_level)
     AND array_position(chats, NEW.chat_level) <= array_position(chats, OLD.chat_level)
     AND NEW.can_delete <= OLD.can_delete AND NEW.can_export <= OLD.can_export AND NEW.can_import <= OLD.can_import
     AND COALESCE(NEW.expires_at, 'infinity') <= COALESCE(OLD.expires_at, 'infinity') THEN
    judged := ARRAY(SELECT unnest(NEW.project_ids) EXCEPT SELECT unnest(OLD.project_ids));
    narrows := true;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(judged) p (id)
              WHERE NOT app.holds_rights_of_agent(NEW.issued_by, NEW.user_id, p.id)
                 OR (acting IS NOT NULL AND NOT app.holds_rights_of_agent(acting, NEW.user_id, p.id)))
     OR (NOT narrows AND NEW.chat_level <> 'none' AND NOT EXISTS (
       SELECT 1 FROM app.agent a JOIN app.auth_user u ON u.id = NEW.issued_by AND u.locked_at IS NULL
        WHERE a.id = NEW.agent_id AND app.is_full_member(a.workspace_id, u.id))) THEN
    RAISE EXCEPTION 'the token would open more than its creator may do'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'agent_token_rights';
  END IF;
  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------------------------------- who acts

-- The agent of the acting token, null in a session.
CREATE FUNCTION app.acting_agent() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.agent_id FROM app.api_token t WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
$$;

-- What the acting token lets through in the chat of the workspace that its account is in, without one in any. The token of a
-- person has to cover the workspace as a whole, so one for single places reaches the channels of these alone. That of an
-- agent of the workspace names no workspace, its own is meant. In a session everything.
CREATE FUNCTION app.acting_chat_level(ws uuid DEFAULT NULL) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.acting_token() IS NULL THEN 'write' ELSE COALESCE((
    SELECT t.chat_level FROM app.api_token t
     WHERE t.id = app.acting_token() AND t.user_id = app.acting_account() AND app.token_is_live(t.revoked_at, t.expires_at)
       AND (ws IS NULL OR (t.follows_agent IS NOT NULL OR app.token_covers_workspace(ws))
         AND EXISTS (SELECT 1 FROM app.workspace_member wm WHERE wm.workspace_id = ws AND wm.user_id = t.user_id)
         AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws))), 'none') END
$$;

-- Whether the chat of the workspace is there for the actor, also with nothing in it. A token may reach only the channels
-- of single places there.
CREATE FUNCTION app.sees_workspace_chat(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.acting_token() IS NULL THEN app.is_workspace_member(ws)
              ELSE app.acting_chat_level(ws) <> 'none'
                OR (app.acting_chat_level() <> 'none' AND app.is_workspace_member(ws) AND app.token_reaches_workspace(ws)) END
$$;

-- ------------------------------------------------------------------------------------- what a token reads and writes

-- As before, and for a token with the level, but never a direct conversation.
--
-- Whoever created the token of an agent of the workspace knows its secret and could read as the agent. A private channel is
-- there only for those in it, so such a token reads one only while its creator is in it as well. Open ones everybody reads.
CREATE OR REPLACE FUNCTION app.readable_chat_channels() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 100
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH own AS MATERIALIZED (
    SELECT wm.workspace_id, wm.user_id,
           EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id) AS is_full,
           t.id IS NOT NULL AS by_agent, t.issued_by
      FROM app.workspace_member wm
      LEFT JOIN app.api_token t ON t.id = app.acting_token() AND t.follows_agent IS NOT NULL
     WHERE wm.user_id = app.acting_account() AND app.acting_chat_level(wm.workspace_id) <> 'none'
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = wm.workspace_id)
  )
  SELECT c.id FROM own JOIN app.chat_channel c ON c.workspace_id = own.workspace_id
   WHERE own.is_full AND c.kind = 'open' AND c.deleted_at IS NULL
  UNION ALL
  SELECT c.id
    FROM own
    JOIN app.chat_channel_member m ON m.user_id = own.user_id AND m.workspace_id = own.workspace_id
    JOIN app.chat_channel c ON c.id = m.channel_id AND c.deleted_at IS NULL
   WHERE ((own.is_full AND c.kind = 'private') OR (NOT own.is_full AND m.invited))
     AND (NOT own.by_agent OR c.kind = 'open' OR EXISTS (
       SELECT 1 FROM app.chat_channel_member i WHERE i.channel_id = c.id AND i.user_id = own.issued_by))
  UNION ALL
  SELECT c.id FROM app.chat_channel c
   WHERE c.disabled_at IS NULL AND (SELECT app.acting_chat_level()) <> 'none'
     AND c.place_id IN (SELECT app.places_with_permission('project.view'))
  UNION ALL
  SELECT m.channel_id
    FROM own JOIN app.chat_direct_member m ON m.user_id = own.user_id AND m.workspace_id = own.workspace_id
   WHERE m.shown AND app.acting_token() IS NULL
$$;

-- As before, and for a token with the level. In the channel of a place it needs no more than to reach the place, what its
-- account has to be allowed there is what a person has to.
CREATE OR REPLACE FUNCTION app.writable_chat_channels() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 100
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.id
    FROM app.chat_channel_member m JOIN app.chat_channel c ON c.id = m.channel_id AND c.archived_at IS NULL
   WHERE m.user_id = app.acting_account() AND (SELECT app.acting_chat_level()) = 'write'
     AND c.id IN (SELECT app.readable_chat_channels())
  UNION ALL
  SELECT c.id FROM app.chat_channel c
   WHERE c.disabled_at IS NULL AND (SELECT app.acting_chat_level()) = 'write' AND NOT app.is_place_archived(c.place_id)
     AND CASE WHEN (SELECT app.acting_token()) IS NULL
              THEN c.place_id IN (SELECT app.places_with_permission('project.comment'))
              ELSE c.place_id IN (SELECT app.places_with_permission('project.view'))
                AND app.account_has_place_permission(app.acting_account(), c.place_id, 'project.comment') END
  UNION ALL
  SELECT m.channel_id
    FROM (SELECT x.workspace_id, array_agg(x.other_id) AS others
            FROM app.chat_direct_member x WHERE x.user_id = app.acting_account() AND x.shown GROUP BY x.workspace_id) w
   CROSS JOIN LATERAL app.direct_chat_people(w.workspace_id, w.others) p (id)
    JOIN app.chat_direct_member m
      ON m.user_id = app.acting_account() AND m.workspace_id = w.workspace_id AND m.other_id = p.id AND m.shown
$$;

-- As before, but only in person.
CREATE OR REPLACE FUNCTION app.manages_chat_channel(channel uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND EXISTS (
    SELECT 1 FROM app.chat_channel c
     WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
       AND CASE c.kind
             WHEN 'place' THEN app.has_place_permission(c.place_id, 'project.manage')
             ELSE (c.kind = 'open' AND app.has_workspace_permission(c.workspace_id, 'workspace_settings.manage'))
               OR EXISTS (SELECT 1 FROM app.chat_channel_member m
                           WHERE m.channel_id = c.id AND m.user_id = app.acting_account() AND m.manages) END)
$$;

-- As before, also for a token that reads the channel.
CREATE OR REPLACE FUNCTION app.hold_chat_channel(channel uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_in boolean;
BEGIN
  PERFORM 1 FROM app.chat_channel_member m
    WHERE m.channel_id = channel AND m.user_id = app.acting_account()
      AND (app.acting_token() IS NULL OR channel IN (SELECT app.readable_chat_channels())) FOR KEY SHARE;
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

-- ------------------------------------------------------------------------------------- what a person keeps for itself

ALTER POLICY chat_place_state_select ON app.chat_place_state
  USING (user_id = (SELECT app.acting_account()) AND (SELECT app.acting_token()) IS NULL
    AND channel_id IN (SELECT app.readable_chat_channels()));

-- As before. For a token nothing is read or hidden, it only tells in which channels its account is.
CREATE OR REPLACE VIEW app.own_chat_channel WITH (security_invoker = true) AS
  SELECT m.channel_id, m.workspace_id, m.user_id, m.manages,
         CASE WHEN (SELECT app.acting_token()) IS NULL THEN m.read_position END AS read_position, m.joined_at, false AS hidden
    FROM app.chat_channel_member m WHERE m.user_id = app.acting_account()
  UNION ALL
  SELECT c.id, c.workspace_id, app.acting_account(), false,
         CASE WHEN (SELECT app.acting_token()) IS NULL THEN COALESCE(s.read_position, 0) END, NULL::timestamptz,
         COALESCE(s.hidden, false)
    FROM app.chat_channel c
    LEFT JOIN app.chat_place_state s ON s.channel_id = c.id AND s.user_id = app.acting_account()
   WHERE c.place_id IS NOT NULL
  UNION ALL
  SELECT m.channel_id, m.workspace_id, m.user_id, false, m.read_position, NULL::timestamptz,
         COALESCE(h.last_position <= m.hidden_through, false)
    FROM app.chat_direct_member m JOIN app.chat_head h ON h.channel_id = m.channel_id
   WHERE m.user_id = app.acting_account();

-- The next four as before, but only in person.
CREATE OR REPLACE FUNCTION app.read_chat_channel(channel uuid, through bigint) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_channel_member m SET read_position = LEAST(through, h.last_position)
    FROM app.chat_head h
   WHERE h.channel_id = channel AND m.channel_id = channel AND m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND channel IN (SELECT app.readable_chat_channels()) AND m.read_position < LEAST(through, h.last_position);
  UPDATE app.chat_direct_member m SET read_position = LEAST(through, h.last_position)
    FROM app.chat_head h
   WHERE h.channel_id = channel AND m.channel_id = channel AND m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND channel IN (SELECT app.readable_chat_channels()) AND m.read_position < LEAST(through, h.last_position);
  -- Holds the membership, so that one that ends at this moment gives no row instead of an error.
  INSERT INTO app.chat_place_state AS s (channel_id, workspace_id, user_id, read_position)
    SELECT c.id, c.workspace_id, wm.user_id, LEAST(through, h.last_position)
      FROM app.chat_channel c
      JOIN app.chat_head h ON h.channel_id = c.id
      JOIN app.workspace_member wm ON wm.workspace_id = c.workspace_id AND wm.user_id = app.acting_account()
     WHERE c.id = channel AND c.place_id IS NOT NULL AND app.acting_token() IS NULL
       AND c.id IN (SELECT app.readable_chat_channels())
       FOR KEY SHARE OF wm
    ON CONFLICT (channel_id, user_id) DO UPDATE SET read_position = excluded.read_position
     WHERE s.read_position < excluded.read_position;
$$;

CREATE OR REPLACE FUNCTION app.hide_place_chat(channel uuid, hide boolean) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.chat_place_state (channel_id, workspace_id, user_id, hidden)
    SELECT c.id, c.workspace_id, wm.user_id, hide
      FROM app.chat_channel c
      JOIN app.workspace_member wm ON wm.workspace_id = c.workspace_id AND wm.user_id = app.acting_account()
     WHERE c.id = channel AND c.place_id IS NOT NULL AND app.acting_token() IS NULL
       AND c.id IN (SELECT app.readable_chat_channels())
       FOR KEY SHARE OF wm
    ON CONFLICT (channel_id, user_id) DO UPDATE SET hidden = excluded.hidden
$$;

CREATE OR REPLACE FUNCTION app.hide_direct_chat(channel uuid, hide boolean) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_direct_member m SET hidden_through = CASE WHEN hide THEN h.last_position END
    FROM app.chat_head h
   WHERE h.channel_id = channel AND m.channel_id = channel AND m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND channel IN (SELECT app.readable_chat_channels())
$$;

CREATE OR REPLACE FUNCTION app.read_chat_thread(thread uuid, through bigint) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_thread_member m SET read_position = LEAST(through, t.last_position), read_at = clock_timestamp()
    FROM app.chat_thread t
   WHERE t.id = thread AND m.thread_id = thread AND m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND t.channel_id IN (SELECT app.readable_chat_channels()) AND m.read_position < LEAST(through, t.last_position)
$$;

-- ------------------------------------------------------------------------------------- the author

-- The agent that wrote or reacted, null for a person. Whatever is asked of the author asks for both columns: what the agent
-- of a person did is not what the person did.
ALTER TABLE app.chat_message ADD COLUMN agent_id uuid REFERENCES app.agent (id) ON DELETE SET NULL;
ALTER TABLE app.chat_reaction
  ADD COLUMN agent_id uuid REFERENCES app.agent (id) ON DELETE CASCADE,
  DROP CONSTRAINT chat_reaction_pkey,
  ADD CONSTRAINT chat_reaction_once UNIQUE NULLS NOT DISTINCT (message_id, emoji, user_id, agent_id);
CREATE INDEX chat_message_agent_idx ON app.chat_message (agent_id, channel_id) WHERE agent_id IS NOT NULL;
CREATE INDEX chat_reaction_agent_idx ON app.chat_reaction (agent_id, channel_id) WHERE agent_id IS NOT NULL;

-- As before, for what a person wrote itself: only that does not count as unread for it.
DROP INDEX app.chat_message_own_idx;
CREATE INDEX chat_message_own_idx ON app.chat_message (created_by, channel_id, position)
  WHERE deleted_at IS NULL AND agent_id IS NULL;
DROP INDEX app.chat_message_thread_own_idx;
CREATE INDEX chat_message_thread_own_idx ON app.chat_message (created_by, thread_id, thread_position)
  WHERE thread_id IS NOT NULL AND deleted_at IS NULL AND agent_id IS NULL;

-- Decided here, so that no way to write leaves it out.
CREATE FUNCTION app.note_chat_agent() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.agent_id := app.acting_agent();
  RETURN NEW;
END;
$$;
CREATE TRIGGER chat_message_agent BEFORE INSERT ON app.chat_message
  FOR EACH ROW WHEN (app.acting_token() IS NOT NULL) EXECUTE FUNCTION app.note_chat_agent();
CREATE TRIGGER chat_reaction_agent BEFORE INSERT ON app.chat_reaction
  FOR EACH ROW WHEN (app.acting_token() IS NOT NULL) EXECUTE FUNCTION app.note_chat_agent();

-- Besides what app.change_chat_message asks: nobody gives what an agent wrote another text but the agent, and an agent
-- neither changes nor deletes what its person wrote. The person can delete what its agent wrote.
CREATE FUNCTION app.check_chat_author() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.agent_id IS DISTINCT FROM app.acting_agent() AND (NEW.body IS NOT NULL OR app.acting_token() IS NOT NULL) THEN
    RAISE EXCEPTION 'may not change the message' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER chat_message_author BEFORE UPDATE OF body ON app.chat_message
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL) EXECUTE FUNCTION app.check_chat_author();
REVOKE EXECUTE ON FUNCTION app.note_chat_agent(), app.check_chat_author() FROM PUBLIC;

-- The agents that take part in a thread, as app.chat_thread_member has the people, but without how far they have read.
CREATE TABLE app.chat_thread_agent (
  thread_id  uuid        NOT NULL REFERENCES app.chat_thread (id) ON DELETE CASCADE,
  agent_id   uuid        NOT NULL REFERENCES app.agent (id) ON DELETE CASCADE,
  -- That of the thread, for the policy.
  channel_id uuid        NOT NULL,
  joined_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (thread_id, agent_id)
);
CREATE INDEX chat_thread_agent_agent_idx ON app.chat_thread_agent (agent_id);
ALTER TABLE app.chat_thread_agent ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_thread_agent_select ON app.chat_thread_agent FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
-- Only the functions below write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_thread_agent FROM buketz_app;

-- As before. An agent takes part for itself: its person neither begins to by that nor has read what the agent wrote.
CREATE OR REPLACE FUNCTION app.write_chat_reply(message uuid, thread uuid, written text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  agent     CONSTANT uuid := app.acting_agent();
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
  IF first_one.agent_id IS NOT NULL THEN
    INSERT INTO app.chat_thread_agent (thread_id, agent_id, channel_id)
      VALUES (thread, first_one.agent_id, first_one.channel_id) ON CONFLICT DO NOTHING;
  END IF;
  -- Whoever begins to take part by writing has read what is there.
  INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
    SELECT thread, first_one.created_by, first_one.channel_id,
           CASE WHEN first_one.created_by = app.acting_account() AND agent IS NULL THEN place ELSE 0 END
     WHERE first_one.created_by IS NOT NULL AND first_one.agent_id IS NULL
    ON CONFLICT DO NOTHING;
  IF agent IS NOT NULL THEN
    INSERT INTO app.chat_thread_agent (thread_id, agent_id, channel_id) VALUES (thread, agent, first_one.channel_id)
      ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
      VALUES (thread, app.acting_account(), first_one.channel_id, place)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN true;
END;
$$;

-- As before, but the reactions of a person and of its agent are two.
CREATE OR REPLACE FUNCTION app.set_chat_reaction(message uuid, sign text, wanted boolean) RETURNS void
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
     WHERE r.message_id = message AND r.emoji = sign AND r.user_id = app.acting_account()
       AND r.agent_id IS NOT DISTINCT FROM app.acting_agent();
  END IF;
  IF FOUND THEN
    PERFORM app.renumber_chat_message(message);
  END IF;
END;
$$;

-- As before, but only people: the agents of the workspace in a channel are not among them.
CREATE OR REPLACE FUNCTION app.mentionable_in_chat(channel uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id
    FROM app.chat_channel c
   CROSS JOIN LATERAL unnest(app.chat_channel_readers(c.id)) r (id)
    JOIN app.auth_user u ON u.id = r.id AND u.locked_at IS NULL AND NOT u.is_agent
   WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
     AND (c.place_id IS NOT NULL OR c.kind = 'direct' OR app.is_full_member(c.workspace_id, app.acting_account())
       OR EXISTS (SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = c.id AND m.user_id = u.id))
$$;

-- As before, for the message of an agent as well, which can mention its own person.
CREATE OR REPLACE FUNCTION app.set_chat_links(message uuid, kinds text[], targets uuid[], short boolean[], mentioned uuid[])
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
     WHERE m.id = message AND m.deleted_at IS NULL AND m.created_by = app.acting_account()
       AND m.agent_id IS NOT DISTINCT FROM app.acting_agent();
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
     WHERE u.id = ANY (mentioned) AND (u.id <> written.created_by OR written.agent_id IS NOT NULL)
       AND u.id IN (SELECT app.mentionable_in_chat(channel))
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
    IF written.agent_id IS NOT NULL THEN
      INSERT INTO app.chat_thread_agent (thread_id, agent_id, channel_id) VALUES (message, written.agent_id, channel)
        ON CONFLICT DO NOTHING;
    ELSE
      INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id) VALUES (message, written.created_by, channel)
        ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
    SELECT COALESCE(written.thread_id, message), a.id, channel, COALESCE(written.thread_position, 1) - 1
      FROM unnest(added) a (id)
    ON CONFLICT DO NOTHING;
END;
$$;

-- An agent as the chat shows it, by its present name also once it is deleted, and only for a channel that it wrote, reacted
-- or is in. responsible: its person, or whoever looks after an agent of the workspace, null without one.
CREATE FUNCTION app.chat_agent(of_agent uuid, channel uuid) RETURNS json
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT json_build_object(
           'type', 'agent',
           'tokenName', a.name,
           'account', CASE WHEN u.is_agent THEN json_build_object('id', u.id, 'name', u.name, 'workspaceAgent', true)
                           ELSE json_build_object('id', u.id, 'name', u.name) END,
           'agent', json_build_object(
             'id', a.id,
             'deleted', a.deleted_at IS NOT NULL,
             'responsible', (SELECT json_build_object('id', r.id, 'name', r.name) FROM app.auth_user r
                              WHERE r.id = CASE WHEN a.workspace_id IS NULL THEN a.user_id ELSE a.responsible_id END)))
    FROM app.agent a JOIN app.auth_user u ON u.id = a.user_id
   WHERE a.id = of_agent
     AND (EXISTS (SELECT 1 FROM app.chat_message m WHERE m.agent_id = of_agent AND m.channel_id = channel)
       OR EXISTS (SELECT 1 FROM app.chat_reaction r WHERE r.agent_id = of_agent AND r.channel_id = channel)
       OR a.workspace_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = channel AND m.user_id = a.user_id))
$$;

-- ------------------------------------------------------------------------------------- agents of the workspace in a channel

-- They are in a channel by an invitation alone and never manage one.
DROP TRIGGER chat_channel_member_person ON app.chat_channel_member;
CREATE TRIGGER chat_channel_member_person BEFORE INSERT OR UPDATE OF user_id, manages, invited ON app.chat_channel_member
  FOR EACH ROW WHEN (NEW.manages OR NOT NEW.invited) EXECUTE FUNCTION app.refuse_agent_account('user_id');

-- As before, but only in person. An agent of the workspace can be invited to the general channel too: nobody else needs to.
CREATE OR REPLACE FUNCTION app.may_add_chat_member(channel uuid, account uuid, by_invitation boolean) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND EXISTS (
    SELECT 1 FROM app.chat_channel c
     WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
       AND c.archived_at IS NULL AND (NOT c.is_general OR app.is_agent_account(account))
       AND CASE
             WHEN account = app.acting_account() THEN
               c.kind = 'open' AND NOT by_invitation AND app.is_full_member(c.workspace_id, account)
             WHEN NOT by_invitation THEN false
             WHEN c.kind = 'private' THEN app.manages_chat_channel(c.id)
             ELSE app.is_full_member(c.workspace_id, app.acting_account())
               AND EXISTS (SELECT 1 FROM app.chat_channel_member m
                            WHERE m.channel_id = c.id AND m.user_id = app.acting_account())
           END)
$$;
ALTER POLICY chat_channel_member_delete ON app.chat_channel_member
  USING (app.acting_token() IS NULL
    AND (user_id = app.acting_account() OR app.manages_chat_channel(channel_id))
    AND (app.is_agent_account(user_id)
      OR NOT EXISTS (SELECT 1 FROM app.chat_channel c WHERE c.id = channel_id AND c.is_general)));

-- The agents that the acting account can invite to the channel, those in it left out. Not for a guest, as for people.
CREATE FUNCTION app.invitable_chat_agents(channel uuid) RETURNS TABLE (account_id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 20
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.user_id, a.name
    FROM app.chat_channel c JOIN app.agent a ON a.workspace_id = c.workspace_id AND a.deleted_at IS NULL
   WHERE c.id = channel AND app.is_full_member(c.workspace_id, app.acting_account())
     AND app.may_add_chat_member(c.id, a.user_id, true)
     AND NOT EXISTS (SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = c.id AND m.user_id = a.user_id)
$$;

-- The agents of the workspace in a channel that the acting account reads, by their account.
CREATE FUNCTION app.agents_in_chat(channel uuid) RETURNS TABLE (account_id uuid, agent json)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 5
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.user_id, app.chat_agent(a.id, channel)
    FROM app.chat_channel_member m JOIN app.agent a ON a.user_id = m.user_id AND a.workspace_id IS NOT NULL
   WHERE m.channel_id = channel AND channel IN (SELECT app.readable_chat_channels())
$$;

-- As before, and of an agent in the general channel, which follows from no membership in the workspace.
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
                    WHERE b.read_position = m.read_position) THEN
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
           AND (TG_OP = 'UPDATE' OR NOT c.is_general OR app.is_agent_account(m.user_id))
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

-- As before, but an agent of the workspace neither inherits a private channel nor keeps it from the trash, and is not the
-- last one who finds it there. In the general channel it is told of as above.
CREATE OR REPLACE FUNCTION app.end_chat_members() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  left_channel app.chat_channel;
  heir    record;
  emptied uuid[] := '{}';
  part    record;
BEGIN
  FOR left_channel IN
    SELECT c.* FROM app.chat_channel c
     WHERE c.id IN (SELECT g.channel_id FROM gone g) AND c.kind = 'private' AND c.deleted_at IS NULL
       -- It ends as a whole.
       AND EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = c.workspace_id)
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                        WHERE d.workspace_id = c.workspace_id AND d.purge_started_at IS NOT NULL)
     ORDER BY c.id FOR NO KEY UPDATE
  LOOP
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM app.chat_channel_member m JOIN app.auth_user u ON u.id = m.user_id
       WHERE m.channel_id = left_channel.id AND m.manages AND u.locked_at IS NULL);
    -- A guest only when there is nobody else.
    SELECT m.user_id, m.manages INTO heir
      FROM app.chat_channel_member m
      JOIN app.auth_user u ON u.id = m.user_id AND NOT u.is_agent
      JOIN app.workspace_member wm ON wm.workspace_id = m.workspace_id AND wm.user_id = m.user_id
     WHERE m.channel_id = left_channel.id
     ORDER BY u.locked_at IS NOT NULL, NOT m.manages,
              NOT EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id), m.joined_at, m.user_id
     LIMIT 1;
    IF NOT FOUND THEN
      emptied := emptied || left_channel.id;
      UPDATE app.chat_channel c
         SET deleted_at = clock_timestamp(), deleted_by = app.acting_account(),
             last_member_id = u.id, last_member_invited = COALESCE(u.invited, false)
        FROM (SELECT (SELECT a.id FROM app.auth_user a WHERE a.id = g.user_id) AS id, g.invited
                FROM gone g WHERE g.channel_id = left_channel.id
               ORDER BY app.is_agent_account(g.user_id), g.manages DESC, g.joined_at, g.user_id LIMIT 1) u
       WHERE c.id = left_channel.id;
    ELSIF NOT heir.manages THEN
      UPDATE app.chat_channel_member m SET manages = true
       WHERE m.channel_id = left_channel.id AND m.user_id = heir.user_id;
    END IF;
  END LOOP;

  FOR part IN
    SELECT c.workspace_id, array_agg(DISTINCT c.id) FILTER (WHERE c.deleted_at IS NULL) AS channels,
           array_agg(c.id ORDER BY c.id, g.user_id) FILTER (WHERE l.loses) AS lost,
           array_agg(g.user_id ORDER BY c.id, g.user_id) FILTER (WHERE l.loses) AS accounts
      FROM gone g
      JOIN app.chat_channel c ON c.id = g.channel_id AND (NOT c.is_general OR app.is_agent_account(g.user_id))
           AND (c.deleted_at IS NULL OR c.id = ANY (emptied))
      JOIN app.workspace w ON w.id = c.workspace_id
     -- Whoever leaves the workspace hears of that alone.
     CROSS JOIN LATERAL (SELECT (c.kind = 'private' OR NOT app.is_full_member(g.workspace_id, g.user_id))
                                AND EXISTS (SELECT 1 FROM app.workspace_member wm
                                             WHERE wm.workspace_id = g.workspace_id AND wm.user_id = g.user_id) AS loses) l
     WHERE NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                        WHERE d.workspace_id = c.workspace_id AND d.purge_started_at IS NOT NULL)
     GROUP BY c.workspace_id ORDER BY c.workspace_id
  LOOP
    PERFORM app.append_chat_access(part.workspace_id, 'access_lost',
                                   COALESCE(part.lost, '{}'), COALESCE(part.accounts, '{}'));
    PERFORM app.append_changes(part.workspace_id, NULL, 'chat_channel_member', 'upsert',
                               COALESCE(part.channels, '{}'), '{}');
  END LOOP;
  RETURN NULL;
END;
$$;

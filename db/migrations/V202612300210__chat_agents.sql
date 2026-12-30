-- Agents in the chat: a level of its own at the token, what a token reads and writes there, and the agent as the author.
--
-- An agent writes under its own name, whoever it works for. The account next to it is that of the person, or the virtual one
-- of an agent of the workspace. Direct conversations stay with the two people: for a token there is none, whatever its level.
-- A person and an agent have a conversation of their own, which exists for nobody else.
-- What a person keeps for itself, how far it has read, what it has hidden and what it wants to be told, is neither shown to
-- a token nor changed by one. An agent has an inbox instead, with what concerns it in all channels.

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
    || CASE WHEN t.can_automate THEN jsonb_build_object('granted', jsonb_build_array('automate')) ELSE '{}' END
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

-- ------------------------------------------------------------------------------------- whether an agent runs

-- When an agent has last called with any of its tokens, noted at most once a minute. A call that waits for messages waits
-- for less than two minutes, so this covers it.
CREATE TABLE app.chat_agent_seen (
  agent_id uuid        PRIMARY KEY REFERENCES app.agent (id) ON DELETE CASCADE,
  seen_at  timestamptz NOT NULL
) WITH (fillfactor = 50);
ALTER TABLE app.chat_agent_seen ENABLE ROW LEVEL SECURITY;
-- No policy: only functions read and write it.
REVOKE INSERT, UPDATE, DELETE ON app.chat_agent_seen FROM buketz_app;

-- Until when the agent counts as running for those in the chat of the workspace, null when it does not run or neither it nor
-- its person is there. Internal, as it tells of any agent.
CREATE FUNCTION app.agent_runs_until(of_agent uuid, ws uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT to_char((s.seen_at + interval '2 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    FROM app.chat_agent_seen s
    JOIN app.agent a ON a.id = s.agent_id AND a.deleted_at IS NULL
    JOIN app.workspace_member wm ON wm.user_id = a.user_id AND wm.workspace_id = ws
   WHERE s.agent_id = of_agent AND s.seen_at > now() - interval '2 minutes'
     AND EXISTS (SELECT 1 FROM app.api_token t
                  WHERE t.agent_id = a.id AND t.chat_level <> 'none' AND app.token_is_live(t.revoked_at, t.expires_at))
$$;
REVOKE EXECUTE ON FUNCTION app.agent_runs_until(uuid, uuid) FROM PUBLIC;

-- Whoever signs in with a token of an agent that reads the chat with one of them. Waits for nobody: what somebody else
-- notes at this moment is as good. The streams of those who can see the agent hear of it (src/lib/sync/chat.ts). As every
-- role that may connect can listen, the notification names the account or workspace and the agent and nothing else.
CREATE FUNCTION app.note_agent_call() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.api_token t
                  WHERE t.agent_id = NEW.agent_id AND t.chat_level <> 'none'
                    AND app.token_is_live(t.revoked_at, t.expires_at)) THEN
    RETURN NULL;
  END IF;
  INSERT INTO app.chat_agent_seen (agent_id, seen_at) VALUES (NEW.agent_id, now()) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    UPDATE app.chat_agent_seen s SET seen_at = now()
     WHERE s.agent_id IN (SELECT o.agent_id FROM app.chat_agent_seen o
                           WHERE o.agent_id = NEW.agent_id AND o.seen_at < now() - interval '1 minute'
                             FOR UPDATE SKIP LOCKED);
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
  END IF;
  PERFORM pg_notify('buketz_chat_agents', x.told || ' ' || NEW.agent_id)
     FROM (SELECT COALESCE(a.workspace_id, a.user_id) AS told FROM app.agent a WHERE a.id = NEW.agent_id
           UNION ALL
           -- Others see the agent of a person only where it has written or is mentioned.
           SELECT wm.workspace_id
             FROM app.agent a JOIN app.workspace_member wm ON wm.user_id = a.user_id
            WHERE a.id = NEW.agent_id AND a.workspace_id IS NULL AND EXISTS (
              SELECT 1 FROM app.chat_channel c
               WHERE c.workspace_id = wm.workspace_id AND c.kind <> 'agent' AND c.deleted_at IS NULL
                 AND (EXISTS (SELECT 1 FROM app.chat_message m WHERE m.agent_id = a.id AND m.channel_id = c.id)
                   OR EXISTS (SELECT 1 FROM app.chat_mentioned_agent n WHERE n.agent_id = a.id AND n.channel_id = c.id)))) x;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.note_agent_call() FROM PUBLIC;
CREATE TRIGGER api_token_agent_call AFTER UPDATE OF last_used_at ON app.api_token
  FOR EACH ROW WHEN (NEW.last_used_at IS NOT NULL AND NEW.last_used_at IS DISTINCT FROM OLD.last_used_at)
  EXECUTE FUNCTION app.note_agent_call();

-- A call that waits with the token ends when the token may no longer read the chat.
CREATE TRIGGER api_token_chat_notify AFTER UPDATE OF chat_level ON app.api_token
  FOR EACH ROW WHEN (OLD.chat_level <> NEW.chat_level) EXECUTE FUNCTION app.notify_streams('user_id');

-- ------------------------------------------------------------------------------------- a person and an agent

-- A conversation between a person and an agent, one of its own or of the workspace: like a direct one, and at most one for
-- each pair and workspace. It exists for the two alone, so for no other agent of the person either. An agent has a token
-- instead of an account, and whoever knows a token of an agent of the workspace can read as the agent.
ALTER TABLE app.chat_channel
  DROP CONSTRAINT chat_channel_kind_check,
  ADD CONSTRAINT chat_channel_kind_check CHECK (kind IN ('open', 'private', 'place', 'direct', 'agent')),
  DROP CONSTRAINT chat_channel_direct_check,
  ADD CONSTRAINT chat_channel_direct_check CHECK (CASE WHEN kind IN ('direct', 'agent')
    THEN name IS NULL AND description = '' AND created_by IS NULL AND NOT is_general AND archived_at IS NULL
      AND deleted_at IS NULL
    ELSE name IS NOT NULL END);

-- Not in app.chat_direct_member: a person and its agent have the same account.
CREATE TABLE app.chat_with_agent (
  channel_id     uuid    PRIMARY KEY,
  workspace_id   uuid    NOT NULL,
  user_id        uuid    NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  agent_id       uuid    NOT NULL REFERENCES app.agent (id) ON DELETE CASCADE,
  -- As in app.chat_direct_member: whoever has not opened it does not learn of it before the first message.
  shown          boolean NOT NULL DEFAULT false,
  shown_to_agent boolean NOT NULL DEFAULT false,
  -- Of the person.
  read_position  bigint  NOT NULL DEFAULT 0,
  hidden_through bigint,
  notify_level   text    NOT NULL DEFAULT 'all' CHECK (notify_level IN ('all', 'muted')),
  UNIQUE (user_id, workspace_id, agent_id),
  FOREIGN KEY (channel_id, workspace_id) REFERENCES app.chat_channel (id, workspace_id) ON DELETE CASCADE
) WITH (fillfactor = 80);
CREATE INDEX chat_with_agent_agent_idx ON app.chat_with_agent (agent_id, workspace_id);
CREATE TRIGGER chat_with_agent_person BEFORE INSERT OR UPDATE OF user_id ON app.chat_with_agent
  FOR EACH ROW EXECUTE FUNCTION app.refuse_agent_account('user_id');

-- Which of these people and agents can write to each other in the workspace, without agents all of them. Somebody and its own
-- agents, and everybody with the agents of the workspace, a guest only while the two have a place or a channel in common, see
-- app.direct_chat_people. Internal, as it tells of people and agents that the actor may not know.
CREATE FUNCTION app.agent_chat_pairs(ws uuid, people uuid[], agents uuid[]) RETURNS TABLE (person_id uuid, agent_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 20
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH person AS MATERIALIZED (
    SELECT wm.user_id, EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id) AS is_full
      FROM app.workspace_member wm
      JOIN app.auth_user u ON u.id = wm.user_id AND u.locked_at IS NULL AND NOT u.is_agent
     WHERE wm.workspace_id = ws AND wm.user_id = ANY (people)
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws)
  ), guest_place AS MATERIALIZED (
    SELECT p.user_id, a.place_id FROM person p CROSS JOIN LATERAL app.account_places(p.user_id, 'project.view') a
     WHERE NOT p.is_full AND a.workspace_id = ws
  )
  SELECT p.user_id, a.id
    FROM person p JOIN app.agent a ON a.user_id = p.user_id AND a.workspace_id IS NULL AND a.deleted_at IS NULL
   WHERE agents IS NULL OR a.id = ANY (agents)
  UNION ALL
  SELECT p.user_id, a.id
    FROM person p JOIN app.agent a ON a.workspace_id = ws AND a.deleted_at IS NULL
   WHERE (agents IS NULL OR a.id = ANY (agents))
     AND CASE WHEN p.is_full THEN true
         ELSE EXISTS (SELECT 1 FROM app.chat_channel_member m
                        JOIN app.chat_channel_member o ON o.channel_id = m.channel_id AND o.user_id = p.user_id
                        JOIN app.chat_channel c ON c.id = m.channel_id AND c.deleted_at IS NULL
                       WHERE m.user_id = a.user_id AND m.workspace_id = ws)
           OR EXISTS (SELECT 1 FROM app.account_places(a.user_id, 'project.view') x
                       WHERE x.place_id IN (SELECT g.place_id FROM guest_place g WHERE g.user_id = p.user_id)) END
$$;
REVOKE EXECUTE ON FUNCTION app.agent_chat_pairs(uuid, uuid[], uuid[]) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- what a token reads and writes

-- As before, and for a token with the level, but never a direct conversation. Those between a person and an agent are there
-- for the person in its session and for that agent.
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
  UNION ALL
  SELECT m.channel_id
    FROM own JOIN app.chat_with_agent m ON m.user_id = own.user_id AND m.workspace_id = own.workspace_id
   WHERE m.shown AND app.acting_token() IS NULL
  UNION ALL
  SELECT m.channel_id
    FROM own JOIN app.chat_with_agent m ON m.agent_id = (SELECT app.acting_agent()) AND m.workspace_id = own.workspace_id
   WHERE m.shown_to_agent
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
  UNION ALL
  SELECT m.channel_id
    FROM (SELECT x.workspace_id, array_agg(x.user_id) AS people, array_agg(x.agent_id) AS agents
            FROM app.chat_with_agent x
           WHERE (app.acting_token() IS NULL AND x.user_id = app.acting_account() AND x.shown)
              OR (x.agent_id = app.acting_agent() AND x.shown_to_agent)
           GROUP BY x.workspace_id) w
   CROSS JOIN LATERAL app.agent_chat_pairs(w.workspace_id, w.people, w.agents) p
    JOIN app.chat_with_agent m ON m.workspace_id = w.workspace_id AND m.user_id = p.person_id AND m.agent_id = p.agent_id
   WHERE app.acting_chat_level(w.workspace_id) = 'write'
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

CREATE FUNCTION app.hold_agent_chat(ws uuid, person uuid, of_agent uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.workspace_member wm
    WHERE wm.workspace_id = ws AND wm.user_id IN (person, (SELECT a.user_id FROM app.agent a WHERE a.id = of_agent))
    ORDER BY wm.user_id FOR KEY SHARE;
  PERFORM 1 FROM app.agent a WHERE a.id = of_agent FOR SHARE;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.hold_agent_chat(uuid, uuid, uuid) FROM PUBLIC;

-- As before, also for a token that reads the channel. In the conversation of a person and an agent it holds the memberships
-- of both, of which an agent of the person has none, and the agent, so that whoever deletes that one waits.
CREATE OR REPLACE FUNCTION app.hold_chat_channel(channel uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_in boolean;
  talk  app.chat_with_agent;
BEGIN
  PERFORM 1 FROM app.chat_channel_member m
    WHERE m.channel_id = channel AND m.user_id = app.acting_account()
      AND (app.acting_token() IS NULL OR channel IN (SELECT app.readable_chat_channels())) FOR KEY SHARE;
  is_in := FOUND;
  PERFORM 1 FROM app.chat_direct_member m
    JOIN app.workspace_member wm ON wm.workspace_id = m.workspace_id AND wm.user_id IN (m.user_id, m.other_id)
    WHERE m.channel_id = channel AND m.user_id = app.acting_account() AND app.acting_token() IS NULL
    ORDER BY wm.user_id FOR KEY SHARE OF wm;
  SELECT m.* INTO talk FROM app.chat_with_agent m
   WHERE m.channel_id = channel
     AND ((app.acting_token() IS NULL AND m.user_id = app.acting_account()) OR m.agent_id = app.acting_agent());
  IF FOUND THEN
    PERFORM app.hold_agent_chat(talk.workspace_id, talk.user_id, talk.agent_id);
  END IF;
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

ALTER TABLE app.chat_with_agent ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_with_agent_select ON app.chat_with_agent FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
-- Only functions write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_with_agent FROM buketz_app;
-- The other devices of the person follow.
CREATE TRIGGER chat_with_agent_notify AFTER UPDATE ON app.chat_with_agent
  FOR EACH ROW WHEN ((OLD.read_position, OLD.hidden_through, OLD.notify_level)
    IS DISTINCT FROM (NEW.read_position, NEW.hidden_through, NEW.notify_level))
  EXECUTE FUNCTION app.notify_chat_reads();

-- As before, and the conversations with agents. For a token nothing is read, hidden or chosen, it only tells in which
-- channels its account is.
CREATE OR REPLACE VIEW app.own_chat_channel WITH (security_invoker = true) AS
  SELECT m.channel_id, m.workspace_id, m.user_id, m.manages,
         CASE WHEN (SELECT app.acting_token()) IS NULL THEN m.read_position END AS read_position, m.joined_at,
         false AS hidden, CASE WHEN (SELECT app.acting_token()) IS NULL THEN m.notify_level END AS notify_level
    FROM app.chat_channel_member m WHERE m.user_id = app.acting_account()
  UNION ALL
  SELECT c.id, c.workspace_id, app.acting_account(), false,
         CASE WHEN (SELECT app.acting_token()) IS NULL THEN COALESCE(s.read_position, 0) END, NULL::timestamptz,
         COALESCE(s.hidden, false),
         CASE WHEN (SELECT app.acting_token()) IS NULL THEN COALESCE(s.notify_level, 'mentions') END
    FROM app.chat_channel c
    LEFT JOIN app.chat_place_state s ON s.channel_id = c.id AND s.user_id = app.acting_account()
   WHERE c.place_id IS NOT NULL
  UNION ALL
  SELECT m.channel_id, m.workspace_id, m.user_id, false, m.read_position, NULL::timestamptz,
         COALESCE(h.last_position <= m.hidden_through, false), m.notify_level
    FROM app.chat_direct_member m JOIN app.chat_head h ON h.channel_id = m.channel_id
   WHERE m.user_id = app.acting_account()
  UNION ALL
  -- The policy leaves only those of the actor.
  SELECT m.channel_id, m.workspace_id, app.acting_account(), false,
         CASE WHEN (SELECT app.acting_token()) IS NULL THEN m.read_position END, NULL::timestamptz,
         (SELECT app.acting_token()) IS NULL AND COALESCE(h.last_position <= m.hidden_through, false),
         CASE WHEN (SELECT app.acting_token()) IS NULL THEN m.notify_level END
    FROM app.chat_with_agent m JOIN app.chat_head h ON h.channel_id = m.channel_id;

-- The next five as before, but only in person, and in the conversation with an agent as in a direct one.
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
  UPDATE app.chat_with_agent m SET read_position = LEAST(through, h.last_position)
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
     AND channel IN (SELECT app.readable_chat_channels());
  UPDATE app.chat_with_agent m SET hidden_through = CASE WHEN hide THEN h.last_position END
    FROM app.chat_head h
   WHERE h.channel_id = channel AND m.channel_id = channel AND m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND channel IN (SELECT app.readable_chat_channels())
$$;

CREATE OR REPLACE FUNCTION app.set_chat_notify_level(channel uuid, level text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_channel_member m SET notify_level = level
   WHERE m.channel_id = channel AND m.user_id = app.acting_account()
     AND app.acting_token() IS NULL AND channel IN (SELECT app.readable_chat_channels()) AND m.notify_level <> level;
  UPDATE app.chat_direct_member m SET notify_level = level
   WHERE m.channel_id = channel AND m.user_id = app.acting_account()
     AND app.acting_token() IS NULL AND channel IN (SELECT app.readable_chat_channels()) AND m.notify_level <> level;
  UPDATE app.chat_with_agent m SET notify_level = level
   WHERE m.channel_id = channel AND m.user_id = app.acting_account()
     AND app.acting_token() IS NULL AND channel IN (SELECT app.readable_chat_channels()) AND m.notify_level <> level;
  INSERT INTO app.chat_place_state (channel_id, workspace_id, user_id, notify_level)
    SELECT c.id, c.workspace_id, wm.user_id, level
      FROM app.chat_channel c
      JOIN app.workspace_member wm ON wm.workspace_id = c.workspace_id AND wm.user_id = app.acting_account()
     WHERE c.id = channel AND c.place_id IS NOT NULL AND app.acting_token() IS NULL
       AND c.id IN (SELECT app.readable_chat_channels())
       FOR KEY SHARE OF wm
    ON CONFLICT (channel_id, user_id) DO UPDATE SET notify_level = excluded.notify_level;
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

-- As before. An agent takes part for itself: its person neither begins to by that nor has read what the agent wrote. What a
-- person replies concerns the agents that take part, and among themselves they do not go on for ever.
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
  IF app.chat_thread_waits_for_person(thread) THEN
    RAISE EXCEPTION 'a person has to write in the thread first' USING ERRCODE = 'insufficient_privilege';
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
    PERFORM app.put_in_chat_inbox(message, ARRAY(SELECT t.agent_id FROM app.chat_thread_agent t WHERE t.thread_id = thread));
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

-- As before, and the person of a conversation with an agent.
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
            FROM (SELECT d.workspace_id, d.user_id FROM app.chat_direct_member d WHERE d.channel_id = channel AND d.shown
                  UNION ALL
                  SELECT g.workspace_id, g.user_id FROM app.chat_with_agent g WHERE g.channel_id = channel AND g.shown) m
            JOIN app.workspace_member wm ON wm.workspace_id = m.workspace_id AND wm.user_id = m.user_id) r
$$;

-- As before, but only people: for the agents see app.mentionable_agents_in_chat.
CREATE OR REPLACE FUNCTION app.mentionable_in_chat(channel uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id
    FROM app.chat_channel c
   CROSS JOIN LATERAL unnest(app.chat_channel_readers(c.id)) r (id)
    JOIN app.auth_user u ON u.id = r.id AND u.locked_at IS NULL AND NOT u.is_agent
   WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
     AND (c.place_id IS NOT NULL OR c.kind IN ('direct', 'agent') OR app.is_full_member(c.workspace_id, app.acting_account())
       OR EXISTS (SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = c.id AND m.user_id = u.id))
$$;

-- Whether an agent reads the chat of the workspace, or this channel, with any of its tokens. Asked as each of them, so that
-- it is the rule of app.readable_chat_channels itself and no second one. Internal, as it tells of any agent.
CREATE FUNCTION app.agent_reads_chat(of_agent uuid, ws uuid, channel uuid DEFAULT NULL) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT text := COALESCE(current_setting('buketz.acting_account', true), '');
  token   CONSTANT text := COALESCE(current_setting('buketz.acting_token', true), '');
  its     record;
  reads   boolean := false;
BEGIN
  FOR its IN SELECT t.id, t.user_id FROM app.api_token t
              WHERE t.agent_id = of_agent AND t.chat_level <> 'none' AND app.token_is_live(t.revoked_at, t.expires_at)
  LOOP
    PERFORM set_config('buketz.acting_account', its.user_id::text, true), set_config('buketz.acting_token', its.id::text, true);
    reads := CASE WHEN channel IS NULL THEN app.acting_chat_level(ws) <> 'none'
                  ELSE channel IN (SELECT app.readable_chat_channels()) END;
    EXIT WHEN reads;
  END LOOP;
  -- An error ends the statement, and with it what was set here.
  PERFORM set_config('buketz.acting_account', account, true), set_config('buketz.acting_token', token, true);
  RETURN reads;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.agent_reads_chat(uuid, uuid, uuid) FROM PUBLIC;

-- The agents that the actor can mention in the channel, or only these: its own, for an agent the others of its person, and
-- those of the workspace, as far as they read the channel.
-- shortcut: each agent is asked in turn, 200 with a token take half a second. Look only at those found by name when it is slow.
CREATE FUNCTION app.mentionable_agents_in_chat(channel uuid, among uuid[] DEFAULT NULL)
  RETURNS TABLE (agent_id uuid, name text, of_workspace boolean, running_until text)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 20
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.name, a.workspace_id IS NOT NULL, app.agent_runs_until(a.id, c.workspace_id)
    FROM app.chat_channel c
    JOIN app.agent a ON a.deleted_at IS NULL
         AND (a.workspace_id = c.workspace_id OR (a.workspace_id IS NULL AND a.user_id = app.acting_account()))
   WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
     AND (among IS NULL OR a.id = ANY (among)) AND a.id IS DISTINCT FROM app.acting_agent()
     AND app.agent_reads_chat(a.id, c.workspace_id, c.id)
$$;

-- The agents that a message mentions, beside app.chat_message_mention.
CREATE TABLE app.chat_mentioned_agent (
  message_id uuid NOT NULL REFERENCES app.chat_message (id) ON DELETE CASCADE,
  agent_id   uuid NOT NULL REFERENCES app.agent (id) ON DELETE CASCADE,
  -- That of the message, for the policy.
  channel_id uuid NOT NULL,
  PRIMARY KEY (message_id, agent_id)
);
CREATE INDEX chat_mentioned_agent_agent_idx ON app.chat_mentioned_agent (agent_id, channel_id);
ALTER TABLE app.chat_mentioned_agent ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_mentioned_agent_select ON app.chat_mentioned_agent FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
-- Only the functions below write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_mentioned_agent FROM buketz_app;

-- As app.change_chat_message does for the mentions of people.
CREATE FUNCTION app.forget_mentioned_agents() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.chat_mentioned_agent x WHERE x.message_id = NEW.id;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.forget_mentioned_agents() FROM PUBLIC;
CREATE TRIGGER chat_message_mentioned_agents AFTER UPDATE OF body ON app.chat_message
  FOR EACH ROW WHEN (OLD.body IS NOT NULL AND NEW.body IS NULL) EXECUTE FUNCTION app.forget_mentioned_agents();

-- The present name of an agent and whether it runs, for a channel where it is mentioned. Whoever reads that learns nothing
-- else of the agent.
CREATE FUNCTION app.mentioned_agent(of_agent uuid, channel uuid) RETURNS TABLE (name text, running_until text)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 1
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.name, app.agent_runs_until(a.id, (SELECT c.workspace_id FROM app.chat_channel c WHERE c.id = channel))
    FROM app.agent a
   WHERE a.id = of_agent
     AND EXISTS (SELECT 1 FROM app.chat_mentioned_agent x WHERE x.agent_id = of_agent AND x.channel_id = channel)
$$;

-- As before, for the message of an agent as well, which can mention its own person, and with the agents it mentions. It
-- concerns them from then on, but not when only agents have written there lately.
DROP FUNCTION app.set_chat_links(uuid, text[], uuid[], boolean[], uuid[]);
CREATE FUNCTION app.set_chat_links(
  message uuid, kinds text[], targets uuid[], short boolean[], mentioned uuid[], mentioned_agents uuid[] DEFAULT '{}'
)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  channel CONSTANT uuid := (SELECT m.channel_id FROM app.chat_message m WHERE m.id = message);
  written app.chat_message;
  people  uuid[];
  agents  uuid[];
  added   uuid[];
  added_agents uuid[];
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

  agents := CASE WHEN cardinality(mentioned_agents) = 0 THEN '{}' ELSE ARRAY(
    SELECT a.agent_id FROM app.mentionable_agents_in_chat(channel, mentioned_agents) a ORDER BY a.agent_id) END;
  DELETE FROM app.chat_mentioned_agent x WHERE x.message_id = message AND x.agent_id <> ALL (agents);
  WITH fresh AS (
    INSERT INTO app.chat_mentioned_agent AS x (message_id, agent_id, channel_id)
      SELECT message, a.id, channel FROM unnest(agents) a (id)
      ON CONFLICT DO NOTHING
      RETURNING x.agent_id
  )
  SELECT array_agg(f.agent_id) INTO added_agents FROM fresh f;
  IF added IS NULL AND added_agents IS NULL THEN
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
  INSERT INTO app.chat_thread_agent (thread_id, agent_id, channel_id)
    SELECT COALESCE(written.thread_id, message), a.id, channel FROM unnest(added_agents) a (id)
    ON CONFLICT DO NOTHING;
  IF written.agent_id IS NULL OR NOT app.only_agents_lately(channel, written.thread_id, message) THEN
    PERFORM app.put_in_chat_inbox(message, added_agents);
  END IF;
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
             'runningUntil',
             app.agent_runs_until(a.id, (SELECT c.workspace_id FROM app.chat_channel c WHERE c.id = channel)),
             'responsible', (SELECT json_build_object('id', r.id, 'name', r.name) FROM app.auth_user r
                              WHERE r.id = CASE WHEN a.workspace_id IS NULL THEN a.user_id ELSE a.responsible_id END)))
    FROM app.agent a JOIN app.auth_user u ON u.id = a.user_id
   WHERE a.id = of_agent
     AND (EXISTS (SELECT 1 FROM app.chat_message m WHERE m.agent_id = of_agent AND m.channel_id = channel)
       OR EXISTS (SELECT 1 FROM app.chat_reaction r WHERE r.agent_id = of_agent AND r.channel_id = channel)
       OR a.workspace_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = channel AND m.user_id = a.user_id))
$$;

-- As before, and the mention of an agent. There was none until now, so nothing is indexed anew.
CREATE OR REPLACE FUNCTION app.chat_search_text(body text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT regexp_replace(
    regexp_replace(normalize(body, NFC), '\[(@[^]]*)\]\(buketz:(?:account|agent)/[0-9a-f-]{36}\)', '\1', 'gi'),
    ':ref\[[^]]*\]\{[^}]*\}|(?:https?:/)?/[^\s<>()]*[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[^\s<>()]*', '[…]', 'gi')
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

-- ------------------------------------------------------------------------------------- opening a conversation with an agent

-- The agents that the acting person can write to in the workspace. reachable: whether any of its tokens reads the chat there
-- now. Without one it still finds the messages once it has.
CREATE FUNCTION app.agents_to_write_to(ws uuid)
  RETURNS TABLE (agent_id uuid, name text, of_workspace boolean, reachable boolean, running_until text)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 20
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.name, a.workspace_id IS NOT NULL, app.agent_reads_chat(a.id, ws), app.agent_runs_until(a.id, ws)
    FROM app.agent_chat_pairs(ws, ARRAY[app.acting_account()], NULL) p JOIN app.agent a ON a.id = p.agent_id
   WHERE app.acting_token() IS NULL
$$;

-- The agent of a conversation, for its person in its session. It keeps its name once it is deleted.
CREATE FUNCTION app.agent_of_chat(channel uuid) RETURNS json
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT json_build_object(
           'id', a.id, 'name', a.name, 'deleted', a.deleted_at IS NOT NULL, 'workspaceAgent', a.workspace_id IS NOT NULL,
           'reachable', app.agent_reads_chat(a.id, m.workspace_id), 'runningUntil', app.agent_runs_until(a.id, m.workspace_id))
    FROM app.chat_with_agent m JOIN app.agent a ON a.id = m.agent_id
   WHERE m.channel_id = channel AND m.user_id = app.acting_account() AND m.shown AND app.acting_token() IS NULL
$$;
-- Its name alone.
CREATE FUNCTION app.agent_chat_name(channel uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.name FROM app.chat_with_agent m JOIN app.agent a ON a.id = m.agent_id
   WHERE m.channel_id = channel AND m.user_id = app.acting_account() AND m.shown AND app.acting_token() IS NULL
$$;

-- As app.show_direct_chat, for one of the two or both. No entry tells an agent of it. Internal.
CREATE FUNCTION app.show_agent_chat(channel uuid, to_person boolean, to_agent boolean) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_with_agent m SET shown_to_agent = true WHERE m.channel_id = channel AND to_agent AND NOT m.shown_to_agent;
  WITH told AS (
    UPDATE app.chat_with_agent m SET shown = true WHERE m.channel_id = channel AND to_person AND NOT m.shown
    RETURNING m.workspace_id, m.user_id
  )
  SELECT app.append_chat_access(t.workspace_id, 'access_gained', ARRAY[channel], ARRAY[t.user_id]) FROM told t
$$;
REVOKE EXECUTE ON FUNCTION app.show_agent_chat(uuid, boolean, boolean) FROM PUBLIC;

-- The conversation of the acting person with an agent, a new one when there is none, as app.open_direct_chat. An agent names
-- itself and begins one only with whoever answers for it: its person, or who looks after an agent of the workspace. Null when
-- the two cannot write to each other and the actor reads none with it already, whatever the reason.
CREATE FUNCTION app.open_agent_chat(ws uuid, of_agent uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  in_person CONSTANT boolean := app.acting_token() IS NULL;
  person    uuid := app.acting_account();
  channel   uuid;
BEGIN
  IF NOT in_person THEN
    SELECT CASE WHEN a.workspace_id IS NULL THEN a.user_id ELSE a.responsible_id END INTO person
      FROM app.agent a WHERE a.id = of_agent AND a.id = app.acting_agent();
    IF person IS NULL OR app.acting_chat_level(ws) <> 'write' THEN
      RETURN NULL;
    END IF;
  END IF;
  SELECT m.channel_id INTO channel FROM app.chat_with_agent m
   WHERE m.user_id = person AND m.workspace_id = ws AND m.agent_id = of_agent
     AND m.channel_id IN (SELECT app.readable_chat_channels());
  IF FOUND THEN
    RETURN channel;
  END IF;
  -- Before anything is locked: nobody holds up an agent that it does not know.
  IF NOT EXISTS (SELECT 1 FROM app.agent_chat_pairs(ws, ARRAY[person], ARRAY[of_agent])) THEN
    RETURN NULL;
  END IF;
  PERFORM app.hold_agent_chat(ws, person, of_agent);
  IF NOT EXISTS (SELECT 1 FROM app.agent_chat_pairs(ws, ARRAY[person], ARRAY[of_agent])) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('agent-chat:' || ws || ' ' || person || ' ' || of_agent, 0));
  -- A statement of its own sees what the other one did who held it before.
  SELECT m.channel_id INTO channel FROM app.chat_with_agent m
   WHERE m.user_id = person AND m.workspace_id = ws AND m.agent_id = of_agent;
  IF NOT FOUND THEN
    INSERT INTO app.chat_channel (workspace_id, kind) VALUES (ws, 'agent') RETURNING id INTO channel;
    INSERT INTO app.chat_with_agent (channel_id, workspace_id, user_id, agent_id) VALUES (channel, ws, person, of_agent);
  END IF;
  PERFORM app.show_agent_chat(channel, in_person, NOT in_person);
  RETURN channel;
END;
$$;

-- With the first message the other one learns of the conversation.
CREATE FUNCTION app.begin_agent_chat() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.show_agent_chat(NEW.channel_id, true, true);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.begin_agent_chat() FROM PUBLIC;
CREATE TRIGGER chat_head_first_message_agent AFTER UPDATE OF last_position ON app.chat_head
  FOR EACH ROW WHEN (OLD.last_position = 0 AND NEW.last_position > 0) EXECUTE FUNCTION app.begin_agent_chat();

-- ------------------------------------------------------------------------------------- what becomes of the two

-- As before, and the conversations with agents, by the account of the person or of an agent of the workspace.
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
                    WHERE m.user_id = ANY (accounts) AND (ws IS NULL OR m.workspace_id = ws)
                   UNION ALL
                   SELECT m.channel_id FROM app.chat_with_agent m
                    WHERE m.user_id = ANY (accounts) AND (ws IS NULL OR m.workspace_id = ws)
                   UNION ALL
                   SELECT m.channel_id FROM app.agent a JOIN app.chat_with_agent m ON m.agent_id = a.id
                    WHERE a.user_id = ANY (accounts) AND a.workspace_id IS NOT NULL AND (ws IS NULL OR m.workspace_id = ws))
    ORDER BY c.id FOR NO KEY UPDATE;
END;
$$;

-- As before, and those with agents in the same way. An agent of the workspace is followed here by its account.
CREATE OR REPLACE FUNCTION app.tell_direct_chats(ws uuid, account uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.append_changes(ws, NULL, 'chat_channel_member', 'upsert', ARRAY(
    SELECT m.channel_id FROM app.chat_direct_member m WHERE m.user_id = account AND m.workspace_id = ws
    UNION ALL
    SELECT m.channel_id FROM app.chat_with_agent m WHERE m.user_id = account AND m.workspace_id = ws
    UNION ALL
    SELECT m.channel_id FROM app.agent a JOIN app.chat_with_agent m ON m.agent_id = a.id
     WHERE a.user_id = account AND a.workspace_id = ws
     ORDER BY 1), '{}')
$$;

-- As before, and with an agent of the workspace, where only the person can be the guest who counts.
CREATE OR REPLACE FUNCTION app.follow_access_in_direct_chats() RETURNS trigger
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
            CROSS JOIN LATERAL (
              SELECT d.channel_id, d.workspace_id, ARRAY[d.user_id, d.other_id] AS people FROM app.chat_direct_member d
               WHERE d.user_id = a.account_id
              UNION ALL
              SELECT g.channel_id, g.workspace_id, ARRAY[g.user_id] FROM app.chat_with_agent g
               WHERE g.user_id = a.account_id
              UNION ALL
              SELECT g.channel_id, g.workspace_id, ARRAY[g.user_id]
                FROM app.agent x JOIN app.chat_with_agent g ON g.agent_id = x.id
               WHERE x.user_id = a.account_id AND x.workspace_id IS NOT NULL) m
            WHERE m.workspace_id = a.workspace_id
              AND a.kind IN ('access_gained', 'access_lost') AND a.object_type <> 'workspace'
              AND COALESCE(c.kind NOT IN ('direct', 'agent'), true)
              AND (c.is_general OR EXISTS (
                SELECT 1 FROM app.workspace_member wm
                 WHERE wm.workspace_id = m.workspace_id AND wm.user_id = ANY (m.people)
                   AND NOT EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id)))
            GROUP BY m.workspace_id) t;
  RETURN NULL;
END;
$$;

-- An agent that is deleted or gets or loses a token for the chat: its people see at once whether it can be written to and
-- whether it reads. At the end of the transaction, which locks more after them. That a token expires nobody tells.
CREATE FUNCTION app.follow_agent_in_chats() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its CONSTANT uuid := to_jsonb(NEW) ->> TG_ARGV[0];
BEGIN
  PERFORM app.append_changes(t.workspace_id, NULL, 'chat_channel_member', 'upsert', t.channels, '{}')
     FROM (SELECT m.workspace_id, array_agg(m.channel_id ORDER BY m.channel_id) AS channels
             FROM app.chat_with_agent m WHERE m.agent_id = its GROUP BY m.workspace_id ORDER BY m.workspace_id) t;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.follow_agent_in_chats() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER agent_chats AFTER UPDATE OF deleted_at ON app.agent
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.follow_agent_in_chats('id');
CREATE CONSTRAINT TRIGGER api_token_chats_added AFTER INSERT ON app.api_token
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.chat_level <> 'none') EXECUTE FUNCTION app.follow_agent_in_chats('agent_id');
CREATE CONSTRAINT TRIGGER api_token_chats_changed AFTER UPDATE ON app.api_token
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN ((OLD.chat_level <> 'none' OR NEW.chat_level <> 'none')
    AND (OLD.chat_level, OLD.revoked_at, OLD.expires_at, OLD.workspace_ids)
        IS DISTINCT FROM (NEW.chat_level, NEW.revoked_at, NEW.expires_at, NEW.workspace_ids))
  EXECUTE FUNCTION app.follow_agent_in_chats('agent_id');

-- ------------------------------------------------------------------------------------- what the person is told

-- What an agent writes concerns its own person like the message of somebody else, and a conversation with an agent is a
-- direct one for the person. No agent is told anything here.

-- As before, and nothing for what the person writes to an agent.
CREATE OR REPLACE FUNCTION app.note_chat_message() RETURNS trigger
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
  IF target.kind = 'agent' AND NEW.agent_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NEW.thread_id IS NOT NULL OR target.kind IN ('direct', 'agent')
     OR EXISTS (SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = NEW.channel_id AND m.notify_level = 'all')
     OR EXISTS (SELECT 1 FROM app.chat_place_state s WHERE s.channel_id = NEW.channel_id AND s.notify_level = 'all') THEN
    PERFORM app.queue_chat_notice(NEW.id, target.workspace_id, interval '15 seconds');
  END IF;
  RETURN NULL;
END;
$$;

-- As before, and in the conversation with an agent, whoever of the two begins.
CREATE OR REPLACE FUNCTION app.share_direct_thread() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
    SELECT NEW.thread_id, d.other_id, NEW.channel_id, GREATEST(NEW.read_position - 1, 0)
      FROM app.chat_direct_member d
     WHERE d.channel_id = NEW.channel_id AND d.user_id = NEW.user_id AND d.user_id = app.acting_account()
    ON CONFLICT DO NOTHING;
  INSERT INTO app.chat_thread_agent (thread_id, agent_id, channel_id)
    SELECT NEW.thread_id, g.agent_id, NEW.channel_id
      FROM app.chat_with_agent g
     WHERE g.channel_id = NEW.channel_id AND g.user_id = NEW.user_id AND g.user_id = app.acting_account()
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;

CREATE FUNCTION app.share_agent_thread() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
    SELECT NEW.thread_id, g.user_id, NEW.channel_id, GREATEST(t.last_position - 1, 0)
      FROM app.chat_with_agent g JOIN app.chat_thread t ON t.id = NEW.thread_id
     WHERE g.channel_id = NEW.channel_id AND g.agent_id = NEW.agent_id AND g.agent_id = app.acting_agent()
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_thread_agent_person AFTER INSERT ON app.chat_thread_agent
  FOR EACH ROW EXECUTE FUNCTION app.share_agent_thread();
REVOKE EXECUTE ON FUNCTION app.share_agent_thread() FROM PUBLIC;

CREATE TRIGGER chat_with_agent_read_notifications AFTER UPDATE OF read_position ON app.chat_with_agent
  FOR EACH ROW WHEN (OLD.read_position < NEW.read_position) EXECUTE FUNCTION app.read_chat_notifications();

-- As before, and for a conversation with an agent.
CREATE OR REPLACE FUNCTION app.chat_notify_level(channel uuid, account uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN c.place_id IS NOT NULL
              THEN COALESCE((SELECT s.notify_level FROM app.chat_place_state s
                              WHERE s.channel_id = c.id AND s.user_id = account), 'mentions')
              ELSE COALESCE((SELECT m.notify_level FROM app.chat_channel_member m
                              WHERE m.channel_id = c.id AND m.user_id = account),
                            (SELECT d.notify_level FROM app.chat_direct_member d
                              WHERE d.channel_id = c.id AND d.user_id = account),
                            (SELECT g.notify_level FROM app.chat_with_agent g
                              WHERE g.channel_id = c.id AND g.user_id = account)) END
    FROM app.chat_channel c WHERE c.id = channel
$$;

-- As before, and the person of a conversation with an agent. Only what the account wrote itself does not concern it.
CREATE OR REPLACE FUNCTION app.chat_message_recipients(message uuid) RETURNS TABLE (account_id uuid, event text)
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
     SELECT g.user_id, 'chat_direct' FROM app.chat_with_agent g
      WHERE g.channel_id = m.channel_id AND m.deleted_at IS NULL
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
   WHERE m.id = message AND (r.user_id IS DISTINCT FROM m.created_by OR m.agent_id IS NOT NULL)
   ORDER BY r.user_id, app.chat_event_rank(r.what);
  RETURN QUERY
  SELECT n.account_id, n.event FROM app.notification n JOIN app.chat_message m ON m.id = n.chat_message_id
   WHERE n.chat_message_id = message AND m.deleted_at IS NOT NULL AND n.read_at IS NULL;
END;
$$;

-- As before, with the same rule and the agent as the one who acted.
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

-- ------------------------------------------------------------------------------------- files

-- As before, but a token reads what is attached to a message and released, not what its person has not sent or what only
-- its person may see before the scan.
CREATE OR REPLACE FUNCTION app.sees_chat_file(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.file f JOIN app.chat_message_file a ON a.file_id = f.id
     WHERE f.id = target AND f.channel_id IN (SELECT app.readable_chat_channels())
       AND (f.only_for IS NULL OR (f.only_for = app.acting_account() AND app.acting_token() IS NULL))
       AND (a.message_id IS NOT NULL OR (f.created_by = app.acting_account() AND app.acting_token() IS NULL)))
$$;

-- As before, but only in person: what a token attached would be a file of its person, and in the place of a channel
-- beyond its level there. app.attach_chat_files asks this as well.
CREATE OR REPLACE FUNCTION app.may_attach_chat_files(channel uuid, files uuid[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND count(*) = cardinality(files)
    FROM app.chat_message_file a JOIN app.file f ON f.id = a.file_id
   WHERE a.file_id = ANY (files) AND a.channel_id = channel AND f.channel_id = channel AND a.message_id IS NULL
     AND f.created_by = app.acting_account() AND channel IN (SELECT app.readable_chat_channels())
$$;

-- ------------------------------------------------------------------------------------- the end

-- As before, and the conversations of a deleted account with agents that read nothing any more: its own, and deleted ones.
CREATE OR REPLACE FUNCTION app.abandoned_direct_chats() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.channel_id
    FROM app.auth_user u
    JOIN app.chat_direct_member m ON m.user_id = u.id AND m.user_id < m.other_id
    JOIN app.auth_user o ON o.id = m.other_id AND o.deleted_at IS NOT NULL
   WHERE u.deleted_at IS NOT NULL
  UNION ALL
  SELECT m.channel_id
    FROM app.auth_user u
    JOIN app.chat_with_agent m ON m.user_id = u.id
    JOIN app.agent a ON a.id = m.agent_id AND (a.workspace_id IS NULL OR a.deleted_at IS NOT NULL)
   WHERE u.deleted_at IS NOT NULL
$$;

-- As before, and an abandoned conversation with an agent.
CREATE OR REPLACE FUNCTION app.purge_chat_channel(channel uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.chat_channel;
  files  uuid[];
BEGIN
  PERFORM app.only_for_worker();
  -- Before the audit log, as everywhere.
  PERFORM 1 FROM app.workspace w
    WHERE w.id = (SELECT c.workspace_id FROM app.chat_channel c WHERE c.id = channel) FOR KEY SHARE;
  SELECT c.* INTO target FROM app.chat_channel c
   WHERE c.id = channel
     AND CASE WHEN c.kind IN ('direct', 'agent') THEN c.id IN (SELECT app.abandoned_direct_chats())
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
  files := ARRAY(SELECT f.id FROM app.file f WHERE f.channel_id = channel LIMIT 400);
  IF cardinality(files) > 0 THEN
    PERFORM app.delete_chat_files(files);
    RETURN true;
  END IF;
  IF app.purge_rows(ARRAY[['chat_message', 'x.channel_id = ANY ($1)']], ARRAY[channel], 2000) THEN
    RETURN true;
  END IF;
  DELETE FROM app.chat_channel c WHERE c.id = channel;
  RETURN false;
END;
$$;

-- ------------------------------------------------------------------------------------- the inbox of an agent

-- What concerns an agent in the chat of a workspace, from all channels in one sequence: what its person writes in their
-- conversation, where it is mentioned, and what people reply in threads that it takes part in. What another agent writes
-- concerns it by a mention alone. The rights count when it is read, see src/lib/chat/inbox.ts.
CREATE TABLE app.chat_inbox (
  agent_id        uuid   NOT NULL REFERENCES app.agent (id) ON DELETE CASCADE,
  workspace_id    uuid   NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  last_seq        bigint NOT NULL,
  -- Up to where the agent has confirmed, with whichever of its tokens.
  read_through    bigint NOT NULL DEFAULT 0,
  -- Up to where entries may be missing, because the worker has deleted old ones.
  removed_through bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, workspace_id)
) WITH (fillfactor = 80);
CREATE INDEX chat_inbox_workspace_idx ON app.chat_inbox (workspace_id);
CREATE TABLE app.chat_inbox_entry (
  message_id   uuid        NOT NULL REFERENCES app.chat_message (id) ON DELETE CASCADE,
  agent_id     uuid        NOT NULL REFERENCES app.agent (id) ON DELETE CASCADE,
  -- Those of the message, the channel for the policy.
  workspace_id uuid        NOT NULL,
  channel_id   uuid        NOT NULL,
  -- Null until the end of the transaction.
  seq          bigint,
  told_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (message_id, agent_id),
  UNIQUE (agent_id, workspace_id, seq)
) WITH (fillfactor = 80);
CREATE INDEX chat_inbox_entry_waiting_idx ON app.chat_inbox_entry (agent_id, workspace_id) WHERE seq IS NULL;
CREATE INDEX chat_inbox_entry_told_idx ON app.chat_inbox_entry (told_at);
ALTER TABLE app.chat_inbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_inbox_select ON app.chat_inbox FOR SELECT USING (agent_id = (SELECT app.acting_agent()));
ALTER TABLE app.chat_inbox_entry ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_inbox_entry_select ON app.chat_inbox_entry FOR SELECT
  USING (agent_id = (SELECT app.acting_agent()) AND channel_id IN (SELECT app.readable_chat_channels()));
-- Only the functions below write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_inbox, app.chat_inbox_entry FROM buketz_app;

-- Gives what this transaction has put into inboxes its numbers. At its very end and in the order of the agents: whoever
-- writes in one channel holds up nobody in another one for longer than the commit, no number appears before an earlier one,
-- and no two wait for each other. The first call does it for all. Wakes the calls that wait for the agent, naming it and
-- the workspace and nothing else.
CREATE FUNCTION app.number_chat_inbox() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  part record;
  last bigint;
BEGIN
  FOR part IN
    -- Nobody else sees one without a number.
    SELECT e.agent_id, e.workspace_id, array_agg(e.message_id ORDER BY e.told_at, e.message_id) AS messages
      FROM app.chat_inbox_entry e WHERE e.seq IS NULL
     GROUP BY e.agent_id, e.workspace_id ORDER BY e.agent_id, e.workspace_id
  LOOP
    INSERT INTO app.chat_inbox AS b (agent_id, workspace_id, last_seq)
      VALUES (part.agent_id, part.workspace_id, cardinality(part.messages))
      ON CONFLICT (agent_id, workspace_id) DO UPDATE SET last_seq = b.last_seq + excluded.last_seq
      RETURNING b.last_seq INTO last;
    UPDATE app.chat_inbox_entry e SET seq = last - cardinality(part.messages) + o.n
      FROM unnest(part.messages) WITH ORDINALITY o (id, n)
     WHERE e.message_id = o.id AND e.agent_id = part.agent_id;
    PERFORM pg_notify('buketz_chat', part.agent_id || ' ' || part.workspace_id);
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER chat_inbox_entry_number AFTER INSERT OR UPDATE OF seq ON app.chat_inbox_entry
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.seq IS NULL) EXECUTE FUNCTION app.number_chat_inbox();

-- That the message concerns these agents, its author left out. One that an inbox holds already, as when a mention is added
-- to it later, comes once more when a person did that. An agent wakes another one with a message only once, whatever it does
-- to the text. Internal.
CREATE FUNCTION app.put_in_chat_inbox(message uuid, agents uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.chat_inbox_entry AS e (message_id, agent_id, workspace_id, channel_id)
    SELECT m.id, a.id, h.workspace_id, h.channel_id
      FROM app.chat_message m
      JOIN app.chat_head h ON h.channel_id = m.channel_id
      JOIN app.agent a ON a.id = ANY (agents) AND a.deleted_at IS NULL AND a.id IS DISTINCT FROM m.agent_id
     WHERE m.id = message
    ON CONFLICT (message_id, agent_id) DO UPDATE SET seq = NULL, told_at = excluded.told_at
     WHERE e.seq IS NOT NULL AND app.acting_agent() IS NULL
$$;

-- What a person writes in its conversation with an agent. The replies there follow in app.write_chat_reply.
CREATE FUNCTION app.tell_agent_of_message() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.put_in_chat_inbox(NEW.id, ARRAY[g.agent_id]) FROM app.chat_with_agent g WHERE g.channel_id = NEW.channel_id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_message_inbox AFTER INSERT ON app.chat_message
  FOR EACH ROW WHEN (NEW.thread_id IS NULL AND NEW.agent_id IS NULL AND NEW.body IS NOT NULL)
  EXECUTE FUNCTION app.tell_agent_of_message();

-- Whether the last ten messages are from agents, in a thread or, without one, among those of the channel, without the one
-- besides. The message that a thread hangs on belongs to it. beyond: goes on before that one, so that agents that always
-- begin a new thread come to an end as well. What a person has deleted counts as not written, what an agent has deleted
-- counts.
CREATE FUNCTION app.only_agents_lately(channel uuid, thread uuid, besides uuid, beyond boolean DEFAULT true) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH upto AS MATERIALIZED (
    SELECT CASE WHEN thread IS NULL THEN 9223372036854775807
                ELSE (SELECT f.position FROM app.chat_message f WHERE f.id = thread) END AS position
  ), lately AS (
    (SELECT m.agent_id, 1 AS part, m.thread_position AS place
       FROM app.chat_message m
      WHERE m.thread_id = thread AND m.id IS DISTINCT FROM besides AND (m.agent_id IS NOT NULL OR m.deleted_at IS NULL)
      ORDER BY m.thread_position DESC LIMIT 10)
    UNION ALL
    (SELECT m.agent_id, 2, m.position
       FROM app.chat_message m
      WHERE m.channel_id = channel AND m.position <= (SELECT u.position FROM upto u)
        AND m.position >= CASE WHEN beyond THEN 1 ELSE (SELECT u.position FROM upto u) END
        AND m.id IS DISTINCT FROM besides AND (m.agent_id IS NOT NULL OR m.deleted_at IS NULL)
      ORDER BY m.position DESC LIMIT 10)
    ORDER BY part, place DESC LIMIT 10
  )
  SELECT count(*) = 10 AND bool_and(l.agent_id IS NOT NULL) FROM lately l
$$;

-- Whether the thread takes no more from an agent until a person writes there. Not in the conversation of a person and an
-- agent, where the two are alone. Ask it while the channel is held.
CREATE FUNCTION app.chat_thread_waits_for_person(thread uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_agent() IS NOT NULL AND EXISTS (
    SELECT 1 FROM app.chat_message m JOIN app.chat_channel c ON c.id = m.channel_id AND c.kind <> 'agent'
     WHERE m.id = thread AND c.id IN (SELECT app.readable_chat_channels())
       AND app.only_agents_lately(c.id, thread, NULL, false))
$$;
REVOKE EXECUTE ON FUNCTION app.number_chat_inbox(), app.put_in_chat_inbox(uuid, uuid[]), app.tell_agent_of_message(),
  app.only_agents_lately(uuid, uuid, uuid, boolean) FROM PUBLIC;

-- The acting agent has dealt with everything up to here. Never goes back.
CREATE FUNCTION app.confirm_chat_inbox(ws uuid, through bigint) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_inbox b SET read_through = LEAST(through, b.last_seq)
   WHERE b.agent_id = app.acting_agent() AND b.workspace_id = ws AND b.read_through < LEAST(through, b.last_seq)
     AND app.sees_workspace_chat(ws)
$$;

-- Removes entries older than 30 days. Whoever writes changes an entry before its inbox, so nobody is waited for here before
-- the inboxes, which are locked in the same order as there.
CREATE FUNCTION app.delete_old_chat_inbox_entries() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  part record;
BEGIN
  PERFORM app.only_for_worker();
  FOR part IN
    WITH gone AS (
      DELETE FROM app.chat_inbox_entry e WHERE e.ctid IN (
        SELECT o.ctid FROM app.chat_inbox_entry o WHERE o.told_at < now() - interval '30 days' FOR UPDATE SKIP LOCKED)
      RETURNING e.agent_id, e.workspace_id, e.seq
    )
    SELECT g.agent_id, g.workspace_id, max(g.seq) AS through FROM gone g GROUP BY 1, 2 ORDER BY 1, 2
  LOOP
    UPDATE app.chat_inbox b SET removed_through = GREATEST(b.removed_through, part.through)
     WHERE b.agent_id = part.agent_id AND b.workspace_id = part.workspace_id;
  END LOOP;
END;
$$;

-- ------------------------------------------------------------------------------------- telling who runs

-- Of these agents those that run and that the acting person can see in the chat of the workspace: whom it can write to, and
-- who has written, is mentioned or is in a channel that it reads. For its streams.
CREATE FUNCTION app.running_chat_agents(ws uuid, agents uuid[]) RETURNS TABLE (agent_id uuid, running_until text)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 5
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH known AS MATERIALIZED (
    SELECT c.id FROM app.chat_channel c WHERE c.workspace_id = ws AND c.id IN (SELECT app.readable_chat_channels())
  )
  SELECT a.id, r.until
    FROM app.agent a CROSS JOIN LATERAL (SELECT app.agent_runs_until(a.id, ws) AS until) r
   WHERE a.id = ANY (agents) AND app.acting_token() IS NULL AND r.until IS NOT NULL
     AND (a.id IN (SELECT p.agent_id FROM app.agent_chat_pairs(ws, ARRAY[app.acting_account()], agents) p)
       OR EXISTS (
         SELECT 1 FROM known k
          WHERE EXISTS (SELECT 1 FROM app.chat_message m WHERE m.agent_id = a.id AND m.channel_id = k.id)
             OR EXISTS (SELECT 1 FROM app.chat_mentioned_agent n WHERE n.agent_id = a.id AND n.channel_id = k.id)
             OR (a.workspace_id IS NOT NULL
               AND EXISTS (SELECT 1 FROM app.chat_channel_member i WHERE i.user_id = a.user_id AND i.channel_id = k.id))))
$$;

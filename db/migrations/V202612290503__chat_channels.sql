-- Channels of a workspace and who is in them. An open one is there for everybody in the workspace but its guests, a
-- private one for nobody but those in it, not even for an owner. To a token no channel exists at all, whatever its
-- account may see.
--
-- Whatever changes a channel or who is in it holds the row of the channel first, several in the order of their ids,
-- then the membership in the workspace of whom it concerns, and the sequence of changes last.

CREATE TABLE app.chat_channel (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Never changes: opening a private one would show what was written in confidence.
  kind                text        NOT NULL CHECK (kind IN ('open', 'private')),
  -- The one that everybody but the guests is in, without a way out.
  is_general          boolean     NOT NULL DEFAULT false,
  -- Not unique: a refusal would tell of a private one.
  name                text        NOT NULL CHECK (btrim(name) <> ''),
  description         text        NOT NULL DEFAULT '',
  version             integer     NOT NULL DEFAULT 1,
  created_by          uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  archived_at         timestamptz,
  deleted_at          timestamptz,
  deleted_by          uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  purge_started_at    timestamptz,
  -- Who left a private one last and thereby put it into the trash: the only one who can take it back.
  last_member_id      uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  last_member_invited boolean     NOT NULL DEFAULT false,
  UNIQUE (id, workspace_id),
  CHECK (NOT is_general OR (kind = 'open' AND archived_at IS NULL AND deleted_at IS NULL))
);
CREATE INDEX chat_channel_name_idx ON app.chat_channel (workspace_id, lower(name), id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX chat_channel_general_idx ON app.chat_channel (workspace_id) WHERE is_general;
CREATE INDEX chat_channel_trash_idx ON app.chat_channel (workspace_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX chat_channel_last_member_idx ON app.chat_channel (last_member_id) WHERE last_member_id IS NOT NULL;

CREATE TABLE app.chat_channel_member (
  channel_id   uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  user_id      uuid        NOT NULL,
  manages      boolean     NOT NULL DEFAULT false,
  -- By somebody else. A guest is only in channels of this kind.
  invited      boolean     NOT NULL DEFAULT false,
  joined_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id),
  FOREIGN KEY (channel_id, workspace_id) REFERENCES app.chat_channel (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX chat_channel_member_account_idx ON app.chat_channel_member (user_id, workspace_id) INCLUDE (channel_id);

-- What there is already, also in deleted workspaces that can still be taken back.
INSERT INTO app.chat_channel (workspace_id, kind, is_general, name)
  SELECT w.id, 'open', true, 'allgemein' FROM app.workspace w;
INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id)
  SELECT c.id, wm.workspace_id, wm.user_id
    FROM app.workspace_member wm JOIN app.chat_channel c ON c.workspace_id = wm.workspace_id AND c.is_general
   WHERE EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id);

ALTER TABLE app.chat_channel ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.chat_channel_member ENABLE ROW LEVEL SECURITY;

-- The rest follows from the functions below.
REVOKE INSERT, UPDATE, DELETE ON app.chat_channel FROM buketz_app;
GRANT INSERT (id, workspace_id, kind, name, description, created_by), UPDATE (name, description, archived_at)
  ON app.chat_channel TO buketz_app;
REVOKE INSERT, UPDATE ON app.chat_channel_member FROM buketz_app;
GRANT INSERT (channel_id, workspace_id, user_id, invited), UPDATE (manages) ON app.chat_channel_member TO buketz_app;

-- A member of the workspace who is no guest. Whoever holds no right at all there is a guest, whatever the role is
-- called.
CREATE FUNCTION app.is_full_member(ws uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_member m JOIN app.role_permission rp ON rp.role_id = m.role_id
     WHERE m.workspace_id = ws AND m.user_id = account)
$$;

-- The channels that the acting account may read, those in the trash left out.
CREATE FUNCTION app.readable_chat_channels() RETURNS SETOF uuid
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
  SELECT c.id
    FROM own
    JOIN app.chat_channel c ON c.workspace_id = own.workspace_id AND c.deleted_at IS NULL
    LEFT JOIN app.chat_channel_member m ON m.channel_id = c.id AND m.user_id = own.user_id
   WHERE (c.kind = 'open' AND own.is_full) OR (m.user_id IS NOT NULL AND (own.is_full OR m.invited))
$$;

-- The channels in the trash that the acting account may take back: whoever managed one, of the open ones also whoever
-- manages the settings, and the last one who left a private one.
CREATE FUNCTION app.restorable_chat_channels() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH own AS MATERIALIZED (
    SELECT wm.workspace_id, wm.user_id,
           EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id) AS is_full,
           app.has_workspace_permission(wm.workspace_id, 'workspace_settings.manage') AS has_settings
      FROM app.workspace_member wm
     WHERE wm.user_id = app.acting_account() AND app.acting_token() IS NULL
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = wm.workspace_id)
  )
  SELECT c.id
    FROM own
    JOIN app.chat_channel c ON c.workspace_id = own.workspace_id
    LEFT JOIN app.chat_channel_member m ON m.channel_id = c.id AND m.user_id = own.user_id
   WHERE c.deleted_at IS NOT NULL AND c.purge_started_at IS NULL AND app.trash_until(c.workspace_id, c.deleted_at) > now()
     AND ((c.kind = 'open' AND own.has_settings)
       OR (m.manages AND (own.is_full OR m.invited))
       OR (c.last_member_id = own.user_id AND (own.is_full OR c.last_member_invited)))
$$;

-- Whether the acting account manages a channel that is not in the trash.
CREATE FUNCTION app.manages_chat_channel(channel uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.chat_channel c
     WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
       AND ((c.kind = 'open' AND app.has_workspace_permission(c.workspace_id, 'workspace_settings.manage'))
         OR EXISTS (SELECT 1 FROM app.chat_channel_member m
                     WHERE m.channel_id = c.id AND m.user_id = app.acting_account() AND m.manages)))
$$;

-- Joining an open channel, or inviting somebody else: into an open one everybody in it but guests, into a private one
-- whoever manages it. Nobody in either way into one that is archived or that everybody is in anyway.
CREATE FUNCTION app.may_add_chat_member(channel uuid, account uuid, by_invitation boolean) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.chat_channel c
     WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
       AND c.archived_at IS NULL AND NOT c.is_general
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

CREATE POLICY chat_channel_select ON app.chat_channel FOR SELECT
  USING (deleted_at IS NULL AND id IN (SELECT app.readable_chat_channels()));
-- Only for the operations of the trash.
CREATE POLICY chat_channel_trash_select ON app.chat_channel FOR SELECT
  USING ((SELECT current_setting('buketz.chat_trash', true)) = 'on'
    AND deleted_at IS NOT NULL AND id IN (SELECT app.restorable_chat_channels()));
CREATE POLICY chat_channel_insert ON app.chat_channel FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND app.is_workspace_member(workspace_id)
    AND app.is_full_member(workspace_id, app.acting_account()) AND created_by = app.acting_account());
CREATE POLICY chat_channel_update ON app.chat_channel FOR UPDATE
  USING (deleted_at IS NULL AND app.manages_chat_channel(id))
  WITH CHECK (deleted_at IS NULL AND app.manages_chat_channel(id));

CREATE POLICY chat_channel_member_select ON app.chat_channel_member FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
CREATE POLICY chat_channel_member_insert ON app.chat_channel_member FOR INSERT
  WITH CHECK (app.may_add_chat_member(channel_id, user_id, invited));
CREATE POLICY chat_channel_member_update ON app.chat_channel_member FOR UPDATE
  USING (app.manages_chat_channel(channel_id)) WITH CHECK (app.manages_chat_channel(channel_id));
CREATE POLICY chat_channel_member_delete ON app.chat_channel_member FOR DELETE
  USING ((user_id = app.acting_account() OR app.manages_chat_channel(channel_id))
    AND NOT EXISTS (SELECT 1 FROM app.chat_channel c WHERE c.id = channel_id AND c.is_general));

-- Not FOR UPDATE: what only refers to the channel does not wait. Of one that the account does not see it says nothing.
CREATE FUNCTION app.lock_chat_channel(channel uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.chat_channel c
    WHERE c.id = channel
      AND (c.id IN (SELECT app.readable_chat_channels()) OR c.id IN (SELECT app.restorable_chat_channels()))
      FOR NO KEY UPDATE;
END;
$$;

-- All channels that one of the accounts is in, for whatever ends or changes their membership in the workspace.
CREATE FUNCTION app.lock_chat_channels_of(accounts uuid[], ws uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.chat_channel c
    WHERE c.id IN (SELECT m.channel_id FROM app.chat_channel_member m
                    WHERE m.user_id = ANY (accounts) AND (ws IS NULL OR m.workspace_id = ws))
    ORDER BY c.id FOR NO KEY UPDATE;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.lock_chat_channels_of(uuid[], uuid) FROM PUBLIC;

-- Who may read the channel, also while it is in the trash.
CREATE FUNCTION app.chat_channel_readers(channel uuid) RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(array_agg(p.user_id ORDER BY p.user_id), '{}')
    FROM (SELECT wm.user_id, c.kind, m.user_id IS NOT NULL AS is_in, m.invited,
                 EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id) AS is_full
            FROM app.chat_channel c
            JOIN app.workspace_member wm ON wm.workspace_id = c.workspace_id
            LEFT JOIN app.chat_channel_member m ON m.channel_id = c.id AND m.user_id = wm.user_id
           WHERE c.id = channel) p
   WHERE (p.kind = 'open' AND p.is_full) OR (p.is_in AND (p.is_full OR p.invited))
$$;
REVOKE EXECUTE ON FUNCTION app.chat_channel_readers(uuid) FROM PUBLIC;

-- Gain or loss of access, one entry for each pair, which only this account sees.
CREATE FUNCTION app.append_chat_access(ws uuid, change_kind text, channels uuid[], accounts uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH head AS (
    INSERT INTO app.change_head AS h (workspace_id, last_seq)
    SELECT ws, cardinality(channels) WHERE cardinality(channels) > 0
    ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq + excluded.last_seq
    RETURNING last_seq - cardinality(channels) AS before
  )
  INSERT INTO app.change (workspace_id, seq, object_type, object_id, kind, account_id)
  SELECT ws, head.before + o.n, 'chat_channel', o.channel, change_kind, o.account
    FROM head CROSS JOIN unnest(channels, accounts) WITH ORDINALITY o (channel, account, n)
$$;
REVOKE EXECUTE ON FUNCTION app.append_chat_access(uuid, text, uuid[], uuid[]) FROM PUBLIC;

-- Every workspace has its general channel from the start.
CREATE FUNCTION app.create_general_chat_channel() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.chat_channel (workspace_id, kind, is_general, name) VALUES (NEW.id, 'open', true, 'allgemein');
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.create_general_chat_channel() FROM PUBLIC;
CREATE TRIGGER workspace_chat AFTER INSERT ON app.workspace
  FOR EACH ROW EXECUTE FUNCTION app.create_general_chat_channel();

CREATE TRIGGER chat_channel_version BEFORE UPDATE ON app.chat_channel
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- Whoever creates a channel is in it and manages it.
CREATE FUNCTION app.add_chat_creator() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, manages)
    VALUES (NEW.id, NEW.workspace_id, NEW.created_by, true);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.add_chat_creator() FROM PUBLIC;
CREATE TRIGGER chat_channel_creator AFTER INSERT ON app.chat_channel
  FOR EACH ROW WHEN (NEW.created_by IS NOT NULL) EXECUTE FUNCTION app.add_chat_creator();

-- Holds the membership in the workspace, so that nobody becomes a guest meanwhile.
CREATE FUNCTION app.check_chat_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.workspace_member wm
    WHERE wm.workspace_id = NEW.workspace_id AND wm.user_id = NEW.user_id FOR SHARE;
  IF NOT NEW.invited AND NOT app.is_full_member(NEW.workspace_id, NEW.user_id) THEN
    RAISE EXCEPTION 'a guest is only in channels it was invited to'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'chat_channel_member_guest';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.check_chat_member() FROM PUBLIC;
CREATE TRIGGER chat_channel_member_check BEFORE INSERT ON app.chat_channel_member
  FOR EACH ROW EXECUTE FUNCTION app.check_chat_member();

-- Tells of memberships that begin or change. Who is in the general channel follows from the membership in the
-- workspace, which has its own entries, and not everybody may learn from those who comes and goes.
CREATE FUNCTION app.record_chat_members() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  part record;
BEGIN
  IF TG_OP = 'UPDATE' AND EXISTS (
       SELECT 1 FROM changed m JOIN app.chat_channel c ON c.id = m.channel_id
        WHERE NOT m.manages AND c.kind = 'private' AND c.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM app.chat_channel_member o JOIN app.auth_user u ON u.id = o.user_id
                           WHERE o.channel_id = c.id AND o.manages AND u.locked_at IS NULL)) THEN
    RAISE EXCEPTION 'the last manager of a private channel stays one'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'chat_channel_keeps_manager';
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
REVOKE EXECUTE ON FUNCTION app.record_chat_members() FROM PUBLIC;
CREATE TRIGGER chat_channel_member_added AFTER INSERT ON app.chat_channel_member
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.record_chat_members();
CREATE TRIGGER chat_channel_member_changed AFTER UPDATE ON app.chat_channel_member
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.record_chat_members();

-- However a membership ends: a private channel always has a manager who can sign in, as long as anybody in it can, and
-- without anybody it goes into the trash, where only the last one finds it.
CREATE FUNCTION app.end_chat_members() RETURNS trigger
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
      JOIN app.auth_user u ON u.id = m.user_id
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
               ORDER BY g.manages DESC, g.joined_at, g.user_id LIMIT 1) u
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
      JOIN app.chat_channel c ON c.id = g.channel_id AND NOT c.is_general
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
REVOKE EXECUTE ON FUNCTION app.end_chat_members() FROM PUBLIC;
CREATE TRIGGER chat_channel_member_ended AFTER DELETE ON app.chat_channel_member
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION app.end_chat_members();

-- Brings the channels of an account in line with whether it is a guest: whoever is none is in the general one, a guest
-- only where it was invited. Being in the general one tells what it was before.
CREATE FUNCTION app.settle_chat_member(ws uuid, account uuid, is_new boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_full CONSTANT boolean := app.is_full_member(ws, account);
  general record;
  -- The open ones that it reads from now on, or no longer. The end of its memberships tells of the others.
  turned  uuid[];
BEGIN
  SELECT c.id, EXISTS (SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = c.id AND m.user_id = account) AS is_in
    INTO general FROM app.chat_channel c WHERE c.workspace_id = ws AND c.is_general;
  IF NOT FOUND OR general.is_in = is_full THEN
    RETURN;
  END IF;
  turned := ARRAY(
    SELECT c.id FROM app.chat_channel c
     WHERE c.workspace_id = ws AND c.kind = 'open' AND c.deleted_at IS NULL
       AND (c.is_general OR NOT EXISTS (
         SELECT 1 FROM app.chat_channel_member m WHERE m.channel_id = c.id AND m.user_id = account))
     ORDER BY c.id);
  IF is_full THEN
    INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id) VALUES (general.id, ws, account);
  ELSE
    DELETE FROM app.chat_channel_member m WHERE m.workspace_id = ws AND m.user_id = account AND NOT m.invited;
  END IF;
  -- With the workspace a new member gets everything in it.
  IF NOT is_new THEN
    PERFORM app.append_chat_access(ws, CASE WHEN is_full THEN 'access_gained' ELSE 'access_lost' END,
                                   turned, array_fill(account, ARRAY[cardinality(turned)]));
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.settle_chat_member(uuid, uuid, boolean) FROM PUBLIC;

CREATE FUNCTION app.follow_workspace_member_in_chat() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'role' THEN
    PERFORM app.settle_chat_member(wm.workspace_id, wm.user_id, false)
       FROM (SELECT m.workspace_id, m.user_id FROM app.workspace_member m
              WHERE m.role_id = NEW.id ORDER BY m.workspace_id, m.user_id) wm;
  ELSIF TG_WHEN = 'BEFORE' THEN
    PERFORM app.lock_chat_channels_of(ARRAY[OLD.user_id], OLD.workspace_id);
    RETURN NEW;
  ELSE
    PERFORM app.settle_chat_member(NEW.workspace_id, NEW.user_id, TG_OP = 'INSERT');
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.follow_workspace_member_in_chat() FROM PUBLIC;
-- Named to come before every trigger that locks the sequence of changes. The end of a membership is locked by
-- app.lock_managed_places.
CREATE TRIGGER workspace_member_0_chat_lock BEFORE UPDATE OF role_id ON app.workspace_member
  FOR EACH ROW WHEN (OLD.role_id IS DISTINCT FROM NEW.role_id) EXECUTE FUNCTION app.follow_workspace_member_in_chat();
CREATE TRIGGER workspace_member_0_chat_joined AFTER INSERT ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.follow_workspace_member_in_chat();
CREATE TRIGGER workspace_member_0_chat_changed AFTER UPDATE OF role_id ON app.workspace_member
  FOR EACH ROW WHEN (OLD.role_id IS DISTINCT FROM NEW.role_id) EXECUTE FUNCTION app.follow_workspace_member_in_chat();
-- Its permissions change before its row, see app.change_role.
CREATE TRIGGER role_chat AFTER UPDATE ON app.role
  FOR EACH ROW WHEN (NEW.level = 'workspace' AND NEW.workspace_id IS NOT NULL)
  EXECUTE FUNCTION app.follow_workspace_member_in_chat();

-- Nobody can take back what a deleted account left behind.
CREATE FUNCTION app.forget_last_chat_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.chat_channel c SET last_member_id = NULL WHERE c.last_member_id = NEW.id;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.forget_last_chat_member() FROM PUBLIC;
CREATE TRIGGER auth_user_chat AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.forget_last_chat_member();

-- Whoever saw the channel loses it. Those in it stay in it, for whoever managed it to bring it back as it was.
CREATE FUNCTION app.trash_chat_channel(channel uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  readers uuid[];
  ws      uuid;
BEGIN
  IF NOT app.manages_chat_channel(channel) THEN
    RAISE EXCEPTION 'may not delete the channel' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.chat_channel c SET deleted_at = clock_timestamp(), deleted_by = app.acting_account()
   WHERE c.id = channel AND c.deleted_at IS NULL RETURNING c.workspace_id INTO ws;
  readers := app.chat_channel_readers(channel);
  PERFORM app.append_chat_access(ws, 'access_lost', array_fill(channel, ARRAY[cardinality(readers)]), readers);
END;
$$;

CREATE FUNCTION app.restore_chat_channel(channel uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target  app.chat_channel;
  readers uuid[];
BEGIN
  SELECT c.* INTO target FROM app.chat_channel c
   WHERE c.id = channel AND c.id IN (SELECT app.restorable_chat_channels()) FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'may not restore the channel' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.chat_channel c
     SET deleted_at = NULL, deleted_by = NULL, last_member_id = NULL, last_member_invited = false
   WHERE c.id = channel;
  IF target.last_member_id IS NOT NULL THEN
    INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, manages, invited)
      VALUES (channel, target.workspace_id, target.last_member_id, true, target.last_member_invited);
  ELSE
    readers := app.chat_channel_readers(channel);
    PERFORM app.append_chat_access(target.workspace_id, 'access_gained',
                                   array_fill(channel, ARRAY[cardinality(readers)]), readers);
  END IF;
END;
$$;

-- The channels whose time in the trash is over.
CREATE FUNCTION app.expired_chat_channels() RETURNS SETOF uuid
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
END;
$$;

-- One step of deleting a channel for good, true as long as another has to follow. From the first on nobody can take it
-- back.
CREATE FUNCTION app.purge_chat_channel(channel uuid) RETURNS boolean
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
   WHERE c.id = channel AND c.deleted_at IS NOT NULL
     AND (c.purge_started_at IS NOT NULL OR app.trash_until(c.workspace_id, c.deleted_at) <= now())
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF target.purge_started_at IS NULL THEN
    UPDATE app.chat_channel c SET purge_started_at = now() WHERE c.id = channel;
    RETURN true;
  END IF;
  DELETE FROM app.chat_channel c WHERE c.id = channel;
  RETURN false;
END;
$$;

-- Only of open ones: that there is or was a private one is nobody's business.
CREATE FUNCTION app.audit_chat_channel() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  final CONSTANT boolean := NEW.purge_started_at IS NOT NULL;
  told  CONSTANT app.audit_object[] :=
    ARRAY[ROW(NEW.workspace_id, NULL, NEW.id, NULL, NEW.name, NULL, NULL)::app.audit_object];
BEGIN
  IF app.audit_closed(NEW.workspace_id) THEN
    RETURN NULL;
  END IF;
  PERFORM app.write_audit(CASE WHEN NEW.deleted_at IS NULL THEN 'restored' ELSE 'deleted' END, 'chat_channel', final,
                          CASE WHEN final THEN 'trash_expired' END, told);
  IF final THEN
    PERFORM app.end_audit_titles(told);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.audit_chat_channel() FROM PUBLIC;
CREATE TRIGGER chat_channel_audit AFTER UPDATE ON app.chat_channel
  FOR EACH ROW WHEN (NEW.kind = 'open'
    AND ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL) OR (OLD.purge_started_at IS NULL) <> (NEW.purge_started_at IS NULL)))
  EXECUTE FUNCTION app.audit_chat_channel();

-- As before. Nothing about channels reaches a token, and nothing about a private one whoever does not see it.
ALTER POLICY change_select ON app.change
  USING (
    CASE
      WHEN object_type IN ('chat_channel', 'chat_channel_member') THEN
        (SELECT app.acting_token()) IS NULL
        AND CASE WHEN kind = 'access_lost' THEN account_id = (SELECT app.acting_account())
                 ELSE COALESCE(account_id = (SELECT app.acting_account()), true)
                      AND object_id IN (SELECT app.readable_chat_channels()) END
      WHEN kind = 'access_lost' THEN
        account_id = (SELECT app.acting_account())
        AND CASE WHEN project_id IS NULL THEN app.token_reaches_workspace(workspace_id)
                 ELSE app.token_covers_project(project_id) END
      WHEN account_id <> (SELECT app.acting_account()) THEN false
      WHEN object_type = 'task' AND account_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND (kind = 'delete' OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = object_id))
      WHEN object_type = 'task_attachment' AND kind = 'upsert' THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND NOT app.is_unreached_attachment(object_id)
      WHEN object_type = 'workspace_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
      WHEN object_type = 'project_list_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id)
        AND (kind <> 'upsert' OR account_id IS NOT NULL
             OR object_id IN (SELECT v.id FROM app.project_list_view v WHERE v.shared))
      WHEN object_type = 'saved_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.saved_view v WHERE v.shared)
      WHEN object_type = 'base_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.base_view v WHERE v.shared)
      WHEN object_type = 'base_app_draft' THEN
        project_id IN (SELECT app.places_with_permission('project.manage'))
      WHEN project_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
      WHEN object_type = 'workspace_member' AND object_id <> (SELECT app.acting_account()) THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      WHEN object_type = 'group' THEN
        object_id IN (SELECT app.visible_groups())
        OR app.has_workspace_permission(workspace_id, 'groups.manage')
      WHEN object_type = 'role' THEN
        object_id IN (SELECT app.visible_roles())
        OR app.has_workspace_permission(workspace_id, 'roles.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);

-- Messages of the channels, and how far everybody in a channel has read.
--
-- The head of a channel gives every message its place, which it keeps, and every write its number: a message has that of
-- its last one, so whoever knows a number gets everything since by reading from there. Whoever writes holds the head
-- until the commit, so no number shows before a lower one and none is missing.
--
-- Writing holds the own membership and then the head, never the channel. So whatever closes a channel holds the head as
-- well, after the channel. The sequence of changes of the workspace is not touched.

CREATE TABLE app.chat_head (
  channel_id    uuid   PRIMARY KEY,
  workspace_id  uuid   NOT NULL,
  last_position bigint NOT NULL DEFAULT 0,
  last_seq      bigint NOT NULL DEFAULT 0,
  FOREIGN KEY (channel_id, workspace_id) REFERENCES app.chat_channel (id, workspace_id) ON DELETE CASCADE
-- With room on its page a row changes in place.
) WITH (fillfactor = 50);
CREATE INDEX chat_head_workspace_idx ON app.chat_head (workspace_id);
INSERT INTO app.chat_head (channel_id, workspace_id) SELECT c.id, c.workspace_id FROM app.chat_channel c;

CREATE TABLE app.chat_message (
  -- Chosen by whoever writes, so that a repetition is one.
  id         uuid        PRIMARY KEY,
  -- The head, which is held anyway: so writing leaves the row of the channel alone.
  channel_id uuid        NOT NULL REFERENCES app.chat_head (channel_id) ON DELETE CASCADE,
  position   bigint      NOT NULL,
  seq        bigint      NOT NULL,
  created_by uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  -- Null once it is deleted. The row stays for those who have it already.
  body       text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at  timestamptz,
  deleted_at timestamptz,
  version    integer     NOT NULL DEFAULT 1,
  UNIQUE (channel_id, position),
  UNIQUE (channel_id, seq),
  CHECK ((body IS NULL) = (deleted_at IS NOT NULL))
);
-- What does not count as unread.
CREATE INDEX chat_message_deleted_idx ON app.chat_message (channel_id, position) WHERE deleted_at IS NOT NULL;
CREATE INDEX chat_message_own_idx ON app.chat_message (created_by, channel_id, position) WHERE deleted_at IS NULL;

ALTER TABLE app.chat_channel_member ADD COLUMN read_position bigint NOT NULL DEFAULT 0;
ALTER TABLE app.chat_channel_member SET (fillfactor = 80);

-- As before, but from the memberships of the account alone, not those of everybody: every query asks for it several
-- times.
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
$$;

ALTER TABLE app.chat_head ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.chat_message ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_head_select ON app.chat_head FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
CREATE POLICY chat_message_select ON app.chat_message FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
-- Only the functions below write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_head, app.chat_message FROM buketz_app;

CREATE FUNCTION app.create_chat_head() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.chat_head (channel_id, workspace_id) VALUES (NEW.id, NEW.workspace_id);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.create_chat_head() FROM PUBLIC;
-- Named to come before its creator is put in it.
CREATE TRIGGER chat_channel_0_head AFTER INSERT ON app.chat_channel
  FOR EACH ROW EXECUTE FUNCTION app.create_chat_head();

-- Waits for whoever is writing. Who comes later sees that the channel is closed.
CREATE FUNCTION app.close_chat_channel() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.chat_head h WHERE h.channel_id = NEW.id FOR NO KEY UPDATE;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.close_chat_channel() FROM PUBLIC;
CREATE TRIGGER chat_channel_close BEFORE UPDATE ON app.chat_channel
  FOR EACH ROW WHEN ((OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
    OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL))
  EXECUTE FUNCTION app.close_chat_channel();

CREATE TRIGGER chat_message_version BEFORE UPDATE ON app.chat_message
  FOR EACH ROW WHEN (OLD.body IS DISTINCT FROM NEW.body) EXECUTE FUNCTION app.count_version();

-- Holds what writing in the channel needs until the commit and says whether the acting account may: open, archived,
-- not_joined or not_found. Nobody waits here but those in the channel.
CREATE FUNCTION app.hold_chat_channel(channel uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_in boolean;
BEGIN
  PERFORM 1 FROM app.chat_channel_member m
    WHERE m.channel_id = channel AND m.user_id = app.acting_account() AND app.acting_token() IS NULL FOR KEY SHARE;
  is_in := FOUND;
  IF is_in THEN
    PERFORM 1 FROM app.chat_head h WHERE h.channel_id = channel FOR NO KEY UPDATE;
  END IF;
  -- A statement of its own sees what those did who held it before.
  RETURN COALESCE((
    SELECT CASE WHEN NOT is_in THEN 'not_joined' WHEN c.archived_at IS NOT NULL THEN 'archived' ELSE 'open' END
      FROM app.chat_channel c WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())), 'not_found');
END;
$$;

-- False when the id is taken, wherever that is. The text is checked before: an error here must not show it.
CREATE FUNCTION app.write_chat_message(message uuid, channel uuid, written text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF written IS NULL OR app.hold_chat_channel(channel) <> 'open' THEN
    RAISE EXCEPTION 'may not write in the channel' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body)
    SELECT message, channel, h.last_position + 1, h.last_seq + 1, app.acting_account(), written
      FROM app.chat_head h WHERE h.channel_id = channel
    ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE app.chat_head h SET last_position = h.last_position + 1, last_seq = h.last_seq + 1 WHERE h.channel_id = channel;
  RETURN true;
END;
$$;

-- Gives an own message another text. Without a text it deletes the message, which whoever manages the channel may do with
-- every one.
CREATE FUNCTION app.change_chat_message(message uuid, written text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  channel CONSTANT uuid := (SELECT m.channel_id FROM app.chat_message m WHERE m.id = message);
BEGIN
  IF app.hold_chat_channel(channel) = 'open' THEN
    UPDATE app.chat_message m
       SET body = written, seq = h.last_seq + 1,
           edited_at = CASE WHEN written IS NULL THEN m.edited_at ELSE clock_timestamp() END,
           deleted_at = CASE WHEN written IS NULL THEN clock_timestamp() END
      FROM app.chat_head h
     WHERE m.id = message AND h.channel_id = m.channel_id AND m.deleted_at IS NULL
       AND (m.created_by = app.acting_account() OR (written IS NULL AND app.manages_chat_channel(channel)));
    IF FOUND THEN
      UPDATE app.chat_head h SET last_seq = h.last_seq + 1 WHERE h.channel_id = channel;
      RETURN;
    END IF;
  END IF;
  RAISE EXCEPTION 'may not change the message' USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- Marks what the acting account has read in a channel it is in, never back and never beyond the end.
CREATE FUNCTION app.read_chat_channel(channel uuid, through bigint) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_channel_member m SET read_position = LEAST(through, h.last_position)
    FROM app.chat_head h
   WHERE h.channel_id = channel AND m.channel_id = channel AND m.user_id = app.acting_account()
     AND channel IN (SELECT app.readable_chat_channels()) AND m.read_position < LEAST(through, h.last_position)
$$;

-- As before, and whoever comes into a channel has read what is in it.
CREATE OR REPLACE FUNCTION app.check_chat_member() RETURNS trigger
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
  NEW.read_position := (SELECT h.last_position FROM app.chat_head h WHERE h.channel_id = NEW.channel_id);
  RETURN NEW;
END;
$$;

-- As before, but how far somebody has read concerns nobody else.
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
DROP TRIGGER chat_channel_member_changed ON app.chat_channel_member;
CREATE TRIGGER chat_channel_member_changed AFTER UPDATE ON app.chat_channel_member
  REFERENCING OLD TABLE AS before NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.record_chat_members();

-- As before, and the messages first.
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
  IF app.purge_rows(ARRAY[['chat_message', 'x.channel_id = ANY ($1)']], ARRAY[channel], 2000) THEN
    RETURN true;
  END IF;
  DELETE FROM app.chat_channel c WHERE c.id = channel;
  RETURN false;
END;
$$;

-- As before, and the messages of the channels.
CREATE OR REPLACE FUNCTION app.purge_workspace(ws uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Each of them takes many small rows along.
  most_objects CONSTANT integer := greatest(most / 5, 1);
  target      app.deleted_workspace;
  batch       uuid[];
  inner_place app.place;
BEGIN
  PERFORM app.only_for_worker();
  -- Whoever takes it back holds it too. Every statement below sees what they did.
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  SELECT * INTO target FROM app.deleted_workspace d
   WHERE d.workspace_id = ws
     AND (d.purge_started_at IS NOT NULL OR app.workspace_deletion_until(d.deleted_at) <= now());
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF target.purge_started_at IS NULL THEN
    -- Long over, although the worker looks every hour: none ran, or this is a backup from before somebody took it back.
    -- So the owners hear of it again and have a whole week, see app.purge_area. app.account_event tells when it was.
    IF app.workspace_deletion_until(target.deleted_at) < now() - interval '6 hours' THEN
      UPDATE app.deleted_workspace d
         SET deleted_at = d.deleted_at + (now() + interval '7 days' - app.workspace_deletion_until(d.deleted_at))
       WHERE d.workspace_id = ws;
      DELETE FROM app.notification n WHERE n.workspace_id = ws AND n.event = 'workspace_deleted';
      PERFORM app.tell_workspace_owners(ws, 'workspace_deleted');
      RETURN false;
    END IF;
    UPDATE app.deleted_workspace d SET purge_started_at = now() WHERE d.workspace_id = ws;
    PERFORM app.purge_workspace_jobs(ws);
    -- For app.purge_workspace_tokens, when the places are gone.
    INSERT INTO app.purged (id, workspace_id) SELECT pl.id, ws FROM app.place pl WHERE pl.workspace_id = ws
      ON CONFLICT DO NOTHING;
    WITH gone AS (
      DELETE FROM app.public_base b WHERE b.workspace_id = ws RETURNING b.id, b.table_id
    ), noted AS (
      DELETE FROM app.public_base_change c USING gone WHERE c.table_id = gone.table_id
    )
    DELETE FROM app.public_base_ended e USING gone WHERE e.id = gone.id;
    RETURN true;
  END IF;

  IF target.emptied_at IS NOT NULL THEN
    -- Nothing hangs on these.
    IF app.purge_rows(ARRAY[
         ['audit_item', 'x.workspace_id = ANY ($1)'],
         ['audit_entry', 'x.workspace_id = ANY ($1)'],
         ['change', 'x.workspace_id = ANY ($1)'],
         ['search_word', 'x.workspace_id = ANY ($1)'],
         ['purged', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most * 10) THEN
      RETURN true;
    END IF;
    DELETE FROM app.workspace w WHERE w.id = ws;
    INSERT INTO app.account_event (workspace_id, action) VALUES (ws, 'workspace_purged');
    RETURN false;
  END IF;

  -- Imports, so that none that still runs adds anything.
  batch := ARRAY(
    SELECT i.id FROM app.place pl JOIN app.base_import i ON i.base_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT i.id FROM app.place pl JOIN app.page_import i ON i.place_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT i.id FROM app.place pl JOIN app.task_import i ON i.project_id = pl.id WHERE pl.workspace_id = ws);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['base_import_link', 'x.import_id = ANY ($1)'],
      ['base_import_item', 'x.import_id = ANY ($1)'],
      ['page_import_item', 'x.import_id = ANY ($1)'],
      ['task_import_item', 'x.import_id = ANY ($1)'],
      ['base_import', 'x.id = ANY ($1)'],
      ['page_import', 'x.id = ANY ($1)'],
      ['task_import', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(
    SELECT a.id FROM app.place pl JOIN app.automation a ON a.place_id = pl.id WHERE pl.workspace_id = ws
    UNION ALL SELECT w.id FROM app.place pl JOIN app.webhook w ON pl.id IN (w.project_id, w.base_id) WHERE pl.workspace_id = ws);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['automation_run', 'x.automation_id = ANY ($1)'],
      ['webhook_delivery', 'x.webhook_id = ANY ($1)'],
      ['automation', 'x.id = ANY ($1)'],
      ['webhook', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(SELECT l.id FROM app.base_history_line l WHERE l.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    PERFORM app.purge_rows(ARRAY[
      ['base_undo_entry', 'x.undo_id IN (SELECT u.id FROM app.base_undo u WHERE u.line_id = ANY ($1))'],
      ['base_history_part', 'x.line_id = ANY ($1)'],
      ['base_history_change', 'x.line_id = ANY ($1)'],
      ['base_history_line', 'x.id = ANY ($1)']], batch, most);
    RETURN true;
  END IF;

  batch := ARRAY(
    SELECT e.id FROM app.place pl
      JOIN app.base_table_with_trash t ON t.base_id = pl.id
      JOIN app.base_entry_with_trash e ON e.table_id = t.id
     WHERE pl.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['base_entry_link_with_trash', 'x.entry_id = ANY ($1)'],
         ['base_entry_link_with_trash', 'x.target_entry_id = ANY ($1)'],
         ['base_comment', 'x.entry_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.base_entry_with_trash e WHERE e.id = ANY (batch);
      DELETE FROM app.search_waiting_entry s WHERE s.entry_id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT t.id FROM app.task t WHERE t.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['task_history', 'x.task_id = ANY ($1)'],
         ['task_version_actor', 'x.task_id = ANY ($1)'],
         ['task_version', 'x.task_id = ANY ($1)'],
         ['task_description_change', 'x.task_id = ANY ($1)'],
         ['task_comment', 'x.task_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.task t WHERE t.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  IF EXISTS (SELECT 1 FROM app.page p WHERE p.workspace_id = ws) THEN
    PERFORM app.lock_page_tree(ws);
    -- Those without a page below, so that every call finds some.
    batch := ARRAY(
      SELECT p.id FROM app.page p
       WHERE p.workspace_id = ws AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = p.id) LIMIT most_objects);
    IF NOT app.purge_rows(ARRAY[
         ['page_change', 'x.page_id = ANY ($1)'],
         ['page_version_actor', 'x.page_id = ANY ($1)'],
         -- The page needs the one that has its title.
         ['page_version', 'x.page_id = ANY ($1) AND x.number <> (SELECT p.title_version FROM app.page p WHERE p.id = x.page_id)']],
         batch, most) THEN
      DELETE FROM app.page p WHERE p.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT b.id FROM app.board b WHERE b.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['board_change', 'x.board_id = ANY ($1)'],
         ['board_version_actor', 'x.board_id = ANY ($1)'],
         ['board_version', 'x.board_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.board b WHERE b.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT f.id FROM app.file f WHERE f.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['file_version', 'x.file_id = ANY ($1) AND x.number <> (SELECT f.version FROM app.file f WHERE f.id = x.file_id)']],
         batch, most) THEN
      DELETE FROM app.file f WHERE f.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  batch := ARRAY(SELECT c.id FROM app.chat_channel c WHERE c.workspace_id = ws LIMIT most_objects);
  IF cardinality(batch) > 0 THEN
    IF NOT app.purge_rows(ARRAY[
         ['chat_message', 'x.channel_id = ANY ($1)'],
         ['chat_channel_member', 'x.channel_id = ANY ($1)']], batch, most) THEN
      DELETE FROM app.chat_channel c WHERE c.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  -- What is in a personal area before the area.
  SELECT pl.* INTO inner_place FROM app.place pl WHERE pl.workspace_id = ws ORDER BY pl.kind = 'personal', pl.id LIMIT 1;
  IF FOUND THEN
    IF NOT app.purge_rows(ARRAY[
         ['base_app_version', 'x.app_id IN (SELECT a.id FROM app.base_app a WHERE a.base_id = ANY ($1))'],
         ['base_import_origin', 'x.base_id = ANY ($1)'],
         ['page_import_origin', 'x.place_id = ANY ($1)']], ARRAY[inner_place.id], most) THEN
      EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', inner_place.kind) USING inner_place.id;
    END IF;
    RETURN true;
  END IF;

  IF app.purge_rows(ARRAY[
       ['file_upload', 'x.workspace_id = ANY ($1)'],
       ['link_preview', 'x.workspace_id = ANY ($1)'],
       ['search_entry', 'x.workspace_id = ANY ($1)'],
       ['search_trash_entry', 'x.workspace_id = ANY ($1)'],
       ['notification', 'x.workspace_id = ANY ($1)'],
       ['inspection_event', 'x.workspace_id = ANY ($1)'],
       ['inspection', 'x.workspace_id = ANY ($1)'],
       ['invitation', 'x.workspace_id = ANY ($1)'],
       ['file_finding', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most)
     OR app.purge_rows(ARRAY[['workspace_member', 'x.workspace_id = ANY ($1)']], ARRAY[ws], most_objects) THEN
    RETURN true;
  END IF;

  PERFORM app.purge_workspace_tokens(ws);
  -- Again, for what arose meanwhile.
  PERFORM app.purge_workspace_jobs(ws);
  -- Where app.remove_unused_words is. It starts over.
  UPDATE app.search_word_round r SET workspace_id = DEFAULT, word = DEFAULT WHERE r.workspace_id = ws;
  UPDATE app.deleted_workspace d SET emptied_at = now() WHERE d.workspace_id = ws;
  RETURN true;
END;
$$;

-- The channel of a project or teamspace. Nobody is in it by a membership: whoever sees the place reads it, whoever may
-- comment there writes, whoever manages the place manages it. All of that is asked of the place each time, so access
-- ends and begins with that to the place. Archiving, deleting and restoring the place counts for the channel, whose own
-- marks for that stay empty.

ALTER TABLE app.chat_channel
  DROP CONSTRAINT chat_channel_kind_check,
  ADD CONSTRAINT chat_channel_kind_check CHECK (kind IN ('open', 'private', 'place')),
  ADD COLUMN place_id uuid UNIQUE,
  -- Switched off: it is there for nobody, and comes back as it was.
  ADD COLUMN disabled_at timestamptz,
  ADD CONSTRAINT chat_channel_place_fkey FOREIGN KEY (place_id, workspace_id)
    REFERENCES app.place (id, workspace_id) ON DELETE CASCADE,
  ADD CONSTRAINT chat_channel_place_check CHECK (CASE WHEN kind = 'place'
    THEN place_id IS NOT NULL AND NOT is_general AND archived_at IS NULL AND deleted_at IS NULL
    ELSE place_id IS NULL AND disabled_at IS NULL END);

-- What an account keeps of such a channel. It gives no access, and without a row nothing is read yet. Whoever comes to
-- the place later gets one, see app.follow_place_in_chat.
CREATE TABLE app.chat_place_state (
  channel_id    uuid    NOT NULL,
  workspace_id  uuid    NOT NULL,
  user_id       uuid    NOT NULL,
  read_position bigint  NOT NULL DEFAULT 0,
  hidden        boolean NOT NULL DEFAULT false,
  PRIMARY KEY (channel_id, user_id),
  FOREIGN KEY (channel_id, workspace_id) REFERENCES app.chat_channel (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE
) WITH (fillfactor = 80);
CREATE INDEX chat_place_state_account_idx ON app.chat_place_state (user_id, workspace_id);

-- ------------------------------------------------------------------------------------- rights

-- As before, and the channels of the places that the account sees, for all of them at once.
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
$$;

CREATE FUNCTION app.is_place_archived(p uuid) RETURNS boolean
  LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (SELECT 1 FROM app.project x WHERE x.id = p AND x.archived_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = p AND x.archived_at IS NOT NULL)
$$;
REVOKE EXECUTE ON FUNCTION app.is_place_archived(uuid) FROM PUBLIC;

-- The channels that the acting account may write in now, whatever writing it is.
CREATE FUNCTION app.writable_chat_channels() RETURNS SETOF uuid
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
$$;

-- As before, and whoever manages the place.
CREATE OR REPLACE FUNCTION app.manages_chat_channel(channel uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.chat_channel c
     WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())
       AND CASE c.kind
             WHEN 'place' THEN app.has_place_permission(c.place_id, 'project.manage')
             ELSE (c.kind = 'open' AND app.has_workspace_permission(c.workspace_id, 'workspace_settings.manage'))
               OR EXISTS (SELECT 1 FROM app.chat_channel_member m
                           WHERE m.channel_id = c.id AND m.user_id = app.acting_account() AND m.manages) END)
$$;

-- As before, and whoever sees the place, also while the channel is switched off.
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
           WHERE c.id = channel AND c.place_id IS NOT NULL) r
$$;

-- The places of the workspace that a guest of it sees as well, of those that the acting account sees.
CREATE FUNCTION app.places_with_guests(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT r.place_id
    FROM app.workspace_member wm CROSS JOIN LATERAL app.place_roles(wm.user_id) r
   WHERE wm.workspace_id = ws AND r.workspace_id = ws
     AND NOT EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id)
     AND r.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

ALTER TABLE app.chat_place_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_place_state_select ON app.chat_place_state FOR SELECT
  USING (user_id = (SELECT app.acting_account()) AND channel_id IN (SELECT app.readable_chat_channels()));
-- Only the functions below write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_place_state FROM buketz_app;

-- The channels that the acting account is in, by its membership or by its access to the place.
CREATE VIEW app.own_chat_channel WITH (security_invoker = true) AS
  SELECT m.channel_id, m.workspace_id, m.user_id, m.manages, m.read_position, m.joined_at, false AS hidden
    FROM app.chat_channel_member m WHERE m.user_id = app.acting_account()
  UNION ALL
  SELECT c.id, c.workspace_id, app.acting_account(), false, COALESCE(s.read_position, 0), NULL::timestamptz,
         COALESCE(s.hidden, false)
    FROM app.chat_channel c
    LEFT JOIN app.chat_place_state s ON s.channel_id = c.id AND s.user_id = app.acting_account()
   WHERE c.place_id IS NOT NULL;
REVOKE INSERT, UPDATE, DELETE ON app.own_chat_channel FROM buketz_app;

-- ------------------------------------------------------------------------------------- writing and reading

-- As before, and read_only for whoever sees the place of the channel but may not comment there.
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
  IF is_in OR channel IN (SELECT app.writable_chat_channels()) THEN
    PERFORM 1 FROM app.chat_head h WHERE h.channel_id = channel FOR NO KEY UPDATE;
  END IF;
  -- A statement of its own sees what those did who held it before.
  RETURN COALESCE((
    SELECT CASE WHEN c.id IN (SELECT app.writable_chat_channels()) THEN 'open'
                WHEN c.place_id IS NULL AND NOT is_in THEN 'not_joined'
                WHEN c.archived_at IS NOT NULL OR app.is_place_archived(c.place_id) THEN 'archived'
                ELSE 'read_only' END
      FROM app.chat_channel c WHERE c.id = channel AND c.id IN (SELECT app.readable_chat_channels())), 'not_found');
END;
$$;

-- As before, also in the channel of a place.
CREATE OR REPLACE FUNCTION app.read_chat_channel(channel uuid, through bigint) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.chat_channel_member m SET read_position = LEAST(through, h.last_position)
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

-- Takes the channel of a place out of the own list, or back into it.
CREATE FUNCTION app.hide_place_chat(channel uuid, hide boolean) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.chat_place_state (channel_id, workspace_id, user_id, hidden)
    SELECT c.id, c.workspace_id, wm.user_id, hide
      FROM app.chat_channel c
      JOIN app.workspace_member wm ON wm.workspace_id = c.workspace_id AND wm.user_id = app.acting_account()
     WHERE c.id = channel AND c.place_id IS NOT NULL AND c.id IN (SELECT app.readable_chat_channels())
       FOR KEY SHARE OF wm
    ON CONFLICT (channel_id, user_id) DO UPDATE SET hidden = excluded.hidden
$$;

-- The other devices of the account follow, as for app.chat_channel_member.
CREATE TRIGGER chat_place_state_added_notify AFTER INSERT ON app.chat_place_state
  FOR EACH ROW EXECUTE FUNCTION app.notify_chat_reads();
CREATE TRIGGER chat_place_state_changed_notify AFTER UPDATE ON app.chat_place_state
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.notify_chat_reads();

-- ------------------------------------------------------------------------------------- switching on and off

DROP TRIGGER chat_channel_creator ON app.chat_channel;
CREATE TRIGGER chat_channel_creator AFTER INSERT ON app.chat_channel
  FOR EACH ROW WHEN (NEW.created_by IS NOT NULL AND NEW.place_id IS NULL) EXECUTE FUNCTION app.add_chat_creator();

CREATE TRIGGER chat_channel_disable BEFORE UPDATE ON app.chat_channel
  FOR EACH ROW WHEN (OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL)
  EXECUTE FUNCTION app.close_chat_channel();

-- Gives a project or teamspace its channel, brings it back or switches it off, and returns its id when that changed
-- anything. Whoever saw it hears that it is gone. Holds the members of the place, so there is never a second one.
CREATE FUNCTION app.switch_place_chat(p uuid, turn_on boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target  app.chat_channel;
  made    uuid;
  readers uuid[];
BEGIN
  PERFORM app.lock_place_members(p);
  IF app.acting_token() IS NOT NULL OR NOT app.has_place_permission(p, 'project.manage') THEN
    RAISE EXCEPTION 'may not manage the place' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT c.* INTO target FROM app.chat_channel c WHERE c.place_id = p FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    IF turn_on THEN
      INSERT INTO app.chat_channel (workspace_id, kind, place_id, name, created_by)
        SELECT pl.workspace_id, 'place', pl.id,
               COALESCE((SELECT x.name FROM app.project x WHERE x.id = p),
                        (SELECT x.name FROM app.teamspace x WHERE x.id = p)), app.acting_account()
          FROM app.place pl WHERE pl.id = p AND pl.kind IN ('project', 'teamspace') AND pl.area_id IS NULL
        RETURNING id INTO made;
      IF made IS NULL THEN
        RAISE EXCEPTION 'only a project or teamspace of the team has a channel' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN made;
  END IF;
  IF turn_on = (target.disabled_at IS NULL) THEN
    RETURN NULL;
  END IF;
  UPDATE app.chat_channel c SET disabled_at = CASE WHEN NOT turn_on THEN clock_timestamp() END WHERE c.id = target.id;
  IF NOT turn_on THEN
    readers := app.chat_channel_readers(target.id);
    PERFORM app.append_chat_access(target.workspace_id, 'access_lost',
                                   array_fill(target.id, ARRAY[cardinality(readers)]), readers);
  END IF;
  RETURN target.id;
END;
$$;

-- The channel of the place that is switched off, for whoever manages the place.
CREATE FUNCTION app.switched_off_place_chat(p uuid) RETURNS TABLE (id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 1
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.id, c.name FROM app.chat_channel c
   WHERE c.place_id = p AND c.disabled_at IS NOT NULL AND app.acting_token() IS NULL
     AND app.has_place_permission(p, 'project.manage')
$$;

-- ------------------------------------------------------------------------------------- what happens to the place

-- As app.close_chat_channel, when the place is archived or deleted. The argument names the column with its id.
CREATE FUNCTION app.close_place_chat() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.chat_head h
    WHERE h.channel_id = (SELECT c.id FROM app.chat_channel c WHERE c.place_id = (to_jsonb(NEW) ->> TG_ARGV[0])::uuid)
      FOR NO KEY UPDATE;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.close_place_chat() FROM PUBLIC;
CREATE TRIGGER project_chat AFTER UPDATE OF archived_at ON app.project
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL) EXECUTE FUNCTION app.close_place_chat('id');
CREATE TRIGGER teamspace_chat AFTER UPDATE OF archived_at ON app.teamspace
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL) EXECUTE FUNCTION app.close_place_chat('id');
CREATE TRIGGER trashed_place_chat AFTER INSERT ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.close_place_chat('place_id');

-- Tells app.follow_place_in_chat, later in the transaction, that whoever gets the place back had it before.
CREATE FUNCTION app.note_restored_place() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM set_config('buketz.restored_place', OLD.place_id::text, true);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.note_restored_place() FROM PUBLIC;
CREATE TRIGGER trashed_place_chat_restored AFTER DELETE ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.note_restored_place();

-- Tells of the channel whatever is told of its place: here every way ends on which access to a place begins, changes
-- or ends, those that are still to come as well. Whoever comes to the place has read what is there, and nothing is left
-- of how it was for them earlier.
CREATE FUNCTION app.follow_place_in_chat() RETURNS trigger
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
      ON CONFLICT (channel_id, user_id) DO UPDATE SET read_position = excluded.read_position, hidden = false;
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
REVOKE EXECUTE ON FUNCTION app.follow_place_in_chat() FROM PUBLIC;
CREATE TRIGGER change_place_chat AFTER INSERT ON app.change
  FOR EACH ROW WHEN (NEW.token_id IS NULL AND NEW.project_id IS NOT NULL AND NEW.object_type IN
    ('project', 'project_member', 'project_group', 'teamspace', 'teamspace_member', 'teamspace_group'))
  EXECUTE FUNCTION app.follow_place_in_chat();

-- As before, and whether guests read along may have changed in the channels of the places of the account.
CREATE OR REPLACE FUNCTION app.settle_chat_member(ws uuid, account uuid, is_new boolean) RETURNS void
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
    PERFORM app.append_changes(ws, NULL, 'chat_channel_member', 'upsert', ARRAY(
      SELECT c.id FROM app.chat_channel c
       WHERE c.workspace_id = ws AND c.disabled_at IS NULL
         AND c.place_id IN (SELECT r.place_id FROM app.place_roles(account) r)
       ORDER BY c.id), '{}');
  END IF;
END;
$$;

-- As before, and the channel of the place with its messages.
CREATE OR REPLACE FUNCTION app.purge_place_content(p uuid, ws uuid, deleted_by uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  batch uuid[];
  shown uuid[];
  assignee record;
  released uuid[] := '{}';
BEGIN
  batch := ARRAY(SELECT tp.task_id FROM app.task_project tp WHERE tp.project_id = p LIMIT most);
  IF cardinality(batch) > 0 THEN
    -- Another project of a task may be deleted for good, or lose the task, at the same time: the last
    -- one takes the task along.
    PERFORM 1 FROM app.task t WHERE t.id = ANY (batch) ORDER BY t.id FOR UPDATE;
    DELETE FROM app.task t
     WHERE t.id = ANY (batch) AND NOT EXISTS (
       SELECT 1 FROM app.task_project o WHERE o.task_id = t.id AND o.project_id <> p);
    shown := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                    WHERE tp.task_id = ANY (batch) AND NOT tp.grants);
    -- As if whoever deleted the project took the tasks out of it: where it was the last one of the team, those in
    -- personal areas that this person does not see end with it, see app.set_task_grants.
    PERFORM set_config('buketz.acting_account', COALESCE(deleted_by::text, ''), true);
    DELETE FROM app.task_project tp WHERE tp.project_id = p AND tp.task_id = ANY (batch);
    PERFORM set_config('buketz.acting_account', '', true);
    DELETE FROM app.task t
     WHERE t.id = ANY (batch) AND NOT EXISTS (SELECT 1 FROM app.task_project o WHERE o.task_id = t.id);

    -- Nobody holds a task that they can edit nowhere any more.
    FOR assignee IN
      SELECT t.assignee_id AS id, array_agg(t.id ORDER BY t.id) AS tasks FROM app.task t
       WHERE t.id = ANY (batch) AND t.assignee_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM app.account_places_with_trash(t.assignee_id, 'project.edit') a
           JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id AND tp.grants)
       GROUP BY t.assignee_id ORDER BY t.assignee_id
    LOOP
      PERFORM app.release_tasks(assignee.id, assignee.tasks);
      released := released || assignee.tasks;
    END LOOP;
    released := released || ARRAY(SELECT app.release_task_agents(batch));
    PERFORM set_config('buketz.released_tasks', '', true);
    -- In a personal area alone now, so they are back there, and what they block or are part of notices it.
    shown := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                    WHERE tp.task_id = ANY (shown) AND tp.grants AND app.is_private_place(tp.project_id));
    PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
       FROM (SELECT x.id, x.version FROM app.task x
              WHERE x.deleted_at IS NULL AND x.id IN (
                SELECT unnest(released || shown)
                UNION SELECT blocker_id FROM app.task_dependency WHERE task_id = ANY (shown)
                UNION SELECT task_id FROM app.task_dependency WHERE blocker_id = ANY (shown)
                UNION SELECT parent_id FROM app.task_parent WHERE task_id = ANY (shown)
                UNION SELECT task_id FROM app.task_parent WHERE parent_id = ANY (shown))
              ORDER BY x.id) t;
    RETURN true;
  END IF;

  IF EXISTS (SELECT 1 FROM app.page g WHERE g.place_id = p) THEN
    PERFORM app.lock_page_tree(ws);
    -- Those without a page below, so that every call finds some.
    batch := ARRAY(
      SELECT l.id FROM app.page l
       WHERE l.place_id = p AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM app.page_editor e WHERE e.page_id = l.id)
         AND NOT EXISTS (SELECT 1 FROM app.page_share s WHERE s.page_id = l.id)
       LIMIT most);
    IF cardinality(batch) = 0 THEN
      batch := ARRAY(
        SELECT l.id FROM app.page l
         WHERE l.place_id = p AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = l.id)
         LIMIT 1);
    END IF;
    DELETE FROM app.page g WHERE g.id = ANY (batch);
    RETURN true;
  END IF;

  batch := ARRAY(SELECT c.id FROM app.chat_channel c WHERE c.place_id = p);
  IF cardinality(batch) > 0 THEN
    -- Messages are many and small.
    IF NOT app.purge_rows(ARRAY[['chat_message', 'x.channel_id = ANY ($1)']], batch, most * 20) THEN
      DELETE FROM app.chat_channel c WHERE c.id = ANY (batch);
    END IF;
    RETURN true;
  END IF;

  DELETE FROM app.board b WHERE b.id IN (SELECT x.id FROM app.board x WHERE x.place_id = p LIMIT most);
  IF FOUND THEN
    RETURN true;
  END IF;

  batch := ARRAY(SELECT f.id FROM app.file f WHERE f.place_id = p LIMIT most);
  IF cardinality(batch) > 0 THEN
    PERFORM 1 FROM app.file f WHERE f.id = ANY (batch) ORDER BY f.id FOR UPDATE;
    DELETE FROM app.file f WHERE f.id = ANY (batch);
    RETURN true;
  END IF;

  DELETE FROM app.base_entry_with_trash b
   WHERE b.id IN (SELECT e.id FROM app.base_entry_with_trash e WHERE e.base_id = p LIMIT most);
  IF FOUND THEN
    RETURN true;
  END IF;

  -- What only a project in a personal area knew of a task of the team, see app.is_hidden_value.
  DELETE FROM app.field_value v WHERE v.private_in IS NOT NULL AND v.private_in = ARRAY[p];
  UPDATE app.field_value v SET private_in = array_remove(v.private_in, p)
   WHERE v.private_in IS NOT NULL AND p = ANY (v.private_in);
  RETURN false;
END;
$$;

-- Boards: an area to draw on, as a content of a project, a teamspace or a personal area. This is the board
-- with its name, its place and its trash. Who sees the pages of the place sees its boards, a share of a
-- single page reaches none (app.account_shared_pages names pages only).
--
-- The changes of a workspace need nothing of their own: an entry about a board always has its place and is
-- for everybody there, as the policy change_select has it.

CREATE TABLE app.board (
  id                 uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  place_id           uuid        NOT NULL,
  name               text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  -- For the order of the lists, like that of files.
  name_key           text        GENERATED ALWAYS AS (lower(left(name, 60))) STORED,
  version            integer     NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token   uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  -- Of name and place.
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  updated_by_token   uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  deleted_at         timestamptz,
  deleted_by         uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  deleted_by_token   uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  deleted_token_name text,
  CONSTRAINT board_place_fkey FOREIGN KEY (place_id, workspace_id)
    REFERENCES app.place (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT board_deletion_check CHECK (
    deleted_at IS NOT NULL OR num_nonnulls(deleted_by, deleted_by_token, deleted_token_name) = 0)
);
CREATE INDEX board_place_name_idx ON app.board (place_id, name_key, id);
CREATE INDEX board_workspace_name_idx ON app.board (workspace_id, name_key, id);
CREATE INDEX board_created_by_idx ON app.board (created_by);
CREATE INDEX board_created_by_token_idx ON app.board (created_by_token);
CREATE INDEX board_updated_by_idx ON app.board (updated_by);
CREATE INDEX board_updated_by_token_idx ON app.board (updated_by_token);
CREATE INDEX board_trash_idx ON app.board (place_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX board_deleted_at_idx ON app.board (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX board_deleted_by_idx ON app.board (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX board_deleted_by_token_idx ON app.board (deleted_by_token) WHERE deleted_by_token IS NOT NULL;

-- An archived place is only read: no board comes, goes, changes or leaves its trash. A base takes none, for it
-- app.place_is_open is never true. Definer for that function. Not for a change of the other columns, by which
-- the end of an account or token reaches archived places too.
CREATE FUNCTION app.check_board() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.place_is_open(NEW.place_id)
     OR (TG_OP = 'UPDATE' AND NEW.place_id <> OLD.place_id AND NOT app.place_is_open(OLD.place_id)) THEN
    RAISE EXCEPTION 'the boards of an archived place do not change' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' OR (NEW.name, NEW.place_id) IS DISTINCT FROM (OLD.name, OLD.place_id) THEN
    NEW.updated_at := now();
    NEW.updated_by := app.acting_account();
    NEW.updated_by_token := app.acting_token();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER board_check BEFORE INSERT OR UPDATE OF name, place_id, deleted_at ON app.board
  FOR EACH ROW EXECUTE FUNCTION app.check_board();
CREATE TRIGGER board_version BEFORE UPDATE ON app.board
  FOR EACH ROW WHEN ((OLD.name, OLD.place_id, OLD.deleted_at) IS DISTINCT FROM (NEW.name, NEW.place_id, NEW.deleted_at))
  EXECUTE FUNCTION app.count_version();
-- By the same function as for pages: the columns have the same names.
CREATE TRIGGER board_deletion BEFORE UPDATE ON app.board
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL))
  EXECUTE FUNCTION app.stamp_page_deletion();

ALTER TABLE app.board ENABLE ROW LEVEL SECURITY;
CREATE POLICY board_select ON app.board FOR SELECT
  USING (deleted_at IS NULL AND place_id IN (SELECT app.places_with_permission('project.view')));
CREATE POLICY board_insert ON app.board FOR INSERT
  WITH CHECK (
    app.has_place_permission(place_id, 'project.edit')
    AND deleted_at IS NULL
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
  );
-- A move to another place needs the right in both.
CREATE POLICY board_update ON app.board FOR UPDATE
  USING (app.has_place_permission(place_id, 'project.edit'))
  WITH CHECK (app.has_place_permission(place_id, 'project.edit'));
-- Only inside withTrash of src/lib/boards/trash.ts, which sets buketz.board_trash, as for pages.
CREATE POLICY board_trash_select ON app.board FOR SELECT
  USING (
    (SELECT current_setting('buketz.board_trash', true)) = 'on'
    AND app.trash_until(workspace_id, deleted_at) > now()
    AND place_id IN (SELECT app.places_with_permission('project.edit'))
  );
-- The worker acts for no account. All it reaches are boards whose time in the trash is over.
CREATE POLICY board_expired_select ON app.board FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL AND app.trash_until(workspace_id, deleted_at) <= now());
CREATE POLICY board_expired_delete ON app.board FOR DELETE
  USING ((SELECT app.acting_account()) IS NULL AND app.trash_until(workspace_id, deleted_at) <= now());

CREATE TRIGGER board_note_purged AFTER DELETE ON app.board
  FOR EACH ROW EXECUTE FUNCTION app.note_purged();

-- As before, also for boards: one in a personal area is only told to those who see the area.
CREATE OR REPLACE FUNCTION app.note_purged() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  places uuid[];
BEGIN
  -- Nothing to keep when the whole workspace goes.
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id) THEN
    places := CASE TG_TABLE_NAME
      WHEN 'page' THEN ARRAY[to_jsonb(OLD) ->> 'place_id']::uuid[]
      WHEN 'file' THEN ARRAY[to_jsonb(OLD) ->> 'place_id']::uuid[]
      WHEN 'board' THEN ARRAY[to_jsonb(OLD) ->> 'place_id']::uuid[]
      WHEN 'project' THEN ARRAY[OLD.id]
      ELSE ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = OLD.id) END;
    INSERT INTO app.purged (id, workspace_id, private_ids)
      VALUES (OLD.id, OLD.workspace_id,
              CASE WHEN (SELECT bool_and(app.is_private_place(p.id)) FROM unnest(places) p (id)) THEN places END)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN OLD;
END;
$$;

-- As before, also for boards.
CREATE OR REPLACE FUNCTION app.rename_page_deletion_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.page SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.file SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  UPDATE app.board SET deleted_token_name = NEW.name WHERE deleted_by_token = NEW.id;
  RETURN NULL;
END;
$$;

-- As before, also for boards. One in a personal area does not count, as nothing in it does.
CREATE OR REPLACE FUNCTION app.unconfirmed_trash_loss(
  ws uuid, own integer, most jsonb, shorter boolean, confirmed integer
) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lost.entries
    FROM (SELECT count(*)::integer AS entries
            FROM (SELECT t.workspace_id, t.deleted_at FROM app.task t
                   WHERE t.deleted_at IS NOT NULL AND NOT app.is_private_task(t.id)
                  UNION ALL
                  SELECT p.workspace_id, p.deleted_at FROM app.page p
                   WHERE p.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(p.place_id)
                  UNION ALL
                  SELECT f.workspace_id, f.deleted_at FROM app.file f
                   WHERE f.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(f.place_id)
                  UNION ALL
                  SELECT b.workspace_id, b.deleted_at FROM app.board b
                   WHERE b.deleted_at IS NOT NULL
                     AND NOT app.is_private_place(b.place_id)
                  UNION ALL
                  SELECT x.workspace_id, x.deleted_at FROM app.trashed_place x
                   WHERE x.purge_started_at IS NULL AND NOT app.is_private_place(x.place_id)) e
            JOIN app.workspace_setting s ON s.workspace_id = e.workspace_id
           WHERE (ws IS NULL OR e.workspace_id = ws)
             AND app.trash_end(e.deleted_at, app.effective_trash_days(
                   CASE WHEN ws IS NULL THEN s.trash_days ELSE own END, most)) <= now()
             AND app.trash_until(e.workspace_id, e.deleted_at) > now()) lost
   WHERE (shorter OR lost.entries > 0) AND confirmed IS DISTINCT FROM lost.entries
$$;

-- As before, also with the boards of the place. They go before the place itself, while app.note_purged still
-- knows whether it is private.
CREATE OR REPLACE FUNCTION app.purge_place(p uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.trashed_place;
  batch uuid[];
  shown uuid[];
  assignee record;
  released uuid[] := '{}';
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whoever restores the place holds it too. Every statement below sees what they did.
  PERFORM app.lock_place_members(p);
  -- From the outside in, like app.lock_file_in_order.
  PERFORM app.lock_places(ARRAY[p]);
  SELECT x.* INTO target FROM app.trashed_place x
   WHERE x.place_id = p
     AND (x.purge_started_at IS NOT NULL OR app.trash_until(x.workspace_id, x.deleted_at) <= now());
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF target.purge_started_at IS NULL THEN
    UPDATE app.trashed_place x SET purge_started_at = now() WHERE x.place_id = p;
  END IF;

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
    PERFORM set_config('buketz.acting_account', COALESCE(target.deleted_by::text, ''), true);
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
    PERFORM app.lock_page_tree(target.workspace_id);
    -- Those without a page below, so that every call finds some.
    DELETE FROM app.page g WHERE g.id IN (
      SELECT l.id FROM app.page l
       WHERE l.place_id = p AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = l.id)
       LIMIT most);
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

  DELETE FROM app.base_entry b WHERE b.id IN (SELECT e.id FROM app.base_entry e WHERE e.base_id = p LIMIT most);
  IF FOUND THEN
    RETURN true;
  END IF;

  EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', target.kind) USING p;
  RETURN false;
END;
$$;

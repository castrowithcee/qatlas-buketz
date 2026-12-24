-- The content of a board, stored like that of a page: what counts is the log of its changes in
-- app.board_change, each a Yjs update. A checkpoint in app.board_state holds the whole state at one
-- revision, so the current content is the last checkpoint with every change after it. Every board
-- has one from the start: without it the content is damaged and never an empty board.
--
-- A document only grows. When it is written anew it gets the next generation, as a checkpoint of the
-- revision it has. Yjs drops a change of another generation without a word, so whoever writes names
-- the one it knows.

ALTER TABLE app.board
  ADD CONSTRAINT board_id_workspace_id_key UNIQUE (id, workspace_id),
  ADD COLUMN background   text    NOT NULL DEFAULT '#ffffff' CHECK (char_length(background) BETWEEN 1 AND 32),
  ADD COLUMN grid_size    integer CHECK (grid_size BETWEEN 1 AND 1000),
  ADD COLUMN grid_enabled boolean NOT NULL DEFAULT false;

-- As before, also for background and grid.
CREATE OR REPLACE FUNCTION app.check_board() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.place_is_open(NEW.place_id)
     OR (TG_OP = 'UPDATE' AND NEW.place_id <> OLD.place_id AND NOT app.place_is_open(OLD.place_id)) THEN
    RAISE EXCEPTION 'the boards of an archived place do not change' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' OR (NEW.name, NEW.place_id, NEW.background, NEW.grid_size, NEW.grid_enabled)
     IS DISTINCT FROM (OLD.name, OLD.place_id, OLD.background, OLD.grid_size, OLD.grid_enabled) THEN
    NEW.updated_at := now();
    NEW.updated_by := app.acting_account();
    NEW.updated_by_token := app.acting_token();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER board_check ON app.board;
CREATE TRIGGER board_check
  BEFORE INSERT OR UPDATE OF name, place_id, deleted_at, background, grid_size, grid_enabled ON app.board
  FOR EACH ROW EXECUTE FUNCTION app.check_board();
DROP TRIGGER board_version ON app.board;
CREATE TRIGGER board_version BEFORE UPDATE ON app.board
  FOR EACH ROW WHEN (
    (OLD.name, OLD.place_id, OLD.deleted_at, OLD.background, OLD.grid_size, OLD.grid_enabled)
    IS DISTINCT FROM (NEW.name, NEW.place_id, NEW.deleted_at, NEW.background, NEW.grid_size, NEW.grid_enabled))
  EXECUTE FUNCTION app.count_version();

-- One row per board. Its lock orders the changes, which leaves no gap between the revisions.
CREATE TABLE app.board_head (
  board_id         uuid    NOT NULL PRIMARY KEY,
  workspace_id     uuid    NOT NULL,
  revision         integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  -- Of the document, raised when it is written anew.
  generation       integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  -- Of the last checkpoint, and how large it and the log after it are.
  state_revision   integer NOT NULL DEFAULT 0 CHECK (state_revision BETWEEN 0 AND revision),
  state_bytes      integer NOT NULL CHECK (state_bytes > 0),
  log_bytes        bigint  NOT NULL DEFAULT 0 CHECK (log_bytes >= 0),
  -- Highest revision that a version covers. The log up to it may be deleted.
  covered_revision integer CHECK (covered_revision BETWEEN 0 AND revision),
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE
);

CREATE TABLE app.board_state (
  board_id     uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  revision     integer     NOT NULL CHECK (revision >= 0),
  generation   integer     NOT NULL CHECK (generation > 0),
  -- Of the document, see BOARD_FORMAT in src/lib/boards/format.
  format       integer     NOT NULL CHECK (format > 0),
  state        bytea       NOT NULL CHECK (octet_length(state) > 0),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (board_id, revision, generation),
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE
);
-- Deferred, because both rows come and go together.
ALTER TABLE app.board_head ADD CONSTRAINT board_head_state_fkey FOREIGN KEY (board_id, state_revision, generation)
  REFERENCES app.board_state (board_id, revision, generation) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE app.board_change (
  board_id         uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  revision         integer     NOT NULL CHECK (revision > 0),
  yjs_update       bytea       NOT NULL CHECK (octet_length(yjs_update) > 0),
  -- IDs of those it added, changed or removed.
  elements         text[]      NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  -- Not the start of the transaction, which may have waited for the lock of the board.
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (board_id, revision),
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX board_change_created_by_idx ON app.board_change (created_by);
CREATE INDEX board_change_created_by_token_idx ON app.board_change (created_by_token);

-- A version holds the elements themselves and so outlasts every generation. Nobody changes one.
CREATE TABLE app.board_version (
  board_id         uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  number           integer     NOT NULL CHECK (number > 0),
  board_name       text        NOT NULL,
  background       text        NOT NULL,
  grid_size        integer,
  grid_enabled     boolean     NOT NULL,
  reason           text        NOT NULL CHECK (reason IN (
    'automatic', 'requested', 'before_agent', 'agent', 'before_restore', 'before_replace')),
  name             text        CHECK (char_length(name) BETWEEN 1 AND 200),
  revision         integer     NOT NULL CHECK (revision >= 0),
  format           integer     NOT NULL CHECK (format > 0),
  -- Not jsonb, which refuses some characters that a text on a board may hold.
  elements         json        NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (board_id, number),
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT board_version_named_check CHECK ((reason = 'requested') = (name IS NOT NULL))
);
CREATE INDEX board_version_created_by_idx ON app.board_version (created_by);
CREATE INDEX board_version_created_by_token_idx ON app.board_version (created_by_token);

-- Everybody with a change since the version before.
CREATE TABLE app.board_version_actor (
  board_id     uuid    NOT NULL,
  workspace_id uuid    NOT NULL,
  number       integer NOT NULL,
  -- In the order of their first change.
  position     integer NOT NULL,
  account_id   uuid    REFERENCES app.auth_user (id) ON DELETE SET NULL,
  token_id     uuid    REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name   text,
  PRIMARY KEY (board_id, number, position),
  FOREIGN KEY (board_id, number) REFERENCES app.board_version (board_id, number) ON DELETE CASCADE,
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX board_version_actor_account_id_idx ON app.board_version_actor (account_id);
CREATE INDEX board_version_actor_token_id_idx ON app.board_version_actor (token_id);

-- As app.rename_page_version_token.
CREATE FUNCTION app.rename_board_version_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.board_version_actor SET token_name = NEW.name WHERE token_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_board_version_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.rename_board_version_token();

-- Every board has a head and the state of an empty document. Definer: no other way adds a head, so
-- there is no policy for it.
CREATE FUNCTION app.add_board_head() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
    VALUES (NEW.id, NEW.workspace_id, 0, 1, 1, '\x0000');
  INSERT INTO app.board_head (board_id, workspace_id, state_bytes) VALUES (NEW.id, NEW.workspace_id, 2);
  RETURN NULL;
END;
$$;
CREATE TRIGGER board_head_added AFTER INSERT ON app.board
  FOR EACH ROW EXECUTE FUNCTION app.add_board_head();

-- Tells who holds a board open that it has a new revision or generation, like app.notify_page_change.
CREATE FUNCTION app.notify_board_change() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_boards', NEW.board_id || ' ' || NEW.revision || ' ' || NEW.generation);
  RETURN NULL;
END;
$$;
CREATE TRIGGER board_change_notify AFTER UPDATE OF revision, generation ON app.board_head
  FOR EACH ROW WHEN ((OLD.revision, OLD.generation) IS DISTINCT FROM (NEW.revision, NEW.generation))
  EXECUTE FUNCTION app.notify_board_change();

-- The ways to lose a board that are none to lose its place, see app.notify_access.
CREATE TRIGGER board_access_ended AFTER DELETE ON app.board
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('workspace_id');
CREATE TRIGGER board_access_moved AFTER UPDATE OF place_id ON app.board
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.notify_access('workspace_id');
CREATE TRIGGER board_access_trashed AFTER UPDATE OF deleted_at ON app.board
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app.notify_access('workspace_id');

-- Whether the content of the board may change now: not in the trash, with the right to edit in its
-- place, and that is not archived. Never null.
CREATE FUNCTION app.may_draw_on(of_board uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.board b
     WHERE b.id = of_board AND b.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM app.project x WHERE x.id = b.place_id AND x.archived_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = b.place_id AND x.archived_at IS NOT NULL)
       AND app.has_place_permission(b.place_id, 'project.edit'))
$$;

ALTER TABLE app.board_head ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.board_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.board_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.board_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.board_version_actor ENABLE ROW LEVEL SECURITY;

-- The subselects are subject to the policies of app.board and app.board_head. They follow a board
-- that moves to another place.
CREATE POLICY board_head_select ON app.board_head FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.board b WHERE b.id = board_id));
CREATE POLICY board_head_update ON app.board_head FOR UPDATE
  USING (app.may_draw_on(board_id)) WITH CHECK (app.may_draw_on(board_id));

-- Who may see the board gets what the current content consists of. Everything older is for those who
-- edit, whose changes may be based on it. No update and no delete policy for both tables.
CREATE POLICY board_state_select ON app.board_state FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM app.board_head h
             WHERE h.board_id = board_state.board_id AND h.state_revision = board_state.revision
               AND h.generation = board_state.generation)
    OR EXISTS (SELECT 1 FROM app.board b
                WHERE b.id = board_state.board_id
                  AND b.place_id IN (SELECT app.places_with_permission('project.edit')))
  );
CREATE POLICY board_state_insert ON app.board_state FOR INSERT
  WITH CHECK (app.may_draw_on(board_id));
CREATE POLICY board_change_select ON app.board_change FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM app.board_head h
             WHERE h.board_id = board_change.board_id AND h.state_revision < board_change.revision)
    OR EXISTS (SELECT 1 FROM app.board b
                WHERE b.id = board_change.board_id
                  AND b.place_id IN (SELECT app.places_with_permission('project.edit')))
  );
CREATE POLICY board_change_insert ON app.board_change FOR INSERT
  WITH CHECK (
    created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND app.may_draw_on(board_id)
  );

-- No policy for writing: only app.save_board_version does.
CREATE POLICY board_version_select ON app.board_version FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.board b
                  WHERE b.id = board_version.board_id
                    AND b.place_id IN (SELECT app.places_with_permission('project.history'))));
CREATE POLICY board_version_actor_select ON app.board_version_actor FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.board b
                  WHERE b.id = board_version_actor.board_id
                    AND b.place_id IN (SELECT app.places_with_permission('project.history'))));

-- Who has changed something up to the revision that no version has yet: elements, or since the last
-- version name, background or grid. Of the latter only the last one is known. Internal.
CREATE FUNCTION app.unsaved_board_actors(of_board uuid, up_to integer)
  RETURNS TABLE (account uuid, token uuid, at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT x.account, x.token, min(x.at) FROM (
    SELECT c.created_by, c.created_by_token, c.created_at
      FROM app.board_head h
      JOIN app.board_change c ON c.board_id = h.board_id
       AND c.revision > COALESCE(h.covered_revision, 0) AND c.revision <= up_to
     WHERE h.board_id = of_board
    UNION ALL
    SELECT b.updated_by, b.updated_by_token, b.updated_at
      FROM app.board b
      JOIN LATERAL (
        SELECT l.board_name, l.background, l.grid_size, l.grid_enabled FROM app.board_version l
         WHERE l.board_id = b.id ORDER BY l.number DESC LIMIT 1) v ON true
     WHERE b.id = of_board
       AND (b.name, b.background, b.grid_size, b.grid_enabled)
           IS DISTINCT FROM (v.board_name, v.background, v.grid_size, v.grid_enabled)
  ) x (account, token, at) GROUP BY x.account, x.token
$$;
REVOKE EXECUTE ON FUNCTION app.unsaved_board_actors(uuid, integer) FROM PUBLIC;

-- Whether a version for the reason would hold anything new, before its elements are written out. What
-- an agent itself has changed before belongs to its own version. Definer: also for who may edit but
-- not see the history.
CREATE FUNCTION app.board_version_is_due(of_board uuid, up_to integer, why text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.may_draw_on(of_board) AND (why = 'requested' OR EXISTS (
    SELECT 1 FROM app.unsaved_board_actors(of_board, up_to) a
     WHERE why <> 'before_agent'
        OR (a.account, a.token) IS DISTINCT FROM (app.acting_account(), app.acting_token())))
$$;

-- Adds a version with the elements of the revision `saved`, as app.save_page_version does. Returns
-- its number, or null when there is nothing to save. Without `saved` and `saved_elements` it is the
-- current revision with the elements the last version holds of it. When that is an older one,
-- nothing is saved.
--
-- Definer and the only way to a version, so that nobody makes up its actors. It needs the right to
-- edit, but not the one to see the history.
CREATE FUNCTION app.save_board_version(
  of_board uuid, saved integer, saved_format integer, saved_elements json, why text, label text
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  head app.board_head;
  found_revision integer;
  found_format integer := saved_format;
  found_elements json := saved_elements;
  -- Both of one length, one entry per actor.
  accounts uuid[];
  tokens uuid[];
  added integer;
BEGIN
  -- The lock of the head orders the changes of the content, and with them the numbers.
  SELECT h.* INTO head FROM app.board_head h WHERE h.board_id = of_board FOR UPDATE;
  IF NOT FOUND OR NOT app.may_draw_on(of_board) THEN
    RAISE EXCEPTION 'the board cannot be edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  found_revision := COALESCE(saved, head.revision);
  -- An older revision never comes after a newer one.
  IF NOT app.board_version_is_due(of_board, found_revision, why)
     OR (why <> 'requested' AND found_revision < COALESCE(head.covered_revision, 0)) THEN
    RETURN NULL;
  END IF;
  IF found_elements IS NULL THEN
    SELECT v.format, v.elements INTO found_format, found_elements FROM app.board_version v
     WHERE v.board_id = of_board AND v.revision = found_revision ORDER BY v.number DESC LIMIT 1;
  END IF;
  IF found_elements IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT array_agg(a.account ORDER BY a.at, a.account, a.token), array_agg(a.token ORDER BY a.at, a.account, a.token)
    INTO accounts, tokens FROM app.unsaved_board_actors(of_board, found_revision) a;
  SELECT COALESCE(max(v.number), 0) + 1 INTO added FROM app.board_version v WHERE v.board_id = of_board;
  -- The worker saves in the name of the last writer, who did not ask for it.
  INSERT INTO app.board_version (board_id, workspace_id, number, board_name, background, grid_size, grid_enabled,
                                 reason, name, revision, format, elements, created_by, created_by_token)
  SELECT b.id, b.workspace_id, added, b.name, b.background, b.grid_size, b.grid_enabled,
         why, label, found_revision, found_format, found_elements,
         CASE WHEN why <> 'automatic' THEN app.acting_account() END,
         CASE WHEN why <> 'automatic' THEN app.acting_token() END
    FROM app.board b WHERE b.id = of_board;
  INSERT INTO app.board_version_actor (board_id, workspace_id, number, position, account_id, token_id, token_name)
  SELECT of_board, head.workspace_id, added, o.position, o.account, o.token,
         (SELECT t.name FROM app.api_token t WHERE t.id = o.token)
    FROM unnest(accounts, tokens) WITH ORDINALITY o (account, token, position)
   WHERE o.account IS NOT NULL;
  UPDATE app.board_head h SET covered_revision = GREATEST(COALESCE(head.covered_revision, 0), found_revision)
   WHERE h.board_id = of_board;
  RETURN added;
END;
$$;

-- As app.record_page_change, for the job that tells the changes of the workspace about the content.
CREATE FUNCTION app.record_board_change(of_board uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_board record;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker records this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- From the outside in, see app.lock_places.
  PERFORM app.lock_places(ARRAY(SELECT b.place_id FROM app.board b WHERE b.id = of_board));
  -- Locked before the head of the sequence, so that it does not move in between.
  SELECT b.workspace_id, b.place_id, b.version INTO found_board
    FROM app.board b WHERE b.id = of_board AND b.deleted_at IS NULL FOR SHARE;
  IF FOUND THEN
    PERFORM app.append_change(found_board.workspace_id, found_board.place_id, 'board', of_board,
      'upsert', found_board.version, NULL);
  END IF;
END;
$$;

-- As app.delete_covered_page_history. Of two states of one revision the older generation goes.
CREATE FUNCTION app.delete_covered_board_history(batch integer) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH kept AS (
    SELECT h.board_id, s.revision, s.generation
      FROM app.board_head h
     CROSS JOIN LATERAL (
       SELECT x.revision, x.generation FROM app.board_state x
        WHERE x.board_id = h.board_id
          AND x.revision <= LEAST(h.state_revision, h.covered_revision,
                -- The oldest revision that may still be a base.
                COALESCE((SELECT min(c.revision) - 1 FROM app.board_change c
                           WHERE c.board_id = h.board_id
                             AND c.created_at > now() - interval '25 hours'), h.revision))
        ORDER BY x.revision DESC, x.generation DESC LIMIT 1) s
     WHERE h.covered_revision IS NOT NULL
  ), changes AS (
    DELETE FROM app.board_change d
     WHERE (d.board_id, d.revision) IN (
       SELECT c.board_id, c.revision FROM kept k
         JOIN app.board_change c ON c.board_id = k.board_id AND c.revision <= k.revision
        LIMIT batch)
    RETURNING 1
  ), states AS (
    DELETE FROM app.board_state d
     WHERE (d.board_id, d.revision, d.generation) IN (
       SELECT s.board_id, s.revision, s.generation FROM kept k
         JOIN app.board_state s ON s.board_id = k.board_id
          AND (s.revision, s.generation) < (k.revision, k.generation)
        LIMIT batch)
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM changes)::integer + (SELECT count(*) FROM states)::integer
$$;

-- As app.live_access for the connections to boards. Nobody edits one in an archived place.
CREATE FUNCTION app.live_board_access(sessions uuid[], accounts uuid[], boards uuid[])
  RETURNS TABLE (signed_in boolean, workspace_id uuid, may_view boolean, may_edit boolean, may_history boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_session s JOIN app.auth_user u ON u.id = s.user_id
                  WHERE s.id = c.session AND s.user_id = c.account AND s.expires_at > now()
                    AND u.locked_at IS NULL),
         b.workspace_id,
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.view') a WHERE a.place_id = b.place_id),
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.edit') a WHERE a.place_id = b.place_id)
           AND NOT EXISTS (SELECT 1 FROM app.project x WHERE x.id = b.place_id AND x.archived_at IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = b.place_id AND x.archived_at IS NOT NULL),
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.history') a WHERE a.place_id = b.place_id)
    FROM unnest(sessions, accounts, boards) WITH ORDINALITY AS c (session, account, board, n)
    LEFT JOIN app.board b ON b.id = c.board AND b.deleted_at IS NULL
   ORDER BY c.n
$$;

-- As app.live_agent_changes for a board.
CREATE FUNCTION app.live_board_agent_changes(of_board uuid, after integer, up_to integer)
  RETURNS TABLE (elements text[], token_name text, account_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT array_agg(DISTINCT e.id), t.name, u.name
    FROM app.board_change c
   CROSS JOIN LATERAL unnest(c.elements) AS e (id)
    JOIN app.api_token t ON t.id = c.created_by_token
    LEFT JOIN app.auth_user u ON u.id = c.created_by
   WHERE c.board_id = of_board AND c.revision > after AND c.revision <= up_to
   GROUP BY c.created_by_token, t.name, u.name
$$;

-- Last, because the deferred foreign key leaves events that no ALTER TABLE may follow.
INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
  SELECT id, workspace_id, 0, 1, 1, '\x0000' FROM app.board;
INSERT INTO app.board_head (board_id, workspace_id, state_bytes) SELECT id, workspace_id, 2 FROM app.board;

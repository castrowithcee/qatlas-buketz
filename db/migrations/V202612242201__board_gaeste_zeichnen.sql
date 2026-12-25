-- What guests of a board read, draw and upload, see the migration before. Whatever they leave behind names
-- them as guests, by the name they gave themselves and never by an account. That name goes with the board.

ALTER TABLE app.board_change
  ADD COLUMN guest_name text,
  ADD CONSTRAINT board_change_guest_check CHECK (guest_name IS NULL OR num_nonnulls(created_by, created_by_token) = 0);
ALTER TABLE app.board_version_actor
  ADD COLUMN guest_name text,
  ADD CONSTRAINT board_version_actor_guest_check
    CHECK (guest_name IS NULL OR num_nonnulls(account_id, token_id, token_name) = 0);
ALTER TABLE app.board_version
  DROP CONSTRAINT board_version_reason_check,
  ADD CONSTRAINT board_version_reason_check CHECK (reason IN (
    'automatic', 'requested', 'before_agent', 'agent', 'before_guest', 'before_restore', 'before_replace'));
-- Since when nobody is known for a change that is not in the log any more, see app.author_sees.
ALTER TABLE app.board_head ADD COLUMN guests_drew boolean NOT NULL DEFAULT false;

-- Whether a guest has uploaded the file, and with it the first version. Later ones are of members.
ALTER TABLE app.file ADD COLUMN by_guest boolean NOT NULL DEFAULT false;
-- The files of guests, as long as there is the board. Its place alone decides who sees them.
CREATE TABLE app.board_guest_file (
  file_id      uuid NOT NULL PRIMARY KEY,
  workspace_id uuid NOT NULL,
  board_id     uuid NOT NULL,
  -- Only this session may put the file on the board. Null once it has ended.
  guest_id     uuid REFERENCES app.board_guest (id) ON DELETE SET NULL,
  guest_name   text NOT NULL,
  FOREIGN KEY (file_id, workspace_id) REFERENCES app.file (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX board_guest_file_board_id_idx ON app.board_guest_file (board_id);
CREATE INDEX board_guest_file_guest_id_idx ON app.board_guest_file (guest_id);
REVOKE ALL ON app.board_guest_file FROM buketz_app;
GRANT SELECT (file_id, guest_name) ON app.board_guest_file TO buketz_app;
ALTER TABLE app.board_guest_file ENABLE ROW LEVEL SECURITY;
-- Subject to the policies of app.file.
CREATE POLICY board_guest_file_select ON app.board_guest_file FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.file f WHERE f.id = file_id));

-- As before, also with guests.
DROP FUNCTION app.unsaved_board_actors(uuid, integer);
CREATE FUNCTION app.unsaved_board_actors(of_board uuid, up_to integer)
  RETURNS TABLE (account uuid, token uuid, guest text, at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT x.account, x.token, x.guest, min(x.at) FROM (
    SELECT c.created_by, c.created_by_token, c.guest_name, c.created_at
      FROM app.board_head h
      JOIN app.board_change c ON c.board_id = h.board_id
       AND c.revision > COALESCE(h.covered_revision, 0) AND c.revision <= up_to
     WHERE h.board_id = of_board
    UNION ALL
    SELECT b.updated_by, b.updated_by_token, NULL, b.updated_at
      FROM app.board b
      JOIN LATERAL (
        SELECT l.board_name, l.background, l.grid_size, l.grid_enabled FROM app.board_version l
         WHERE l.board_id = b.id ORDER BY l.number DESC LIMIT 1) v ON true
     WHERE b.id = of_board
       AND (b.name, b.background, b.grid_size, b.grid_enabled)
           IS DISTINCT FROM (v.board_name, v.background, v.grid_size, v.grid_enabled)
  ) x (account, token, guest, at) GROUP BY x.account, x.token, x.guest
$$;

-- Whether the content of the board may change at all, whoever does it. Never null.
CREATE FUNCTION app.board_takes_changes(of_board uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.board b
     WHERE b.id = of_board AND b.deleted_at IS NULL AND NOT app.is_place_trashed(b.place_id)
       AND NOT EXISTS (SELECT 1 FROM app.project x WHERE x.id = b.place_id AND x.archived_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = b.place_id AND x.archived_at IS NOT NULL))
$$;

-- What app.save_board_version did after its checks. Needs the lock of the head. Internal.
CREATE FUNCTION app.add_board_version(
  of_board uuid, found_revision integer, found_format integer, found_elements json, why text, label text
) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- All of one length, one entry per actor.
  accounts uuid[];
  tokens uuid[];
  guests text[];
  added integer;
BEGIN
  SELECT array_agg(a.account ORDER BY a.at, a.account, a.token, a.guest),
         array_agg(a.token ORDER BY a.at, a.account, a.token, a.guest),
         array_agg(a.guest ORDER BY a.at, a.account, a.token, a.guest)
    INTO accounts, tokens, guests FROM app.unsaved_board_actors(of_board, found_revision) a;
  SELECT COALESCE(max(v.number), 0) + 1 INTO added FROM app.board_version v WHERE v.board_id = of_board;
  -- The worker saves in the name of the last writer, who did not ask for it.
  INSERT INTO app.board_version (board_id, workspace_id, number, board_name, background, grid_size, grid_enabled,
                                 reason, name, revision, format, elements, created_by, created_by_token)
  SELECT b.id, b.workspace_id, added, b.name, b.background, b.grid_size, b.grid_enabled,
         why, label, found_revision, found_format, found_elements,
         CASE WHEN why <> 'automatic' THEN app.acting_account() END,
         CASE WHEN why <> 'automatic' THEN app.acting_token() END
    FROM app.board b WHERE b.id = of_board;
  INSERT INTO app.board_version_actor (board_id, workspace_id, number, position, account_id, token_id, token_name, guest_name)
  SELECT b.id, b.workspace_id, added, o.position, o.account, o.token,
         (SELECT t.name FROM app.api_token t WHERE t.id = o.token), o.guest
    FROM app.board b
   CROSS JOIN LATERAL unnest(accounts, tokens, guests) WITH ORDINALITY o (account, token, guest, position)
   WHERE b.id = of_board AND num_nonnulls(o.account, o.guest) > 0;
  UPDATE app.board_head h SET covered_revision = GREATEST(COALESCE(h.covered_revision, 0), found_revision)
   WHERE h.board_id = of_board;
  RETURN added;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.unsaved_board_actors(uuid, integer), app.board_takes_changes(uuid),
  app.add_board_version(uuid, integer, integer, json, text, text) FROM PUBLIC;

-- As before, but the worker, which acts for no account, saves what rests after the change of a guest.
CREATE OR REPLACE FUNCTION app.board_version_is_due(of_board uuid, up_to integer, why text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.acting_account() IS NULL THEN why = 'automatic' AND app.board_takes_changes(of_board)
              ELSE app.may_draw_on(of_board) END
     AND (why = 'requested' OR EXISTS (
       SELECT 1 FROM app.unsaved_board_actors(of_board, up_to) a
        WHERE why <> 'before_agent'
           OR a.guest IS NOT NULL
           OR (a.account, a.token) IS DISTINCT FROM (app.acting_account(), app.acting_token())))
$$;
CREATE OR REPLACE FUNCTION app.save_board_version(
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
BEGIN
  IF app.acting_account() IS NULL THEN
    -- From the outside in. Whoever acts for an account holds them already.
    PERFORM app.lock_places(ARRAY(SELECT b.place_id FROM app.board b WHERE b.id = of_board));
    PERFORM 1 FROM app.board b WHERE b.id = of_board FOR KEY SHARE;
  END IF;
  -- The lock of the head orders the changes of the content, and with them the numbers.
  SELECT h.* INTO head FROM app.board_head h WHERE h.board_id = of_board FOR UPDATE;
  IF app.acting_account() IS NULL AND NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF app.acting_account() IS NOT NULL AND (head.board_id IS NULL OR NOT app.may_draw_on(of_board)) THEN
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
  RETURN app.add_board_version(of_board, found_revision, found_format, found_elements, why, label);
END;
$$;

-- Writes the document of a board anew after the change of a guest, see rewriteGrownBoard of
-- src/lib/boards/content-follow.ts. False when somebody has drawn within the time `rest`, then it is to be
-- tried later. For the worker, which acts for no account.
CREATE FUNCTION app.rewrite_board(
  of_board uuid, at_revision integer, at_generation integer, rest interval, new_format integer, new_state bytea
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  head app.board_head;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker writes a board anew' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.lock_places(ARRAY(SELECT b.place_id FROM app.board b WHERE b.id = of_board));
  PERFORM 1 FROM app.board b WHERE b.id = of_board FOR KEY SHARE;
  SELECT h.* INTO head FROM app.board_head h WHERE h.board_id = of_board FOR UPDATE;
  IF NOT FOUND OR head.generation <> at_generation OR NOT app.board_takes_changes(of_board) THEN
    RETURN true;
  END IF;
  IF head.revision <> at_revision OR EXISTS (
       SELECT 1 FROM app.board_change c WHERE c.board_id = of_board AND c.created_at > now() - rest) THEN
    RETURN false;
  END IF;
  INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
    VALUES (of_board, head.workspace_id, at_revision, at_generation + 1, new_format, new_state);
  UPDATE app.board_head h
     SET state_revision = at_revision, generation = at_generation + 1, state_bytes = octet_length(new_state), log_bytes = 0
   WHERE h.board_id = of_board;
  RETURN true;
END;
$$;

-- What a guest puts there leads to nothing of the instance.

-- As before. A guest sees nothing, and once guests have drawn, a change that has left the log may be one of
-- theirs.
CREATE OR REPLACE FUNCTION app.author_sees(of_content uuid, of_part text, kind text, target uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  author record;
  seen boolean;
BEGIN
  IF app.acting_account() IS NULL THEN
    SELECT x.created_by, x.created_by_token INTO author FROM (
      (SELECT 1 AS n, g.created_by, g.created_by_token FROM app.content_change g
        WHERE g.content_id = of_content AND of_part = ANY (g.parts) ORDER BY g.revision DESC LIMIT 1)
      UNION ALL
      -- Not in the log, or not any more.
      SELECT 2, c.created_by, c.created_by_token FROM app.content c
       WHERE c.id = of_content
         AND NOT EXISTS (SELECT 1 FROM app.board_head h WHERE h.board_id = of_content AND h.guests_drew)) x
      ORDER BY x.n LIMIT 1;
    IF author.created_by IS NULL THEN
      RETURN false;
    END IF;
    PERFORM set_config('buketz.acting_account', author.created_by::text, true),
            set_config('buketz.acting_token', COALESCE(author.created_by_token::text, ''), true);
    seen := CASE WHEN kind = 'file' THEN app.sees_file(target) ELSE app.sees_link_end(kind, target) END;
    PERFORM set_config('buketz.acting_account', '', true), set_config('buketz.acting_token', '', true);
  ELSE
    seen := CASE WHEN kind = 'file' THEN app.sees_file(target) ELSE app.sees_link_end(kind, target) END;
  END IF;
  RETURN COALESCE(seen, false);
END;
$$;

-- Whether a guest may have been the last one to change the element.
CREATE FUNCTION app.is_drawn_by_guest(of_board uuid, element text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT h.guests_drew AND COALESCE(
           (SELECT c.guest_name IS NOT NULL FROM app.board_change c
             WHERE c.board_id = of_board AND element = ANY (c.elements) ORDER BY c.revision DESC LIMIT 1), true)
    FROM app.board_head h WHERE h.board_id = of_board
$$;
REVOKE EXECUTE ON FUNCTION app.is_drawn_by_guest(uuid, text) FROM PUBLIC;

-- As before, but what the board links to already counts for the element of a guest only where that element had
-- the link before.
CREATE OR REPLACE FUNCTION app.follow_board_content(
  of_board uuid, of_revision integer, words text, elements text[], kinds text[], targets uuid[]
) RETURNS TABLE (end_kind text, end_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
  wanted jsonb;
  files jsonb;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker follows a board' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- From the outside in, like the deletion of a workspace.
  PERFORM app.lock_places(ARRAY(SELECT b.place_id FROM app.board b WHERE b.id = of_board));
  -- Before the row in the search, which whoever changes the board takes after this one.
  SELECT b.workspace_id INTO ws FROM app.board b
   WHERE b.id = of_board AND b.deleted_at IS NULL FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO app.board_content AS c (board_id, workspace_id, revision, body)
    VALUES (of_board, ws, of_revision, words)
  ON CONFLICT (board_id) DO UPDATE SET revision = excluded.revision, body = excluded.body
    WHERE c.revision <= excluded.revision;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('element', x.element, 'file', x.target, 'shows', x.shows)), '[]')
    INTO files
    FROM (SELECT e.element, e.target, bool_or(e.kind = 'image') AS shows
            FROM unnest(elements, kinds, targets) AS e (element, kind, target)
            JOIN app.file f ON f.id = e.target AND f.workspace_id = ws
           WHERE e.kind IN ('image', 'file') GROUP BY e.element, e.target) x
   WHERE CASE WHEN x.shows OR EXISTS (SELECT 1 FROM app.board_file_usage u
                 WHERE u.board_id = of_board AND u.file_id = x.target
                   AND (u.element_id = x.element OR NOT app.is_drawn_by_guest(of_board, x.element))) THEN true
              ELSE app.author_sees(of_board, x.element, 'file', x.target) END;
  DELETE FROM app.board_file_usage u WHERE u.board_id = of_board;
  INSERT INTO app.board_file_usage (board_id, workspace_id, element_id, file_id, shows)
    SELECT of_board, ws, f.element, f.file, f.shows
      FROM jsonb_to_recordset(files) AS f (element text, file uuid, shows boolean);

  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('element', e.element, 'kind', e.kind, 'target', e.target)), '[]')
    INTO wanted
    FROM unnest(elements, kinds, targets) AS e (element, kind, target)
   WHERE CASE e.kind
           WHEN 'page' THEN EXISTS (SELECT 1 FROM app.page x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'task' THEN EXISTS (SELECT 1 FROM app.task x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'project' THEN EXISTS (SELECT 1 FROM app.project x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'teamspace' THEN EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'board' THEN e.target <> of_board
             AND EXISTS (SELECT 1 FROM app.board x WHERE x.id = e.target AND x.workspace_id = ws)
           ELSE false END
     AND CASE WHEN EXISTS (SELECT 1 FROM app.board_reference r WHERE r.board_id = of_board
                 AND COALESCE(r.target_page_id, r.target_task_id, r.target_project_id, r.target_teamspace_id,
                              r.target_board_id) = e.target
                 AND (r.element_id = e.element OR NOT app.is_drawn_by_guest(of_board, e.element))) THEN true
              ELSE app.author_sees(of_board, e.element, e.kind, e.target) END;
  RETURN QUERY
    WITH old AS (
      SELECT DISTINCT l.target_kind, l.target_id FROM app.link_end l
       WHERE l.origin = 'text' AND l.source_kind = 'board' AND l.source_id = of_board
    ), new AS (
      SELECT DISTINCT w.kind, w.target FROM jsonb_to_recordset(wanted) AS w (kind text, target uuid)
    )
    (SELECT * FROM old EXCEPT SELECT * FROM new)
    UNION ALL (SELECT * FROM new EXCEPT SELECT * FROM old);
  DELETE FROM app.board_reference r WHERE r.board_id = of_board;
  INSERT INTO app.board_reference (board_id, workspace_id, element_id, target_page_id, target_task_id,
                                   target_project_id, target_teamspace_id, target_board_id)
    SELECT of_board, ws, w.element, CASE WHEN w.kind = 'page' THEN w.target END,
           CASE WHEN w.kind = 'task' THEN w.target END, CASE WHEN w.kind = 'project' THEN w.target END,
           CASE WHEN w.kind = 'teamspace' THEN w.target END, CASE WHEN w.kind = 'board' THEN w.target END
      FROM jsonb_to_recordset(wanted) AS w (element text, kind text, target uuid);
END;
$$;

-- What guests read. No row for a session that opens nothing.

-- The name, the look and what the current content consists of, as selectRevision of
-- src/lib/boards/content-sql.ts reads it.
CREATE FUNCTION app.read_board_as_guest(session text)
  RETURNS TABLE (name text, background text, grid_size integer, grid_enabled boolean, may_draw boolean,
                 revision integer, generation integer, state_revision integer, format integer, state bytea,
                 changes bytea[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT b.name, b.background, b.grid_size, b.grid_enabled, g.may_draw, h.revision, s.generation, s.revision,
         s.format, s.state,
         ARRAY(SELECT c.yjs_update FROM app.board_change c
                WHERE c.board_id = b.id AND c.revision > s.revision AND c.revision <= h.revision ORDER BY c.revision)
    FROM app.open_board_guest(session) g
    JOIN app.board b ON b.id = g.board_id
    JOIN app.board_head h ON h.board_id = b.id
    LEFT JOIN app.board_state s ON s.board_id = b.id AND s.revision = h.state_revision AND s.generation = h.generation
$$;

-- The changes after a revision, as far as the log still holds them.
CREATE FUNCTION app.read_board_changes_as_guest(session text, after integer)
  RETURNS TABLE (revision integer, generation integer, updates bytea[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT h.revision, h.generation,
         ARRAY(SELECT c.yjs_update FROM app.board_change c
                WHERE c.board_id = h.board_id AND c.revision > after ORDER BY c.revision)
    FROM app.open_board_guest(session) g JOIN app.board_head h ON h.board_id = g.board_id
$$;

-- An image that the board shows by its stored content, once the virus scan has released it. Without its name.
CREATE FUNCTION app.read_board_image_as_guest(session text, image uuid)
  RETURNS TABLE (content_type text, size bigint, sha256 text, storage_key text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT v.content_type, v.size, v.sha256, v.storage_key
    FROM app.open_board_guest(session) g
    JOIN app.file f ON f.id = image AND f.place_id = g.place_id AND f.deleted_at IS NULL AND f.only_for IS NULL
    JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version AND v.scan_state IN ('clean', 'unscanned')
     AND v.content_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')
   WHERE EXISTS (SELECT 1 FROM app.board_file_usage u
                  WHERE u.board_id = g.board_id AND u.file_id = f.id AND u.shows)
$$;

-- What guests write. Each step checks everything again under its locks, and what ends a link waits for the
-- transaction or was faster.

-- Begins a change that puts these files on the board, which did not show them before. No row for a session that
-- opens nothing. unknown_file: one that this guest has not uploaded for this board, whether it exists or not.
-- is_saved: whether a version holds the board as it is now, or this guest has drawn before.
CREATE FUNCTION app.begin_drawing_as_guest(session text, files uuid[])
  RETURNS TABLE (may_draw boolean, unknown_file uuid, board_id uuid, revision integer, generation integer,
                 state_bytes integer, log_bytes bigint, is_saved boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  g record;
  unknown uuid;
BEGIN
  SELECT * INTO g FROM app.hold_board_guest(session, false);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- Before the check: only a query that starts afterwards sees what the wait was for.
  PERFORM 1 FROM app.file f WHERE f.id = ANY (files) ORDER BY f.id FOR KEY SHARE;
  SELECT x.id INTO unknown FROM unnest(files) AS x (id)
   WHERE NOT EXISTS (
     SELECT 1 FROM app.board_guest_file o JOIN app.file f ON f.id = o.file_id
       JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version AND v.scan_state <> 'blocked'
      WHERE o.file_id = x.id AND o.guest_id = g.guest_id AND o.board_id = g.board_id
        AND f.place_id = g.place_id AND f.deleted_at IS NULL)
   LIMIT 1;
  -- On its own, so that everything below is read after the wait.
  PERFORM 1 FROM app.board_head h WHERE h.board_id = g.board_id FOR UPDATE;
  RETURN QUERY
    SELECT g.may_draw, unknown, h.board_id, h.revision, h.generation, h.state_bytes, h.log_bytes,
           (SELECT x.has_drawn FROM app.board_guest x WHERE x.id = g.guest_id)
           OR EXISTS (
             SELECT 1 FROM (SELECT v.* FROM app.board_version v
                             WHERE v.board_id = h.board_id ORDER BY v.number DESC LIMIT 1) v
               JOIN app.board b ON b.id = v.board_id
              WHERE v.revision = h.revision AND (v.board_name, v.background, v.grid_size, v.grid_enabled)
                    IS NOT DISTINCT FROM (b.name, b.background, b.grid_size, b.grid_enabled))
      FROM app.board_head h WHERE h.board_id = g.board_id;
END;
$$;

-- Saves the board as it is before the first change of a guest. The job that would do so is not needed any more.
CREATE FUNCTION app.save_board_before_guest(session text, saved integer, saved_format integer, saved_elements json)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g record;
BEGIN
  SELECT * INTO g FROM app.hold_board_guest(session, false);
  IF NOT FOUND OR NOT g.may_draw THEN
    RAISE EXCEPTION 'the guest may not draw' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM app.board_head h WHERE h.board_id = g.board_id AND h.revision = saved FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'that is not the current content' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.add_board_version(g.board_id, saved, saved_format, saved_elements, 'before_guest', NULL);
  DELETE FROM app.job j WHERE j.type = 'board_version' AND j.key = g.board_id::text AND j.status = 'queued';
END;
$$;

-- Adds a change as the next revision and returns that, with the whole state after it when a checkpoint is due.
CREATE FUNCTION app.draw_as_guest(
  session text, change bytea, changed text[], new_format integer, new_state bytea
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g record;
  head app.board_head;
BEGIN
  SELECT * INTO g FROM app.hold_board_guest(session, false);
  IF NOT FOUND OR NOT g.may_draw THEN
    RAISE EXCEPTION 'the guest may not draw' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.board_head h
     SET revision = h.revision + 1, log_bytes = h.log_bytes + octet_length(change), guests_drew = true
   WHERE h.board_id = g.board_id
  RETURNING h.* INTO head;
  INSERT INTO app.board_change (board_id, workspace_id, revision, yjs_update, elements, guest_name)
    VALUES (g.board_id, g.workspace_id, head.revision, change, changed, g.guest_name);
  IF new_state IS NOT NULL THEN
    INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
      VALUES (g.board_id, g.workspace_id, head.revision, head.generation, new_format, new_state);
    UPDATE app.board_head h SET state_revision = head.revision, state_bytes = octet_length(new_state), log_bytes = 0
     WHERE h.board_id = g.board_id;
  END IF;
  UPDATE app.board_guest x SET has_drawn = true WHERE x.id = g.guest_id AND NOT x.has_drawn;
  RETURN head.revision;
END;
$$;

-- Registers an image that is about to be written, so that it leaves a trace. It counts from now on, whatever
-- becomes of it. No row for a session that opens nothing.
CREATE FUNCTION app.begin_guest_image(
  session text, key text, bytes bigint, most_images integer, most_bytes bigint, most_link_bytes bigint
) RETURNS TABLE (status text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g record;
BEGIN
  SELECT * INTO g FROM app.hold_board_guest(session, true);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT g.may_draw THEN
    RETURN QUERY SELECT 'view_only';
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.board_guest x JOIN app.board_guest_link l ON l.id = x.link_id
                  WHERE x.id = g.guest_id AND x.images < most_images AND x.image_bytes + bytes <= most_bytes
                    AND l.image_bytes + bytes <= most_link_bytes) THEN
    RETURN QUERY SELECT 'too_many_images';
    RETURN;
  END IF;
  UPDATE app.board_guest_link l SET image_bytes = l.image_bytes + bytes WHERE l.id = g.link_id;
  UPDATE app.board_guest x SET images = x.images + 1, image_bytes = x.image_bytes + bytes WHERE x.id = g.guest_id;
  INSERT INTO app.file_upload (storage_key, workspace_id, project_id, teamspace_id)
    SELECT key, p.workspace_id, p.project_id, p.teamspace_id FROM app.place p WHERE p.id = g.place_id;
  RETURN QUERY SELECT 'begun';
END;
$$;

-- Makes it a file of the place, at its top, that nobody sees before the virus scan. False when the guest may not
-- draw any more, then the clean-up of the uploads takes it back.
CREATE FUNCTION app.release_guest_image(
  session text, key text, image uuid, image_name text, image_type text, bytes bigint, hash text
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g record;
BEGIN
  SELECT * INTO g FROM app.hold_board_guest(session, false);
  IF NOT FOUND OR NOT g.may_draw THEN
    RETURN false;
  END IF;
  IF image_type NOT IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp') THEN
    RAISE EXCEPTION 'a guest uploads images only' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO app.file (id, workspace_id, project_id, teamspace_id, name, only_for, by_guest)
    -- For nobody, as app.settle_file has it.
    SELECT image, p.workspace_id, p.project_id, p.teamspace_id, image_name, '00000000-0000-0000-0000-000000000000', true
      FROM app.place p WHERE p.id = g.place_id;
  INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state)
    VALUES (image, g.workspace_id, 1, image_name, image_type, bytes, hash, key, 'pending');
  INSERT INTO app.board_guest_file (file_id, workspace_id, board_id, guest_id, guest_name)
    VALUES (image, g.workspace_id, g.board_id, g.guest_id, g.guest_name);
  -- After the version, which tells the trigger that the content stays. Only one without an account.
  DELETE FROM app.file_upload u WHERE u.storage_key = key AND u.created_by IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the upload is no longer pending' USING ERRCODE = 'check_violation';
  END IF;
  RETURN true;
END;
$$;

-- Ends sessions whose time is over, links a week later, so that somebody may still extend one, and images of
-- guests in which the virus scan found something: nobody else could delete them. Returns how many. For the worker.
CREATE FUNCTION app.clean_up_board_guests(batch integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  sessions integer;
  links integer;
  images integer := 0;
  image uuid;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker cleans up' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM app.board_guest_link l WHERE l.id IN (
    SELECT x.id FROM app.board_guest_link x WHERE x.expires_at < now() - interval '7 days'
     ORDER BY x.id LIMIT batch FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS links = ROW_COUNT;
  DELETE FROM app.board_guest g WHERE g.id IN (
    SELECT x.id FROM app.board_guest x WHERE x.expires_at < now()
     ORDER BY x.id LIMIT batch FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS sessions = ROW_COUNT;
  SELECT v.file_id INTO image FROM app.board_guest_file o
    JOIN app.file f ON f.id = o.file_id AND f.version = 1 AND f.only_for IS NOT NULL
    JOIN app.file_version v ON v.file_id = f.id AND v.number = 1 AND v.scan_state = 'blocked'
   LIMIT 1;
  IF FOUND THEN
    -- One at a time, so that the locks of two never cross.
    PERFORM app.lock_file_in_order(image);
    DELETE FROM app.file f WHERE f.id = image AND f.only_for IS NOT NULL;
    images := 1;
  END IF;
  RETURN sessions + links + images;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.rewrite_board(uuid, integer, integer, interval, integer, bytea),
  app.read_board_as_guest(text), app.read_board_changes_as_guest(text, integer),
  app.read_board_image_as_guest(text, uuid), app.begin_drawing_as_guest(text, uuid[]),
  app.save_board_before_guest(text, integer, integer, json),
  app.draw_as_guest(text, bytea, text[], integer, bytea),
  app.begin_guest_image(text, text, bigint, integer, bigint, bigint),
  app.release_guest_image(text, text, uuid, text, text, bigint, text),
  app.clean_up_board_guests(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rewrite_board(uuid, integer, integer, interval, integer, bytea),
  app.read_board_as_guest(text), app.read_board_changes_as_guest(text, integer),
  app.read_board_image_as_guest(text, uuid), app.begin_drawing_as_guest(text, uuid[]),
  app.save_board_before_guest(text, integer, integer, json),
  app.draw_as_guest(text, bytea, text[], integer, bytea),
  app.begin_guest_image(text, text, bigint, integer, bigint, bigint),
  app.release_guest_image(text, text, uuid, text, text, bigint, text),
  app.clean_up_board_guests(integer) TO buketz_app;

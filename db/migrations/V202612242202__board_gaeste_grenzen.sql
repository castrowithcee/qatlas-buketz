-- What guests of a board leave behind stays within limits, is told apart from what others draw, and no guest
-- reads a value that somebody has replaced before the link was made.

ALTER TABLE app.board_guest
  ADD COLUMN drawn_bytes bigint  NOT NULL DEFAULT 0,
  -- From then on the guest only looks.
  ADD COLUMN used_up     boolean NOT NULL DEFAULT false,
  ADD COLUMN refusals    integer NOT NULL DEFAULT 0;
ALTER TABLE app.board_guest_link
  ADD COLUMN drawn_bytes bigint  NOT NULL DEFAULT 0,
  ADD COLUMN used_up     boolean NOT NULL DEFAULT false;

-- The client IDs of Yjs under which guests have drawn in the current document of a board. Nobody else may go on
-- under one of them, or what one of the two draws would be lost.
CREATE TABLE app.board_guest_client (
  board_id  uuid   NOT NULL REFERENCES app.board (id) ON DELETE CASCADE,
  client_id bigint NOT NULL,
  -- Null once the session has ended.
  guest_id  uuid   REFERENCES app.board_guest (id) ON DELETE SET NULL,
  PRIMARY KEY (board_id, client_id)
);
CREATE INDEX board_guest_client_guest_id_idx ON app.board_guest_client (guest_id);
REVOKE ALL ON app.board_guest_client FROM buketz_app;
ALTER TABLE app.board_guest_client ENABLE ROW LEVEL SECURITY;

-- Whether it was put on a board or a page, or a member has changed it. Unknown for those that exist.
ALTER TABLE app.board_guest_file ADD COLUMN kept boolean NOT NULL DEFAULT true;
ALTER TABLE app.board_guest_file ALTER COLUMN kept SET DEFAULT false;

-- In another document nothing is under the old client IDs.
CREATE FUNCTION app.forget_board_guest_clients() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.board_guest_client c WHERE c.board_id = NEW.board_id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER board_head_guest_clients AFTER UPDATE OF generation ON app.board_head
  FOR EACH ROW WHEN (OLD.generation <> NEW.generation)
  EXECUTE FUNCTION app.forget_board_guest_clients();

-- For the service that holds the connections.
CREATE FUNCTION app.live_board_guest_clients(of_board uuid)
  RETURNS TABLE (client_id bigint, guest_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.client_id, c.guest_id FROM app.board_guest_client c WHERE c.board_id = of_board
$$;

-- As before, but whoever has drawn too much only looks.
CREATE OR REPLACE FUNCTION app.open_board_guest(session text)
  RETURNS TABLE (guest_id uuid, guest_name text, link_id uuid, board_id uuid, place_id uuid, workspace_id uuid,
                 may_draw boolean, has_drawn boolean, expires_at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.id, g.name, l.id, l.board_id, l.place_id, l.workspace_id,
         -- An archived place is only read.
         l.may_draw AND NOT l.used_up AND NOT g.used_up
           AND NOT EXISTS (SELECT 1 FROM app.project x WHERE x.id = l.place_id AND x.archived_at IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = l.place_id AND x.archived_at IS NOT NULL),
         g.has_drawn, LEAST(g.expires_at, l.expires_at)
    FROM app.board_guest g
    JOIN app.board_guest_link l ON l.id = g.link_id
    JOIN app.board b ON b.id = l.board_id AND b.place_id = l.place_id AND b.deleted_at IS NULL
    JOIN app.workspace_setting w ON w.workspace_id = l.workspace_id AND w.board_guests
   WHERE g.session_hash = session AND LEAST(g.expires_at, l.expires_at) > clock_timestamp()
     AND NOT app.is_place_trashed(l.place_id) AND app.private_area(l.place_id) IS NULL
$$;

-- As before, also with the ID of the guest.
DROP FUNCTION app.live_board_guests(text[]);
CREATE FUNCTION app.live_board_guests(sessions text[])
  RETURNS TABLE (guest_id uuid, link_id uuid, board_id uuid, workspace_id uuid, name text, may_draw boolean,
                 expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT o.guest_id, o.link_id, o.board_id, o.workspace_id, o.guest_name, o.may_draw, o.expires_at
    FROM unnest(sessions) WITH ORDINALITY AS s (session, n)
    LEFT JOIN LATERAL app.open_board_guest(s.session) o ON true
   ORDER BY s.n
$$;

-- Counts a change that no browser of the app sends. True when it was the last one the session had, which is
-- over then.
CREATE FUNCTION app.refuse_board_guest(session text, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.board_guest g SET refusals = g.refusals + 1 WHERE g.session_hash = session;
  DELETE FROM app.board_guest g WHERE g.session_hash = session AND g.refusals >= most;
  RETURN FOUND;
END;
$$;

-- As before. The guest also needs room for these bytes, or only looks from now on. And once the board has so many
-- versions of this kind within an hour, the last one is enough for the next guests.
DROP FUNCTION app.begin_drawing_as_guest(text, uuid[]);
CREATE FUNCTION app.begin_drawing_as_guest(
  session text, files uuid[], bytes bigint, most_bytes bigint, most_link_bytes bigint, most_versions integer
) RETURNS TABLE (may_draw boolean, unknown_file uuid, board_id uuid, revision integer, generation integer,
                 state_bytes integer, log_bytes bigint, is_saved boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  g record;
  unknown uuid;
BEGIN
  -- Alone, because the link counts the bytes: two of its guests would otherwise wait for each other.
  SELECT * INTO g FROM app.hold_board_guest(session, true);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF g.may_draw THEN
    UPDATE app.board_guest x SET used_up = true WHERE x.id = g.guest_id AND x.drawn_bytes + bytes > most_bytes;
    IF FOUND THEN
      g.may_draw := false;
    END IF;
    UPDATE app.board_guest_link l SET used_up = true WHERE l.id = g.link_id AND l.drawn_bytes + bytes > most_link_bytes;
    IF FOUND THEN
      g.may_draw := false;
    END IF;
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
  UPDATE app.board_guest_file o SET kept = true
   WHERE g.may_draw AND unknown IS NULL AND o.file_id = ANY (files) AND NOT o.kept;
  -- On its own, so that everything below is read after the wait.
  PERFORM 1 FROM app.board_head h WHERE h.board_id = g.board_id FOR UPDATE;
  RETURN QUERY
    SELECT g.may_draw, unknown, h.board_id, h.revision, h.generation, h.state_bytes, h.log_bytes,
           (SELECT x.has_drawn FROM app.board_guest x WHERE x.id = g.guest_id)
           OR (SELECT count(*) FROM app.board_version v
                WHERE v.board_id = h.board_id AND v.reason = 'before_guest'
                  AND v.created_at > now() - interval '1 hour') >= most_versions
           OR EXISTS (
             SELECT 1 FROM (SELECT v.* FROM app.board_version v
                             WHERE v.board_id = h.board_id ORDER BY v.number DESC LIMIT 1) v
               JOIN app.board b ON b.id = v.board_id
              WHERE v.revision = h.revision AND (v.board_name, v.background, v.grid_size, v.grid_enabled)
                    IS NOT DISTINCT FROM (b.name, b.background, b.grid_size, b.grid_enabled))
      FROM app.board_head h WHERE h.board_id = g.board_id;
END;
$$;

-- As before. clients: under which client IDs of Yjs the change was made, all of this guest alone.
DROP FUNCTION app.draw_as_guest(text, bytea, text[], integer, bytea);
CREATE FUNCTION app.draw_as_guest(
  session text, change bytea, changed text[], new_format integer, new_state bytea, clients bigint[], most_clients integer
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g record;
  head app.board_head;
BEGIN
  SELECT * INTO g FROM app.hold_board_guest(session, true);
  IF NOT FOUND OR NOT g.may_draw THEN
    RAISE EXCEPTION 'the guest may not draw' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.board_head h
     SET revision = h.revision + 1, log_bytes = h.log_bytes + octet_length(change), guests_drew = true
   WHERE h.board_id = g.board_id
  RETURNING h.* INTO head;
  INSERT INTO app.board_guest_client (board_id, client_id, guest_id)
    SELECT g.board_id, c.id, g.guest_id FROM unnest(clients) AS c (id)
    ON CONFLICT DO NOTHING;
  IF (SELECT count(*) FILTER (WHERE c.client_id = ANY (clients)) <> cardinality(clients) OR count(*) > most_clients
        FROM app.board_guest_client c WHERE c.board_id = g.board_id AND c.guest_id = g.guest_id) THEN
    RAISE EXCEPTION 'a client that is not of this guest'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'board_guest_client_check';
  END IF;
  INSERT INTO app.board_change (board_id, workspace_id, revision, yjs_update, elements, guest_name)
    VALUES (g.board_id, g.workspace_id, head.revision, change, changed, g.guest_name);
  IF new_state IS NOT NULL THEN
    INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
      VALUES (g.board_id, g.workspace_id, head.revision, head.generation, new_format, new_state);
    UPDATE app.board_head h SET state_revision = head.revision, state_bytes = octet_length(new_state), log_bytes = 0
     WHERE h.board_id = g.board_id;
  END IF;
  UPDATE app.board_guest x SET has_drawn = true, drawn_bytes = x.drawn_bytes + octet_length(change)
   WHERE x.id = g.guest_id;
  UPDATE app.board_guest_link l SET drawn_bytes = l.drawn_bytes + octet_length(change) WHERE l.id = g.link_id;
  RETURN head.revision;
END;
$$;

-- What was replaced on a board.

-- Also while a link rests: it may still be extended. For everybody who changes the board, and says no more.
CREATE FUNCTION app.has_board_guest_links(of_board uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.board_guest_link l WHERE l.board_id = of_board)
$$;

-- The current content goes on in another document. Needs the lock of the head. Internal.
CREATE FUNCTION app.start_board_document(of_board uuid, new_format integer, new_state bytea) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
    SELECT h.board_id, h.workspace_id, h.revision, h.generation + 1, new_format, new_state
      FROM app.board_head h WHERE h.board_id = of_board;
  UPDATE app.board_head h
     SET state_revision = h.revision, generation = h.generation + 1, state_bytes = octet_length(new_state), log_bytes = 0
   WHERE h.board_id = of_board;
$$;
REVOKE EXECUTE ON FUNCTION app.start_board_document(uuid, integer, bytea) FROM PUBLIC;

-- As before, but also in an archived place as long as guests look at the board.
CREATE OR REPLACE FUNCTION app.rewrite_board(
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
  IF NOT FOUND OR head.generation <> at_generation
     OR NOT (app.board_takes_changes(of_board) OR app.has_board_guest_links(of_board)) THEN
    RETURN true;
  END IF;
  IF head.revision <> at_revision OR EXISTS (
       SELECT 1 FROM app.board_change c WHERE c.board_id = of_board AND c.created_at > now() - rest) THEN
    RETURN false;
  END IF;
  PERFORM app.start_board_document(of_board, new_format, new_state);
  RETURN true;
END;
$$;

-- The same for who lets guests in, in two steps: nobody changes the board between them. It changes nothing of the
-- content, so it needs no right to edit, which nobody has in an archived place.
CREATE FUNCTION app.hold_board_for_guests(of_board uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL OR NOT app.has_board_guest_links(of_board) OR NOT EXISTS (
       SELECT 1 FROM app.board b WHERE b.id = of_board AND app.has_place_permission(b.place_id, 'project.manage')) THEN
    RAISE EXCEPTION 'only who lets guests in prepares a board for them' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM app.board_head h WHERE h.board_id = of_board FOR UPDATE;
END;
$$;
CREATE FUNCTION app.rewrite_board_for_guests(
  of_board uuid, at_revision integer, at_generation integer, new_format integer, new_state bytea
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.hold_board_for_guests(of_board);
  PERFORM 1 FROM app.board_head h
    WHERE h.board_id = of_board AND h.revision = at_revision AND h.generation = at_generation;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'that is not the current content' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.start_board_document(of_board, new_format, new_state);
END;
$$;

-- Images that guests have uploaded and never used.

CREATE FUNCTION app.keep_guest_image() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.board_guest_file o SET kept = true WHERE o.file_id = NEW.id AND NOT o.kept;
  RETURN NULL;
END;
$$;
CREATE TRIGGER file_keep_guest_image AFTER UPDATE ON app.file
  FOR EACH ROW WHEN (NEW.by_guest AND app.acting_account() IS NOT NULL)
  EXECUTE FUNCTION app.keep_guest_image();

-- As before. Whoever asks is about to use the files.
CREATE OR REPLACE FUNCTION app.hold_files(files uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.file f
    WHERE f.id = ANY (files) AND app.sees_file(f.id)
    ORDER BY f.id FOR KEY SHARE;
  UPDATE app.board_guest_file o SET kept = true
   WHERE o.file_id = ANY (files) AND NOT o.kept AND app.sees_file(o.file_id);
END;
$$;

-- Whether nobody would miss the image: its guest is gone, and neither was it ever used nor has a member changed it.
CREATE FUNCTION app.is_spare_guest_image(image uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.board_guest_file o JOIN app.file f ON f.id = o.file_id
                  WHERE o.file_id = image AND o.guest_id IS NULL AND NOT o.kept
                    AND f.version = 1 AND f.deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM app.board_file_usage x WHERE x.file_id = image)
     AND NOT EXISTS (SELECT 1 FROM app.page_file_usage x WHERE x.file_id = image)
     AND NOT EXISTS (SELECT 1 FROM app.task_attachment x WHERE x.file_id = image)
     AND NOT EXISTS (SELECT 1 FROM app.base_entry_file x WHERE x.file_id = image)
     AND NOT EXISTS (SELECT 1 FROM app.page_import_origin x WHERE x.file_id = image)
     AND NOT EXISTS (SELECT 1 FROM app.file_upload x WHERE x.file_id = image)
$$;
REVOKE EXECUTE ON FUNCTION app.is_spare_guest_image(uuid) FROM PUBLIC;

-- As before, and with them those that nobody would miss.
CREATE OR REPLACE FUNCTION app.clean_up_board_guests(batch integer) RETURNS integer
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
  SELECT o.file_id INTO image FROM app.board_guest_file o
    JOIN app.file f ON f.id = o.file_id AND f.version = 1
    JOIN app.file_version v ON v.file_id = f.id AND v.number = 1
   WHERE (v.scan_state = 'blocked' AND f.only_for IS NOT NULL)
      OR (o.guest_id IS NULL AND NOT o.kept AND app.is_spare_guest_image(o.file_id))
   LIMIT 1;
  IF FOUND THEN
    -- One at a time, so that the locks of two never cross.
    PERFORM app.lock_file_in_order(image);
    PERFORM 1 FROM app.file f WHERE f.id = image FOR UPDATE;
    -- What has just been done with it is only seen after the wait.
    DELETE FROM app.file f WHERE f.id = image AND (app.is_spare_guest_image(image) OR EXISTS (
      SELECT 1 FROM app.file_version v
       WHERE v.file_id = image AND v.number = f.version AND v.scan_state = 'blocked' AND f.only_for IS NOT NULL));
    GET DIAGNOSTICS images = ROW_COUNT;
  END IF;
  RETURN sessions + links + images;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.live_board_guest_clients(uuid), app.live_board_guests(text[]),
  app.refuse_board_guest(text, integer),
  app.begin_drawing_as_guest(text, uuid[], bigint, bigint, bigint, integer),
  app.draw_as_guest(text, bytea, text[], integer, bytea, bigint[], integer),
  app.has_board_guest_links(uuid), app.hold_board_for_guests(uuid),
  app.rewrite_board_for_guests(uuid, integer, integer, integer, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.live_board_guest_clients(uuid), app.live_board_guests(text[]),
  app.refuse_board_guest(text, integer),
  app.begin_drawing_as_guest(text, uuid[], bigint, bigint, bigint, integer),
  app.draw_as_guest(text, bytea, text[], integer, bytea, bigint[], integer),
  app.has_board_guest_links(uuid), app.hold_board_for_guests(uuid),
  app.rewrite_board_for_guests(uuid, integer, integer, integer, bytea) TO buketz_app;

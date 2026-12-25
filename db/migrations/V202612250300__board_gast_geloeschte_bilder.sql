-- A guest may take back that they have removed an image from the board.

-- Files that a board does not show any more because of a guest, by the session that has removed them. An entry
-- ends with the session, and for all guests once the file is back on the board, whoever has put it there.
CREATE TABLE app.board_guest_removed_file (
  board_id uuid NOT NULL REFERENCES app.board (id) ON DELETE CASCADE,
  -- Without a reference, whose lock would come after that of the board. Whether there is the file is checked
  -- when it comes back.
  file_id  uuid NOT NULL,
  guest_id uuid NOT NULL REFERENCES app.board_guest (id) ON DELETE CASCADE,
  PRIMARY KEY (board_id, file_id, guest_id)
);
CREATE INDEX board_guest_removed_file_guest_id_idx ON app.board_guest_removed_file (guest_id);
REVOKE ALL ON app.board_guest_removed_file FROM buketz_app;
ALTER TABLE app.board_guest_removed_file ENABLE ROW LEVEL SECURITY;

-- What a stored change did to the files that the board shows: these came back or are new.
CREATE FUNCTION app.board_shows_files(of_board uuid, files uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM app.board_guest_removed_file r WHERE r.board_id = of_board AND r.file_id = ANY (files)
$$;

-- The same for a change of a guest, which has also removed some. In the transaction of app.draw_as_guest, after it.
CREATE FUNCTION app.note_files_of_guest(session text, shown uuid[], removed uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g record;
BEGIN
  SELECT * INTO g FROM app.hold_board_guest(session, true);
  IF NOT FOUND OR NOT g.may_draw THEN
    RAISE EXCEPTION 'the guest may not draw' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.board_shows_files(g.board_id, shown);
  INSERT INTO app.board_guest_removed_file (board_id, file_id, guest_id)
    SELECT g.board_id, x.id, g.guest_id FROM unnest(removed) AS x (id)
    ON CONFLICT DO NOTHING;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.board_shows_files(uuid, uuid[]), app.note_files_of_guest(text, uuid[], uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.board_shows_files(uuid, uuid[]), app.note_files_of_guest(text, uuid[], uuid[]) TO buketz_app;

-- As before, also for files that this session has removed from the board.
CREATE OR REPLACE FUNCTION app.begin_drawing_as_guest(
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
     SELECT 1 FROM app.file f
       JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version AND v.scan_state <> 'blocked'
      WHERE f.id = x.id AND f.place_id = g.place_id AND f.deleted_at IS NULL
        AND (EXISTS (SELECT 1 FROM app.board_guest_file o
                      WHERE o.file_id = f.id AND o.guest_id = g.guest_id AND o.board_id = g.board_id)
             OR EXISTS (SELECT 1 FROM app.board_guest_removed_file r
                         WHERE r.file_id = f.id AND r.guest_id = g.guest_id AND r.board_id = g.board_id)))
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

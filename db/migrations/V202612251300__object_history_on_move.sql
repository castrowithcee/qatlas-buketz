-- As app.page_departure for pages: the history of a board, a file or a folder stays with who may see it
-- where the object was. When somebody moves one without the right to see the history of its place, what
-- happened up to then keeps following the rights of that place, wherever the object goes from there.

-- Every time one left a place, also with a page, a board or a folder. No policy: only the functions below
-- read it, so nobody learns from it where something was. The row outlives the place, and one without a
-- place gives nobody the right.
CREATE TABLE app.object_departure (
  object_id    uuid        NOT NULL GENERATED ALWAYS AS (COALESCE(board_id, file_id, folder_id)) STORED,
  board_id     uuid,
  file_id      uuid,
  folder_id    uuid        REFERENCES app.file_folder (id) ON DELETE CASCADE,
  workspace_id uuid        NOT NULL,
  -- After everything that happened to the object before it, the move itself included.
  left_at      timestamptz NOT NULL,
  place_id     uuid,
  -- Whether whoever moved the object could not see the history of the place.
  guarded      boolean     NOT NULL,
  PRIMARY KEY (object_id, left_at),
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (file_id, workspace_id) REFERENCES app.file (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (place_id, workspace_id) REFERENCES app.place (id, workspace_id) ON DELETE SET NULL (place_id),
  CONSTRAINT object_departure_object_check CHECK (num_nonnulls(board_id, file_id, folder_id) = 1)
);
CREATE INDEX object_departure_board_id_idx ON app.object_departure (board_id) WHERE board_id IS NOT NULL;
CREATE INDEX object_departure_file_id_idx ON app.object_departure (file_id) WHERE file_id IS NOT NULL;
CREATE INDEX object_departure_folder_id_idx ON app.object_departure (folder_id) WHERE folder_id IS NOT NULL;
CREATE INDEX object_departure_place_id_idx ON app.object_departure (place_id);
CREATE INDEX object_departure_guarded_idx ON app.object_departure (workspace_id) WHERE guarded;
ALTER TABLE app.object_departure ENABLE ROW LEVEL SECURITY;

-- A version can be saved long after the changes it holds. Null where the entry is as old as its row, and
-- for the actors of versions from before this column, which are older than any departure.
ALTER TABLE app.board_version ADD COLUMN last_change_at timestamptz;
ALTER TABLE app.board_version_actor ADD COLUMN last_change_at timestamptz;

-- On the tables, so that no way to another place can leave it out. Definer: nobody may write departures.
CREATE FUNCTION app.record_object_departure() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  latest timestamptz;
BEGIN
  IF TG_TABLE_NAME = 'board' THEN
    latest := GREATEST(NEW.updated_at,
      (SELECT v.created_at FROM app.board_version v WHERE v.board_id = OLD.id ORDER BY v.number DESC LIMIT 1),
      (SELECT c.created_at FROM app.board_change c WHERE c.board_id = OLD.id ORDER BY c.revision DESC LIMIT 1));
  ELSIF TG_TABLE_NAME = 'file' THEN
    latest := (SELECT v.created_at FROM app.file_version v WHERE v.file_id = OLD.id ORDER BY v.number DESC LIMIT 1);
  ELSE
    latest := OLD.created_at;
  END IF;
  INSERT INTO app.object_departure (board_id, file_id, folder_id, workspace_id, left_at, place_id, guarded)
  VALUES (CASE WHEN TG_TABLE_NAME = 'board' THEN OLD.id END,
          CASE WHEN TG_TABLE_NAME = 'file' THEN OLD.id END,
          CASE WHEN TG_TABLE_NAME = 'file_folder' THEN OLD.id END, OLD.workspace_id,
          -- The clock may have been set back since the last entry.
          GREATEST(clock_timestamp(), interval '1 microsecond' + GREATEST(latest,
            (SELECT max(d.left_at) FROM app.object_departure d WHERE d.object_id = OLD.id))),
          OLD.place_id, app.has_place_permission(OLD.place_id, 'project.history') IS NOT TRUE);
  RETURN NULL;
END;
$$;
CREATE TRIGGER board_departure AFTER UPDATE OF place_id ON app.board
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.record_object_departure();
-- Its place is made from other columns.
CREATE TRIGGER file_departure AFTER UPDATE ON app.file
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.record_object_departure();
CREATE TRIGGER file_folder_departure AFTER UPDATE OF place_id ON app.file_folder
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.record_object_departure();

-- As app.sees_page_past, for a board, a file or a folder. Everything that tells who did something to one
-- and when asks this, beside the right to the history of the place it is in.
CREATE FUNCTION app.sees_object_past(object uuid, at timestamptz) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- An unknown time is one of long ago.
  since CONSTANT timestamptz := COALESCE(at, '-infinity');
  back_at timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.object_departure d WHERE d.object_id = object AND d.guarded AND d.left_at > since) THEN
    RETURN true;
  END IF;
  -- Back in a place where the object was with this past, only what applied there then counts again.
  back_at := (
    SELECT min(o.left_at) FROM app.object_departure o
     WHERE o.object_id = object AND o.left_at > since AND o.place_id = COALESCE(
       (SELECT b.place_id FROM app.board b WHERE b.id = o.board_id),
       (SELECT f.place_id FROM app.file f WHERE f.id = o.file_id),
       (SELECT x.place_id FROM app.file_folder x WHERE x.id = o.folder_id)));
  RETURN NOT EXISTS (
    SELECT 1 FROM app.object_departure d
     WHERE d.object_id = object AND d.guarded AND d.left_at > since
       AND d.left_at < COALESCE(back_at, 'infinity')
       AND app.has_place_permission(d.place_id, 'project.history') IS NOT TRUE);
END;
$$;

-- As app.hides_page_past.
CREATE FUNCTION app.hides_board_past(of_board uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.object_departure d
                  WHERE d.object_id = of_board AND d.guarded
                    AND app.has_place_permission(d.place_id, 'project.history') IS NOT TRUE)
     AND EXISTS (SELECT 1 FROM app.board_version v
                  WHERE v.board_id = of_board
                    AND NOT app.sees_object_past(of_board, COALESCE(v.last_change_at, v.created_at)))
$$;

ALTER POLICY board_version_select ON app.board_version
  USING (
    EXISTS (SELECT 1 FROM app.board b
             WHERE b.id = board_version.board_id
               AND b.place_id IN (SELECT app.places_with_permission('project.history')))
    AND app.sees_object_past(board_version.board_id, COALESCE(board_version.last_change_at, board_version.created_at))
  );
-- A version can hold what some did before the board came and others after it.
ALTER POLICY board_version_actor_select ON app.board_version_actor
  USING (
    EXISTS (SELECT 1 FROM app.board b
             WHERE b.id = board_version_actor.board_id
               AND b.place_id IN (SELECT app.places_with_permission('project.history')))
    AND app.sees_object_past(board_version_actor.board_id, board_version_actor.last_change_at)
  );

-- As app.next_page_version: behind versions that a departure may hide it goes on far from their number,
-- which would tell how many there are. Internal, after the lock of the head.
CREATE FUNCTION app.next_board_version(of_board uuid) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE((
    SELECT CASE WHEN EXISTS (
             SELECT 1 FROM app.object_departure d
              WHERE d.object_id = of_board AND d.guarded AND d.left_at > COALESCE(v.last_change_at, v.created_at))
           THEN (v.number / 1000 + 1) * 1000 + 1 ELSE v.number + 1 END
      FROM app.board_version v WHERE v.board_id = of_board ORDER BY v.number DESC LIMIT 1), 1)
$$;
REVOKE EXECUTE ON FUNCTION app.next_board_version(uuid) FROM PUBLIC;

-- As before, also with the time of the last change of each.
DROP FUNCTION app.unsaved_board_actors(uuid, integer);
CREATE FUNCTION app.unsaved_board_actors(of_board uuid, up_to integer)
  RETURNS TABLE (account uuid, token uuid, guest text, at timestamptz, latest timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT x.account, x.token, x.guest, min(x.at), max(x.at) FROM (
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
REVOKE EXECUTE ON FUNCTION app.unsaved_board_actors(uuid, integer) FROM PUBLIC;

-- As before, with the time of the last change that it holds, of all and of each actor.
CREATE OR REPLACE FUNCTION app.add_board_version(
  of_board uuid, found_revision integer, found_format integer, found_elements json, why text, label text
) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- All of one length, one entry per actor.
  accounts uuid[];
  tokens uuid[];
  guests text[];
  latest timestamptz[];
  added integer;
BEGIN
  SELECT array_agg(a.account ORDER BY a.at, a.account, a.token, a.guest),
         array_agg(a.token ORDER BY a.at, a.account, a.token, a.guest),
         array_agg(a.guest ORDER BY a.at, a.account, a.token, a.guest),
         array_agg(a.latest ORDER BY a.at, a.account, a.token, a.guest)
    INTO accounts, tokens, guests, latest FROM app.unsaved_board_actors(of_board, found_revision) a;
  added := app.next_board_version(of_board);
  -- The worker saves in the name of the last writer, who did not ask for it.
  INSERT INTO app.board_version (board_id, workspace_id, number, board_name, background, grid_size, grid_enabled,
                                 reason, name, revision, format, elements, created_by, created_by_token, last_change_at)
  SELECT b.id, b.workspace_id, added, b.name, b.background, b.grid_size, b.grid_enabled,
         why, label, found_revision, found_format, found_elements,
         CASE WHEN why <> 'automatic' THEN app.acting_account() END,
         CASE WHEN why <> 'automatic' THEN app.acting_token() END,
         -- One on request, or for whoever lets guests in, is of now. The others are as old as what they hold, and
         -- one of an older content as old as that, whatever became of the name since.
         CASE WHEN why NOT IN ('requested', 'before_guest') THEN COALESCE(
           (SELECT c.created_at FROM app.board_change c JOIN app.board_head h ON h.board_id = c.board_id
             WHERE c.board_id = of_board AND c.revision = found_revision AND found_revision < h.revision),
           (SELECT max(l.at) FROM unnest(latest) l (at))) END
    FROM app.board b WHERE b.id = of_board;
  INSERT INTO app.board_version_actor (board_id, workspace_id, number, position, account_id, token_id, token_name,
                                       guest_name, last_change_at)
  SELECT b.id, b.workspace_id, added, o.position, o.account, o.token,
         (SELECT t.name FROM app.api_token t WHERE t.id = o.token), o.guest, o.latest
    FROM app.board b
   CROSS JOIN LATERAL unnest(accounts, tokens, guests, latest)
     WITH ORDINALITY o (account, token, guest, latest, position)
   WHERE b.id = of_board AND num_nonnulls(o.account, o.guest) > 0;
  UPDATE app.board_head h SET covered_revision = GREATEST(COALESCE(h.covered_revision, 0), found_revision)
   WHERE h.board_id = of_board;
  RETURN added;
END;
$$;

-- As before, but without what a departure keeps with another place.
CREATE OR REPLACE FUNCTION app.live_board_agent_changes(of_board uuid, after integer, up_to integer)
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
     AND NOT EXISTS (SELECT 1 FROM app.object_departure d
                      WHERE d.object_id = of_board AND d.guarded AND d.left_at > c.created_at)
   GROUP BY c.created_by_token, t.name, u.name
$$;

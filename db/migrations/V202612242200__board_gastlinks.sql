-- Links to a single board for people without an account, to look at it or to draw on it as well.
--
-- A guest acts for no account, and no policy knows of guests. What they reach is given by the functions for
-- them alone, here and in the next migration. Each takes the hash of the session of the guest itself and
-- checks session, link, switch, place and board in full every time. Neither the secret of a link nor that of
-- a session is stored.

ALTER TABLE app.workspace_setting
  -- Off: no link lets anybody in, whoever is in is out, and there is no new link. Those that exist rest.
  ADD COLUMN board_guests boolean NOT NULL DEFAULT true;

CREATE TABLE app.board_guest_link (
  id           uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid        NOT NULL,
  -- Of the board. A link ends when the board goes elsewhere, so this never changes.
  place_id     uuid        NOT NULL,
  board_id     uuid        NOT NULL,
  -- SHA-256 of the secret that stands in the address.
  secret_hash  text        NOT NULL CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  may_draw     boolean     NOT NULL DEFAULT false,
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '7 days',
  version      integer     NOT NULL DEFAULT 1,
  -- What guests have uploaded through it so far, also what is gone again.
  image_bytes  bigint      NOT NULL DEFAULT 0,
  created_by   uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (place_id, workspace_id) REFERENCES app.place (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX board_guest_link_board_id_idx ON app.board_guest_link (board_id);
CREATE INDEX board_guest_link_place_id_idx ON app.board_guest_link (place_id);
CREATE INDEX board_guest_link_workspace_id_idx ON app.board_guest_link (workspace_id);
CREATE INDEX board_guest_link_expires_at_idx ON app.board_guest_link (expires_at);
CREATE INDEX board_guest_link_created_by_idx ON app.board_guest_link (created_by);

-- The session of one guest. It never outlives its link.
CREATE TABLE app.board_guest (
  id           uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  link_id      uuid        NOT NULL REFERENCES app.board_guest_link (id) ON DELETE CASCADE,
  -- SHA-256 of what the browser holds.
  session_hash text        NOT NULL UNIQUE CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  -- What the guest calls themselves. It proves nothing and never stands without saying that this is a guest.
  name         text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name !~ '[[:cntrl:]]'),
  -- Whether the board was saved as it was before the first change of this guest.
  has_drawn    boolean     NOT NULL DEFAULT false,
  images       integer     NOT NULL DEFAULT 0,
  image_bytes  bigint      NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
CREATE INDEX board_guest_link_id_idx ON app.board_guest (link_id, created_at);
CREATE INDEX board_guest_expires_at_idx ON app.board_guest (expires_at);

-- Not even who manages the links reads the hashes, and nobody but the functions below reaches the sessions.
REVOKE ALL ON app.board_guest_link, app.board_guest FROM buketz_app;
GRANT SELECT (id, workspace_id, place_id, board_id, may_draw, expires_at, version, created_by, created_at),
      INSERT (workspace_id, place_id, board_id, secret_hash, may_draw, expires_at, created_by),
      UPDATE (may_draw, expires_at), DELETE
  ON app.board_guest_link TO buketz_app;

CREATE FUNCTION app.check_board_guest_link() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL THEN
    RAISE EXCEPTION 'a token lets no guests in'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'board_guest_link_token';
  END IF;
  IF NEW.expires_at > now() + interval '90 days' THEN
    RAISE EXCEPTION 'a link for guests ends after 90 days'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'board_guest_link_expiry';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  IF app.private_area(NEW.place_id) IS NOT NULL THEN
    RAISE EXCEPTION 'nobody without an account comes into a personal area'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'board_guest_link_private';
  END IF;
  -- As app.check_public_share: whoever deletes the place or the board either finds the link or is found here.
  PERFORM app.lock_place_members(NEW.place_id);
  PERFORM app.lock_places(ARRAY[NEW.place_id]);
  PERFORM 1 FROM app.board b
    WHERE b.id = NEW.board_id AND b.place_id = NEW.place_id AND b.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND OR app.is_place_trashed(NEW.place_id) THEN
    RAISE EXCEPTION 'no board of the place'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'board_guest_link_target';
  END IF;
  PERFORM 1 FROM app.workspace_setting s
    WHERE s.workspace_id = NEW.workspace_id AND s.board_guests FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the workspace allows no guests'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'board_guest_link_off';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER board_guest_link_check BEFORE INSERT OR UPDATE OF may_draw, expires_at ON app.board_guest_link
  FOR EACH ROW EXECUTE FUNCTION app.check_board_guest_link();
CREATE TRIGGER board_guest_link_version BEFORE UPDATE ON app.board_guest_link
  FOR EACH ROW WHEN ((OLD.may_draw, OLD.expires_at) IS DISTINCT FROM (NEW.may_draw, NEW.expires_at))
  EXECUTE FUNCTION app.count_version();

-- As for public shares: only a person who manages the place, as the owners of the workspace do everywhere.
ALTER TABLE app.board_guest_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.board_guest ENABLE ROW LEVEL SECURITY;
CREATE POLICY board_guest_link_select ON app.board_guest_link FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL
         AND place_id IN (SELECT app.places_with_permission('project.manage')));
CREATE POLICY board_guest_link_insert ON app.board_guest_link FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND created_by = app.acting_account()
              AND app.has_place_permission(place_id, 'project.manage'));
CREATE POLICY board_guest_link_update ON app.board_guest_link FOR UPDATE
  USING (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'))
  WITH CHECK (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'));
CREATE POLICY board_guest_link_delete ON app.board_guest_link FOR DELETE
  USING (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'));

-- How links end. Deleted instead of resting, as public shares: only a person lets guests in again.

CREATE FUNCTION app.end_board_guest_links() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'board' THEN DELETE FROM app.board_guest_link l WHERE l.board_id = NEW.id;
    WHEN 'place' THEN DELETE FROM app.board_guest_link l WHERE l.place_id = NEW.id;
    ELSE DELETE FROM app.board_guest_link l WHERE l.place_id = COALESCE(NEW.place_id, OLD.place_id);
  END CASE;
  RETURN NULL;
END;
$$;
-- Also when it comes back, so that nothing that got past the trash is alive again.
CREATE TRIGGER board_end_guest_links AFTER UPDATE OF place_id, deleted_at ON app.board
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id OR (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL))
  EXECUTE FUNCTION app.end_board_guest_links();
CREATE TRIGGER trashed_place_board_guest_links AFTER INSERT OR DELETE ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.end_board_guest_links();
-- Handing over.
CREATE TRIGGER place_board_guest_links AFTER UPDATE OF area_id ON app.place
  FOR EACH ROW WHEN (OLD.area_id IS DISTINCT FROM NEW.area_id)
  EXECUTE FUNCTION app.end_board_guest_links();

-- Whoever holds the connections asks again about those of the workspace, see app.notify_access. The archive
-- and the trash of a place, and every way of a board, tell of themselves already.
CREATE TRIGGER board_guest_link_access AFTER DELETE OR UPDATE OF may_draw, expires_at ON app.board_guest_link
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('workspace_id');
CREATE TRIGGER workspace_setting_guest_access AFTER UPDATE OF board_guests ON app.workspace_setting
  FOR EACH ROW WHEN (OLD.board_guests AND NOT NEW.board_guests)
  EXECUTE FUNCTION app.notify_access('workspace_id');

-- As app.change_public_shares.
CREATE FUNCTION app.change_board_guests(ws uuid, allowed boolean, expected integer, confirmed integer)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.workspace_setting;
  resting integer;
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'places.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an owner of the workspace allows guests'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO stored FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  IF allowed AND NOT stored.board_guests THEN
    SELECT count(*) INTO resting FROM app.board_guest_link l WHERE l.workspace_id = ws AND l.expires_at > now();
    IF resting > 0 AND confirmed IS DISTINCT FROM resting THEN
      RETURN jsonb_build_object('status', 'confirmation_required', 'links', resting);
    END IF;
  END IF;
  UPDATE app.workspace_setting s SET board_guests = allowed WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed');
END;
$$;

-- Who a session belongs to, as long as it opens anything. The one check behind every function for guests.
-- By the clock and not by the start of the transaction, which may have waited since.
CREATE FUNCTION app.open_board_guest(session text)
  RETURNS TABLE (guest_id uuid, guest_name text, link_id uuid, board_id uuid, place_id uuid, workspace_id uuid,
                 may_draw boolean, has_drawn boolean, expires_at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.id, g.name, l.id, l.board_id, l.place_id, l.workspace_id,
         -- An archived place is only read.
         l.may_draw AND NOT EXISTS (SELECT 1 FROM app.project x WHERE x.id = l.place_id AND x.archived_at IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = l.place_id AND x.archived_at IS NOT NULL),
         g.has_drawn, LEAST(g.expires_at, l.expires_at)
    FROM app.board_guest g
    JOIN app.board_guest_link l ON l.id = g.link_id
    JOIN app.board b ON b.id = l.board_id AND b.place_id = l.place_id AND b.deleted_at IS NULL
    JOIN app.workspace_setting w ON w.workspace_id = l.workspace_id AND w.board_guests
   WHERE g.session_hash = session AND LEAST(g.expires_at, l.expires_at) > clock_timestamp()
     AND NOT app.is_place_trashed(l.place_id) AND app.private_area(l.place_id) IS NULL
$$;

-- The same for one link, and it stays like that until the transaction ends: whatever takes it away waits, or
-- was faster and is seen here. From the outside in, and the head of the board or a file only after it. alone:
-- also no other guest of the link does this meanwhile.
CREATE FUNCTION app.hold_board_guest_link(link uuid, alone boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  at record;
BEGIN
  SELECT l.place_id, l.board_id, l.workspace_id INTO at FROM app.board_guest_link l WHERE l.id = link;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM app.lock_places(ARRAY[at.place_id]);
  -- For its lock on the place, against the archive.
  PERFORM app.place_is_open(at.place_id);
  PERFORM 1 FROM app.board b WHERE b.id = at.board_id FOR KEY SHARE;
  IF alone THEN
    PERFORM 1 FROM app.board_guest_link l WHERE l.id = link FOR UPDATE;
  ELSE
    PERFORM 1 FROM app.board_guest_link l WHERE l.id = link FOR SHARE;
  END IF;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM app.workspace_setting s WHERE s.workspace_id = at.workspace_id AND s.board_guests FOR SHARE;
  RETURN FOUND;
END;
$$;

-- app.open_board_guest under that lock.
CREATE FUNCTION app.hold_board_guest(session text, alone boolean)
  RETURNS TABLE (guest_id uuid, guest_name text, link_id uuid, board_id uuid, place_id uuid, workspace_id uuid,
                 may_draw boolean, has_drawn boolean, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.hold_board_guest_link((SELECT g.link_id FROM app.board_guest g WHERE g.session_hash = session), alone) THEN
    RETURN QUERY SELECT * FROM app.open_board_guest(session);
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.open_board_guest(text), app.hold_board_guest_link(uuid, boolean),
  app.hold_board_guest(text, boolean) FROM PUBLIC;

-- Exchanges the secret of a link for a session that lasts so long. No row is the one answer for a link that
-- never was, has ended or rests and for a wrong secret, and nothing is locked then. busy: the link has let in
-- `most` guests within the time `per` already.
CREATE FUNCTION app.join_board_as_guest(
  link uuid, secret text, name text, session text, lasts interval, most integer, per interval
) RETURNS TABLE (status text, board_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_link app.board_guest_link;
BEGIN
  SELECT l.* INTO found_link FROM app.board_guest_link l
   WHERE l.id = link AND l.secret_hash = secret AND l.expires_at > clock_timestamp();
  IF NOT FOUND OR NOT app.hold_board_guest_link(link, true) THEN
    RETURN;
  END IF;
  IF (SELECT count(*) FROM app.board_guest g WHERE g.link_id = link AND g.created_at > now() - per) >= most THEN
    RETURN QUERY SELECT 'busy', found_link.board_id;
    RETURN;
  END IF;
  -- Its end may have changed before the lock.
  INSERT INTO app.board_guest (link_id, session_hash, name, expires_at)
    SELECT l.id, session, join_board_as_guest.name, LEAST(clock_timestamp() + lasts, l.expires_at)
      FROM app.board_guest_link l WHERE l.id = link;
  IF NOT EXISTS (SELECT 1 FROM app.open_board_guest(session)) THEN
    DELETE FROM app.board_guest g WHERE g.session_hash = session;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'joined', found_link.board_id;
END;
$$;

-- What each of these sessions may do now, in the order asked, with nulls for one that opens nothing (any
-- more). For the service that holds the connections, and one at a time for the routes.
CREATE FUNCTION app.live_board_guests(sessions text[])
  RETURNS TABLE (link_id uuid, board_id uuid, workspace_id uuid, name text, may_draw boolean, expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT o.link_id, o.board_id, o.workspace_id, o.guest_name, o.may_draw, o.expires_at
    FROM unnest(sessions) WITH ORDINALITY AS s (session, n)
    LEFT JOIN LATERAL app.open_board_guest(s.session) o ON true
   ORDER BY s.n
$$;

REVOKE EXECUTE ON FUNCTION app.change_board_guests(uuid, boolean, integer, integer),
  app.join_board_as_guest(uuid, text, text, text, interval, integer, interval),
  app.live_board_guests(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.change_board_guests(uuid, boolean, integer, integer),
  app.join_board_as_guest(uuid, text, text, text, interval, integer, interval),
  app.live_board_guests(text[]) TO buketz_app;

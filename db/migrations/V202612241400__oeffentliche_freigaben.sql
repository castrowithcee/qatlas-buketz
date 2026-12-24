-- Public shares: a page with everything below it, or a whole teamspace, for everybody who has the link.
-- Pages that come later belong to it.
--
-- Whoever reads through a link is no account, and no policy knows of public shares. What a link opens is
-- given by the functions below alone, app.read_public_*. Each takes the link itself, checks it in full
-- every time and gives nothing but what the public page shows.

ALTER TABLE app.workspace_setting
  -- Off: no link opens anything and there is no new one. Those that exist rest until it is on again.
  ADD COLUMN public_shares boolean NOT NULL DEFAULT true;

CREATE TABLE app.public_share (
  id           uuid        NOT NULL PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Of the page, or the shared teamspace itself.
  place_id     uuid        NOT NULL,
  -- Null shares the whole teamspace. No other kind of place can be shared as a whole.
  page_id      uuid        UNIQUE,
  teamspace_id uuid        UNIQUE GENERATED ALWAYS AS (CASE WHEN page_id IS NULL THEN place_id END) STORED,
  -- The secret in the address. It can be read again, because those who manage the place copy the link again.
  token        text        NOT NULL UNIQUE CHECK (token ~ '^[A-Za-z0-9_-]{22,64}$'),
  -- Whether search engines may list the pages.
  searchable   boolean     NOT NULL DEFAULT false,
  version      integer     NOT NULL DEFAULT 1,
  created_by   uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (page_id, place_id, workspace_id) REFERENCES app.page (id, place_id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (teamspace_id, workspace_id) REFERENCES app.teamspace (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX public_share_place_id_idx ON app.public_share (place_id);
CREATE INDEX public_share_workspace_id_idx ON app.public_share (workspace_id);
CREATE INDEX public_share_created_by_idx ON app.public_share (created_by);

-- What a link opens never changes, and another link is another share.
REVOKE UPDATE ON app.public_share FROM buketz_app;
GRANT UPDATE (searchable) ON app.public_share TO buketz_app;

CREATE FUNCTION app.check_public_share() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL THEN
    RAISE EXCEPTION 'a token publishes nothing'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'public_share_token';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  IF app.private_area(NEW.place_id) IS NOT NULL THEN
    RAISE EXCEPTION 'nothing in a personal area is published'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'public_share_private';
  END IF;
  -- Whoever deletes the place holds this lock, and whoever deletes the page changes its row. So each of
  -- them either finds the share or is found here.
  PERFORM app.lock_place_members(NEW.place_id);
  -- From the outside in, before the page.
  PERFORM app.lock_places(ARRAY[NEW.place_id]);
  IF NEW.page_id IS NOT NULL THEN
    PERFORM 1 FROM app.page p
      WHERE p.id = NEW.page_id AND p.place_id = NEW.place_id AND p.deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'no page of the place'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'public_share_target';
    END IF;
  END IF;
  IF app.is_place_trashed(NEW.place_id) THEN
    RAISE EXCEPTION 'the place is deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'public_share_target';
  END IF;
  PERFORM 1 FROM app.workspace_setting s
    WHERE s.workspace_id = NEW.workspace_id AND s.public_shares FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the workspace allows no public shares'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'public_share_off';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER public_share_check BEFORE INSERT OR UPDATE ON app.public_share
  FOR EACH ROW EXECUTE FUNCTION app.check_public_share();
-- Named alone: a condition in front of an update takes no whole row with a generated column.
CREATE TRIGGER public_share_version BEFORE UPDATE ON app.public_share
  FOR EACH ROW WHEN (OLD.searchable <> NEW.searchable) EXECUTE FUNCTION app.count_version();

-- Only for a person who manages the place, as the owners of the workspace do everywhere.
ALTER TABLE app.public_share ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_share_select ON app.public_share FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL
         AND place_id IN (SELECT app.places_with_permission('project.manage')));
CREATE POLICY public_share_insert ON app.public_share FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND created_by = app.acting_account()
              AND app.has_place_permission(place_id, 'project.manage'));
CREATE POLICY public_share_update ON app.public_share FOR UPDATE
  USING (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'))
  WITH CHECK (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'));
CREATE POLICY public_share_delete ON app.public_share FOR DELETE
  USING (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'));

-- How they end. Deleted instead of resting: whatever comes back, or is somewhere else now, is published
-- again only by a person.

-- BEFORE, because the foreign key looks at the end of the statement. Every page that goes to another place
-- or into the trash comes through here on its own, also one that goes along with a page above it.
CREATE FUNCTION app.end_public_share() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.public_share s WHERE s.page_id = OLD.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER page_end_public_share BEFORE UPDATE OF place_id, deleted_at ON app.page
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL))
  EXECUTE FUNCTION app.end_public_share();

-- Also when the place comes back, so that nothing that got past the trash is alive again.
CREATE FUNCTION app.end_public_shares_of_place() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.public_share s WHERE s.place_id = COALESCE(NEW.place_id, OLD.place_id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER trashed_place_public_shares AFTER INSERT OR DELETE ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.end_public_shares_of_place();

-- What a share reaches. Internal, all of it.

-- The share behind a link, as long as it opens anything.
CREATE FUNCTION app.open_public_share(link text)
  RETURNS TABLE (place_id uuid, page_id uuid, searchable boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.place_id, s.page_id, s.searchable
    FROM app.public_share s
    JOIN app.workspace_setting w ON w.workspace_id = s.workspace_id AND w.public_shares
   WHERE s.token = link AND NOT app.is_place_trashed(s.place_id) AND app.private_area(s.place_id) IS NULL
$$;

-- The pages of a share. `top` is the shared page, null for all of the place. Below a deleted page nothing
-- is reached, whatever its own state.
CREATE FUNCTION app.published_pages(place uuid, top uuid)
  RETURNS TABLE (id uuid, parent_id uuid, "position" numeric)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE reached (id, parent_id, "position") AS (
    SELECT p.id, NULL::uuid, p.position FROM app.page p
     WHERE p.place_id = place AND p.deleted_at IS NULL
       AND (p.id = top OR (top IS NULL AND p.parent_id IS NULL))
    UNION ALL
    SELECT c.id, r.id, c.position FROM reached r JOIN app.page c ON c.parent_id = r.id WHERE c.deleted_at IS NULL
  )
  SELECT r.id, r.parent_id, r.position FROM reached r
$$;

-- The same question for one page, from the page upwards.
CREATE FUNCTION app.is_page_published(place uuid, top uuid, page uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE up (id, parent_id) AS (
    SELECT p.id, p.parent_id FROM app.page p WHERE p.id = page AND p.place_id = place AND p.deleted_at IS NULL
    UNION ALL
    SELECT p.id, p.parent_id FROM up JOIN app.page p ON p.id = up.parent_id
     WHERE up.id IS DISTINCT FROM top AND p.deleted_at IS NULL
  )
  SELECT EXISTS (SELECT 1 FROM up WHERE up.id = top OR (top IS NULL AND up.parent_id IS NULL))
$$;

-- The files that these pages of the place show, as their stored content says, with the version that the virus
-- scan has released. One without such a version has none here and may not be named.
CREATE FUNCTION app.published_files(place uuid, pages uuid[])
  RETURNS TABLE (id uuid, name text, content_type text, size bigint, sha256 text, storage_key text, scan_state text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, v.name, v.content_type, v.size, v.sha256, v.storage_key, v.scan_state
    FROM app.file f
    LEFT JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version AND f.only_for IS NULL
                                AND v.scan_state IN ('clean', 'unscanned')
   WHERE f.place_id = place AND f.deleted_at IS NULL
     AND f.id IN (SELECT u.file_id FROM app.page_file_usage u WHERE u.page_id = ANY (pages))
$$;
REVOKE EXECUTE ON FUNCTION app.open_public_share(text), app.published_pages(uuid, uuid),
  app.is_page_published(uuid, uuid, uuid), app.published_files(uuid, uuid[]) FROM PUBLIC;

-- What the public pages read. Neither asks who is acting, and nothing they give tells of a person, a time, a
-- version, the place of a shared page or how much is hidden. No row and null are one answer for a link that
-- never was, has ended or rests, and for a page that is not part of it.

-- The tree. The name only of a teamspace that is shared as a whole.
CREATE FUNCTION app.read_public_tree(link text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
           'name', CASE WHEN s.page_id IS NULL THEN (SELECT t.name FROM app.teamspace t WHERE t.id = s.place_id) END,
           'pages', (
             SELECT COALESCE(jsonb_agg(jsonb_build_object(
                      'id', o.id, 'parentId', o.parent_id, 'title', p.title, 'icon', y.icon, 'color', y.color,
                      'imageId', CASE WHEN y.shows_image THEN y.image_id END) ORDER BY o.position, o.id), '[]')
               FROM app.published_pages(s.place_id, s.page_id) o
               JOIN app.page p ON p.id = o.id
               LEFT JOIN app.symbol y ON y.page_id = o.id))
    FROM app.open_public_share(link) s
$$;

-- One page. The content is what the worker derived from the last change, null until it has done so for the
-- first time. A file without a name exists but is not released.
CREATE FUNCTION app.read_public_page(link text, page uuid) RETURNS TABLE (title text, content text, files jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.title, c.content::text, (
           SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'state', f.scan_state)), '[]')
             FROM app.published_files(s.place_id, ARRAY[p.id]) f)
    FROM app.open_public_share(link) s
    JOIN app.page p ON p.id = page AND app.is_page_published(s.place_id, s.page_id, p.id)
    LEFT JOIN app.page_content c ON c.page_id = p.id
$$;

CREATE FUNCTION app.read_public_file(link text, page uuid, file uuid)
  RETURNS TABLE (name text, content_type text, size bigint, sha256 text, storage_key text, searchable boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.name, f.content_type, f.size, f.sha256, f.storage_key, s.searchable
    FROM app.open_public_share(link) s
   CROSS JOIN LATERAL app.published_files(s.place_id, ARRAY[page]) f
   WHERE f.id = file AND f.storage_key IS NOT NULL AND app.is_page_published(s.place_id, s.page_id, page)
$$;

-- The image that stands beside a page in the tree.
CREATE FUNCTION app.read_public_symbol(link text, image uuid)
  RETURNS TABLE (content_type text, content bytea, searchable boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT i.content_type, i.content, s.searchable
    FROM app.open_public_share(link) s
    JOIN app.symbol_image i ON i.id = image AND i.scan_state IN ('clean', 'unscanned')
    JOIN app.symbol y ON y.id = i.symbol_id AND y.image_id = i.id AND y.shows_image AND y.page_id IS NOT NULL
   WHERE app.is_page_published(s.place_id, s.page_id, y.page_id)
$$;

-- Whether search engines may list this address, without a page that of the share itself. Never null.
CREATE FUNCTION app.is_public_searchable(link text, page uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.open_public_share(link) s
     WHERE s.searchable AND (page IS NULL OR app.is_page_published(s.place_id, s.page_id, page)))
$$;

-- For those who see a place: what of it is public right now, without the link. No page: the whole teamspace.
CREATE FUNCTION app.public_marks(ws uuid) RETURNS TABLE (place_id uuid, page_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.place_id, s.page_id
    FROM app.public_share s
    JOIN app.workspace_setting w ON w.workspace_id = s.workspace_id AND w.public_shares
   WHERE s.workspace_id = ws AND s.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

-- What publishing would show, by the rule that the public pages follow. For a person who may publish it.
CREATE FUNCTION app.count_publication(place uuid, top uuid) RETURNS TABLE (pages integer, files integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT cardinality(o.ids),
         (SELECT count(*)::integer FROM app.published_files(place, o.ids) f WHERE f.storage_key IS NOT NULL)
    FROM (SELECT ARRAY(SELECT p.id FROM app.published_pages(place, top) p) AS ids) o
   WHERE app.acting_token() IS NULL AND app.has_place_permission(place, 'project.manage')
     AND app.private_area(place) IS NULL
$$;

-- Turns public shares of the workspace on or off. confirmed is the number of shares somebody agreed to open
-- again, null when nobody was asked. Only an owner in person with a confirmed second factor.
CREATE FUNCTION app.change_public_shares(ws uuid, allowed boolean, expected integer, confirmed integer)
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
    RAISE EXCEPTION 'only an owner of the workspace allows public shares'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO stored FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  IF allowed AND NOT stored.public_shares THEN
    SELECT count(*) INTO resting FROM app.public_share s WHERE s.workspace_id = ws;
    IF resting > 0 AND confirmed IS DISTINCT FROM resting THEN
      RETURN jsonb_build_object('status', 'confirmation_required', 'shares', resting);
    END IF;
  END IF;
  UPDATE app.workspace_setting s SET public_shares = allowed WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed');
END;
$$;

-- The sign-in of an app with an arrangement, a background and texts of its own. They are part of the document, so they
-- count from the moment it is published.

ALTER TABLE app.base_app_version
  -- Which version of the file was the picture when this was published. Whoever only edits the base may replace the
  -- file, and must not change by that what strangers see.
  ADD COLUMN sign_in_file_version integer,
  -- Whoever uses the app gets it from app.app_sign_in alone, as long as that shows anything.
  ADD CONSTRAINT base_app_version_shown_sign_in_check CHECK (NOT jsonb_path_exists(shown, '$.app.signIn'));

-- The app that the sign-in at an address tells of to somebody who is not signed in. Null for an address without an app,
-- for an app that is deleted, not published or in a personal area, and for one whose managers do not want it.
CREATE FUNCTION app.app_told_at(asked text) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id FROM app.base_app a
   WHERE a.id = app.app_at_address(asked) AND a.shows_at_sign_in
     AND a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id) AND NOT app.is_private_place(a.base_id)
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id)
$$;

-- The picture behind the sign-in of an app as it was published, no row once it is gone, has left the base or was found
-- to be harmful. The types and the size are those that src/lib/apps/source.ts takes.
CREATE FUNCTION app.sign_in_picture(of_app uuid)
  RETURNS TABLE (content_type text, size bigint, sha256 text, storage_key text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.content_type, c.size, c.sha256, c.storage_key
    FROM (SELECT v.base_id, v.sign_in_file_version AS number,
                 (v.document #>> '{signIn,background,fileId}')::uuid AS file_id
            FROM app.base_app_version v WHERE v.app_id = of_app ORDER BY v.number DESC LIMIT 1) p
    JOIN app.file f ON f.id = p.file_id AND f.place_id = p.base_id AND f.only_for IS NULL AND f.deleted_at IS NULL
    JOIN app.file_version c ON c.file_id = f.id AND c.number = p.number AND c.scan_state IN ('clean', 'unscanned')
   WHERE c.content_type IN ('image/png', 'image/jpeg', 'image/webp') AND c.size <= 1000000
$$;
REVOKE EXECUTE ON FUNCTION app.app_told_at(text), app.sign_in_picture(uuid) FROM PUBLIC;

-- As before, and how the sign-in looks. Of a picture only that there is one, and the color of the app in place of one
-- that is gone.
DROP FUNCTION app.app_sign_in(text);
CREATE FUNCTION app.app_sign_in(asked text) RETURNS TABLE (name text, icon text, color text, page jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.name, a.icon, a.color,
         CASE WHEN s.page #>> '{background,kind}' = 'file' THEN jsonb_set(s.page, '{background}', jsonb_build_object(
                'kind', CASE WHEN EXISTS (SELECT 1 FROM app.sign_in_picture(a.id)) THEN 'file' ELSE 'color' END))
              ELSE s.page END
    FROM app.base_app a
   CROSS JOIN LATERAL (
     SELECT v.document -> 'signIn' AS page FROM app.base_app_version v
      WHERE v.app_id = a.id ORDER BY v.number DESC LIMIT 1) s
   WHERE a.id = app.app_told_at(asked)
$$;

-- The picture itself, for just those who are shown the rest.
CREATE FUNCTION app.app_sign_in_picture(asked text)
  RETURNS TABLE (content_type text, size bigint, sha256 text, storage_key text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.* FROM app.sign_in_picture(app.app_told_at(asked)) p
$$;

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

-- Whether the published sign-in of an app needs this version of the file, also one that is not the current one any more.
CREATE FUNCTION app.is_behind_sign_in(of_file uuid, of_number integer) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.file_mention m
      JOIN app.base_app_version v ON v.app_id = m.object_id AND v.number::text = m.part
     WHERE m.source = 'app_version' AND m.file_id = of_file AND v.sign_in_file_version = of_number
       AND v.number = (SELECT max(x.number) FROM app.base_app_version x WHERE x.app_id = v.app_id))
$$;
REVOKE EXECUTE ON FUNCTION app.is_behind_sign_in(uuid, integer) FROM PUBLIC;

-- As before, but such a version is none of the old ones that may go.
CREATE OR REPLACE FUNCTION app.list_dispensable_files(
  in_workspace uuid, in_place uuid, which text, quiet_days integer, after_freed bigint, after_id uuid, most integer
) RETURNS TABLE (id uuid, bytes bigint, old_versions integer, old_bytes bigint, freed bigint, total_files bigint,
                 total_freed bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  -- The number of files is the whole difference between a good plan and a bad one.
  SET plan_cache_mode = force_custom_plan
AS $$
#variable_conflict use_column
DECLARE
  places uuid[];
  files uuid[];
  quiet_since CONSTANT date := (now() AT TIME ZONE 'UTC')::date - quiet_days;
BEGIN
  IF in_place IS NOT NULL THEN
    places := ARRAY(SELECT in_place WHERE app.has_place_permission(in_place, 'project.manage'));
  ELSIF app.has_workspace_permission(in_workspace, 'places.manage') THEN
    places := ARRAY(
      SELECT pl.id FROM app.places_with_permission('project.manage') a (id) JOIN app.place pl ON pl.id = a.id
       WHERE pl.workspace_id = in_workspace AND pl.kind <> 'personal' AND pl.area_id IS NULL);
  END IF;
  files := ARRAY(
    SELECT f.id FROM app.file f JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version
     WHERE f.place_id = ANY (places) AND f.deleted_at IS NULL AND f.only_for IS NULL
       AND v.scan_state IN ('clean', 'unscanned'));

  IF which = 'unused' THEN
    files := (
      WITH known AS MATERIALIZED (
        SELECT ARRAY(SELECT app.concealed_places(
                 ARRAY(SELECT DISTINCT pl.workspace_id FROM app.place pl WHERE pl.id = ANY (places)))) AS concealed)
      SELECT array_agg(n.id) FROM unnest(files) AS n (id)
       WHERE n.id NOT IN (SELECT u.file_id FROM app.file_uses(files) u CROSS JOIN known k
                           WHERE (u.place_id = ANY (k.concealed)) IS NOT TRUE));
  ELSIF which = 'archived' THEN
    files := ARRAY(
      SELECT u.file_id FROM app.known_file_uses(files) u
       GROUP BY u.file_id HAVING bool_and(u.told AND u.is_archived AND u.reason <> 'trash'));
  ELSIF which = 'not_opened' THEN
    files := ARRAY(
      SELECT f.id FROM app.file f
       WHERE f.id = ANY (files) AND EXISTS (SELECT 1 FROM app.file_open_count c WHERE c.since <= quiet_since)
         AND NOT EXISTS (SELECT 1 FROM app.file_version v
                          WHERE v.file_id = f.id AND (v.created_at AT TIME ZONE 'UTC')::date >= quiet_since)
         AND NOT EXISTS (SELECT 1 FROM app.object_departure d
                          WHERE d.object_id = f.id AND (d.left_at AT TIME ZONE 'UTC')::date >= quiet_since)
         -- Like a move, and what was opened before it stays untold, see app.tell_file_opens.
         AND NOT EXISTS (SELECT 1 FROM app.place_handover h
                          WHERE h.place_id = f.place_id AND (h.at AT TIME ZONE 'UTC')::date >= quiet_since)
         -- As everywhere, today counts from tomorrow on.
         AND NOT EXISTS (SELECT 1 FROM app.file_open o
                           JOIN app.place pl ON pl.id = o.place_id AND (pl.area_id IS NOT NULL) = o.in_area
                          WHERE o.file_id = f.id AND quiet_since <= CASE
                            WHEN o.day < (now() AT TIME ZONE 'UTC')::date THEN o.day ELSE o.last_day END));
  ELSIF which <> 'old_versions' THEN
    RAISE EXCEPTION 'no such list' USING ERRCODE = 'check_violation';
  END IF;

  RETURN QUERY
    WITH sized AS (
      SELECT v.file_id AS id, sum(v.size)::bigint AS bytes, (count(*) FILTER (WHERE v.is_old))::integer AS old_versions,
             COALESCE(sum(v.size) FILTER (WHERE v.is_old), 0)::bigint AS old_bytes
        FROM (
          SELECT x.file_id, x.size, x.number < f.version AND c.storage_key IS NULL
                   AND NOT app.is_behind_sign_in(f.id, x.number) AS is_old
            FROM app.file f JOIN app.file_version x ON x.file_id = f.id AND x.scan_state IN ('clean', 'unscanned')
            LEFT JOIN app.page_import_content c ON c.storage_key = x.storage_key
           WHERE f.id = ANY (files)) v
       GROUP BY v.file_id
    ), listed AS MATERIALIZED (
      SELECT s.*, CASE which WHEN 'old_versions' THEN s.old_bytes ELSE s.bytes END AS freed
        FROM sized s WHERE which <> 'old_versions' OR s.old_versions > 0
    )
    SELECT l.id, l.bytes, l.old_versions, l.old_bytes, l.freed,
           CASE WHEN after_id IS NULL THEN (SELECT count(*) FROM listed) END,
           CASE WHEN after_id IS NULL THEN (SELECT sum(x.freed)::bigint FROM listed x) END
      FROM listed l
     WHERE after_id IS NULL OR (l.freed, l.id) < (after_freed, after_id)
     ORDER BY l.freed DESC, l.id DESC LIMIT most;
END;
$$;

-- As before, but it keeps such a version as well.
CREATE OR REPLACE FUNCTION app.delete_old_file_versions(target uuid, below integer)
  RETURNS TABLE (versions integer, bytes bigint)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
BEGIN
  SELECT * INTO f FROM app.file x WHERE x.id = target AND x.deleted_at IS NULL AND x.only_for IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT app.has_place_permission(f.place_id, 'project.manage')
     OR NOT app.has_place_permission(f.place_id, 'project.edit')
     OR EXISTS (SELECT 1 FROM app.base b WHERE b.id = f.place_id AND b.archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'may not delete versions of the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    WITH gone AS (
      DELETE FROM app.file_version v
       WHERE v.file_id = target AND v.number < LEAST(below, f.version) AND v.scan_state IN ('clean', 'unscanned')
         AND NOT EXISTS (SELECT 1 FROM app.page_import_content c WHERE c.storage_key = v.storage_key)
         AND NOT app.is_behind_sign_in(v.file_id, v.number)
      RETURNING v.size)
    SELECT count(*)::integer, COALESCE(sum(g.size), 0)::bigint FROM gone g;
END;
$$;

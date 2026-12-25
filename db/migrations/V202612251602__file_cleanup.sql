-- For whoever manages a place: what its files cost, which of them are probably not needed any more, and what keeps them.
-- What only a personal area of somebody else uses is told to nobody, not even that there is something. Such a file looks
-- unused, and whoever offers to delete one has to say that personal areas are left out, whether or not that applies.

-- The private places of these workspaces that the acting account does not know, also not from its trash.
CREATE FUNCTION app.concealed_places(workspaces uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE
AS $$
  SELECT pl.id FROM app.place pl
   WHERE pl.workspace_id = ANY (workspaces) AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)
     AND pl.id NOT IN (
       SELECT a.place_id FROM app.account_places_with_trash(app.acting_account(), 'project.view') a
        WHERE app.acting_token() IS NULL OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id)))
$$;

CREATE FUNCTION app.archived_places(workspaces uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE
AS $$
  SELECT p.id FROM app.project p WHERE p.workspace_id = ANY (workspaces) AND p.archived_at IS NOT NULL
  UNION ALL
  SELECT t.id FROM app.teamspace t WHERE t.workspace_id = ANY (workspaces) AND t.archived_at IS NOT NULL
  UNION ALL
  SELECT b.id FROM app.base b WHERE b.workspace_id = ANY (workspaces) AND b.archived_at IS NOT NULL
$$;

REVOKE EXECUTE ON FUNCTION app.concealed_places(uuid[]), app.archived_places(uuid[]) FROM PUBLIC;

-- The released files of one place, or of all in a workspace that belong to the team, by which:
--   unused        nothing needs them
--   archived      something does, but only in archived places
--   not_opened    neither opened nor uploaded nor moved within the last quiet_days
--   old_versions  they have earlier versions that may go, see app.delete_old_file_versions
-- Those that free the most come first: freed is the size of all versions, of old_versions only that of the earlier ones.
-- total_files and total_freed count all of the list and are only told without after_id. Nothing for whoever may not
-- manage the place, or as an owner the workspace.
CREATE FUNCTION app.list_dispensable_files(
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
  workspaces uuid[];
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

  IF which IN ('unused', 'archived') THEN
    workspaces := ARRAY(SELECT DISTINCT pl.workspace_id FROM app.place pl WHERE pl.id = ANY (places));
    files := (
      WITH known AS MATERIALIZED (
        SELECT ARRAY(SELECT app.concealed_places(workspaces)) AS concealed,
               ARRAY(SELECT app.archived_places(workspaces)) AS archived
      ), used AS (
        SELECT u.file_id, bool_and(u.reason <> 'trash' AND COALESCE(u.place_id = ANY (k.archived), false)) AS at_rest
          FROM app.file_uses(files) u CROSS JOIN known k
         WHERE (u.place_id = ANY (k.concealed)) IS NOT TRUE
         GROUP BY u.file_id)
      SELECT array_agg(n.id) FROM unnest(files) AS n (id) LEFT JOIN used u ON u.file_id = n.id
       WHERE CASE which WHEN 'unused' THEN u.file_id IS NULL ELSE u.at_rest END);
  ELSIF which = 'not_opened' THEN
    files := ARRAY(
      SELECT f.id FROM app.file f
       WHERE f.id = ANY (files) AND EXISTS (SELECT 1 FROM app.file_open_count c WHERE c.since <= quiet_since)
         AND NOT EXISTS (SELECT 1 FROM app.file_version v
                          WHERE v.file_id = f.id AND (v.created_at AT TIME ZONE 'UTC')::date >= quiet_since)
         AND NOT EXISTS (SELECT 1 FROM app.object_departure d
                          WHERE d.object_id = f.id AND (d.left_at AT TIME ZONE 'UTC')::date >= quiet_since)
         -- As everywhere, today counts from tomorrow on.
         AND NOT EXISTS (SELECT 1 FROM app.file_open o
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
          SELECT x.file_id, x.size, x.number < f.version AND x.scan_state IN ('clean', 'unscanned')
                   AND c.storage_key IS NULL AS is_old
            FROM app.file f JOIN app.file_version x ON x.file_id = f.id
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

-- What keeps these files, as far as the acting account manages their places. Named are objects in places that it sees,
-- for an earlier version only with the right to the history, at most `most` of each file, and `more` counts the rest.
-- hidden counts others that use the file now, by the rule of app.count_hidden_usages. elsewhere stands for all that is
-- neither named nor counted, such as something in the trash of a place that the account does not see.
-- state is null for a file that nothing uses. Otherwise it names exactly what is told here, so that whoever deletes the
-- file can say what they knew. at_rest: all of it lies in archived places.
CREATE FUNCTION app.tell_file_uses(files uuid[], most integer)
  RETURNS TABLE (file_id uuid, state text, at_rest boolean, reasons text[], hidden integer, elsewhere boolean,
                 objects jsonb, more integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
#variable_conflict use_column
DECLARE
  mine uuid[] := ARRAY(
    SELECT f.id FROM app.file f
     WHERE f.id = ANY (files) AND f.deleted_at IS NULL AND f.only_for IS NULL
       AND f.place_id IN (SELECT app.places_with_permission('project.manage')));
  workspaces CONSTANT uuid[] := ARRAY(SELECT DISTINCT f.workspace_id FROM app.file f WHERE f.id = ANY (mine));
  concealed CONSTANT uuid[] := ARRAY(SELECT app.concealed_places(workspaces));
  archived CONSTANT uuid[] := ARRAY(SELECT app.archived_places(workspaces));
  viewed CONSTANT uuid[] := ARRAY(SELECT app.places_with_permission('project.view'));
  edited CONSTANT uuid[] := ARRAY(SELECT app.places_with_permission('project.edit'));
  managed CONSTANT uuid[] := ARRAY(SELECT app.places_with_permission('project.manage'));
  with_history CONSTANT uuid[] := ARRAY(SELECT app.places_with_permission('project.history'));
BEGIN
  RETURN QUERY
    WITH used AS MATERIALIZED (
      SELECT DISTINCT u.file_id, u.kind, u.object_id, u.place_id, u.reason,
             COALESCE(u.place_id = ANY (viewed) AND CASE
               WHEN u.kind = 'app' THEN u.place_id = ANY (managed)
               WHEN u.reason IN ('trash', 'pending') THEN u.place_id = ANY (edited)
               WHEN u.reason = 'earlier_version' THEN u.place_id = ANY (with_history)
               ELSE true END, false) AS told
        FROM app.file_uses(mine) u
       WHERE (u.place_id = ANY (concealed)) IS NOT TRUE
    ), objects AS (
      -- A task in several projects once, with the place that comes first.
      SELECT DISTINCT ON (u.file_id, u.kind, u.object_id) u.*
        FROM used u WHERE u.told AND u.reason IN ('content', 'comment', 'earlier_version')
       ORDER BY u.file_id, u.kind, u.object_id,
                array_position(ARRAY['content', 'comment', 'earlier_version'], u.reason), u.place_id
    ), numbered AS (
      SELECT o.*, row_number() OVER (PARTITION BY o.file_id
               ORDER BY array_position(ARRAY['content', 'comment', 'earlier_version'], o.reason), o.kind, o.object_id) AS n
        FROM objects o
    ), named AS (
      SELECT n.file_id, count(*) AS number,
             jsonb_agg(jsonb_build_object('kind', n.kind, 'id', n.object_id, 'placeId', n.place_id, 'reason', n.reason)
                       ORDER BY n.n) FILTER (WHERE n.n <= most) AS objects
        FROM numbered n GROUP BY n.file_id
    ), untold AS (
      -- Nothing about other places of an object that is told already.
      SELECT u.file_id, count(DISTINCT (u.kind, u.object_id)) FILTER (WHERE x.counts) AS hidden,
             COALESCE(bool_or(NOT x.counts), false) AS elsewhere
        FROM used u
       CROSS JOIN LATERAL (SELECT u.reason IN ('content', 'comment') AND u.place_id IS NOT NULL
                             AND NOT app.is_private_place(u.place_id) AS counts) x
       WHERE NOT u.told AND NOT EXISTS (
         SELECT 1 FROM used t WHERE t.told AND t.file_id = u.file_id AND t.kind = u.kind AND t.object_id = u.object_id)
       GROUP BY u.file_id
    ), summed AS (
      SELECT u.file_id, bool_and(u.reason <> 'trash' AND COALESCE(u.place_id = ANY (archived), false)) AS at_rest,
             array_agg(DISTINCT u.reason ORDER BY u.reason) FILTER (WHERE u.told) AS reasons,
             string_agg(DISTINCT concat_ws(' ', u.kind, u.object_id, u.reason), ',') FILTER (WHERE u.told) AS told
        FROM used u GROUP BY u.file_id
    )
    SELECT f.id,
           CASE WHEN s.file_id IS NOT NULL THEN
             md5(concat_ws(';', COALESCE(s.told, ''), COALESCE(h.hidden, 0), COALESCE(h.elsewhere, false), s.at_rest)) END,
           COALESCE(s.at_rest, false), COALESCE(s.reasons, '{}'), COALESCE(h.hidden, 0)::integer,
           COALESCE(h.elsewhere, false), COALESCE(n.objects, '[]'), GREATEST(COALESCE(n.number, 0) - most, 0)::integer
      FROM unnest(mine) AS f (id)
      LEFT JOIN summed s ON s.file_id = f.id
      LEFT JOIN named n ON n.file_id = f.id
      LEFT JOIN untold h ON h.file_id = f.id;
END;
$$;

-- How often the files were opened and on which day last, as far as the acting account manages their places. Not today,
-- and of the time in another place only what the account may know about the past of the file.
CREATE FUNCTION app.tell_file_opens(files uuid[]) RETURNS TABLE (file_id uuid, opens bigint, last_day date)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, sum(o.opens + CASE WHEN o.day < t.today THEN o.day_opens ELSE 0 END)::bigint,
         max(CASE WHEN o.day < t.today THEN o.day ELSE o.last_day END)
    FROM app.file f JOIN app.file_open o ON o.file_id = f.id
   CROSS JOIN (SELECT (now() AT TIME ZONE 'UTC')::date AS today) t
   WHERE f.id = ANY (files) AND f.deleted_at IS NULL AND f.only_for IS NULL
     AND f.place_id IN (SELECT app.places_with_permission('project.manage'))
     AND (o.day < t.today OR o.opens > 0)
     -- A row is about a time without an end, so it is as old as anything.
     AND CASE WHEN o.place_id = f.place_id THEN true
              ELSE app.has_place_permission(o.place_id, 'project.history') AND app.sees_object_past(f.id, NULL) END
   GROUP BY f.id
$$;

-- The first day whose opens are complete.
CREATE FUNCTION app.file_opens_counted_since() RETURNS date
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT since FROM app.file_open_count $$;

-- Deletes the earlier released versions of a file for good, below a number that the actor has seen as the current one:
-- a version that was current then stays. So does one whose content an import has handed over and still holds itself. The
-- caller has locked the places and the file. Triggers put the contents on the list for the storage.
CREATE FUNCTION app.delete_old_file_versions(target uuid, below integer)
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
      RETURNING v.size)
    SELECT count(*)::integer, COALESCE(sum(g.size), 0)::bigint FROM gone g;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.list_dispensable_files(uuid, uuid, text, integer, bigint, uuid, integer),
  app.tell_file_uses(uuid[], integer), app.tell_file_opens(uuid[]), app.file_opens_counted_since(),
  app.delete_old_file_versions(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_dispensable_files(uuid, uuid, text, integer, bigint, uuid, integer),
  app.tell_file_uses(uuid[], integer), app.tell_file_opens(uuid[]), app.file_opens_counted_since(),
  app.delete_old_file_versions(uuid, integer) TO buketz_app;

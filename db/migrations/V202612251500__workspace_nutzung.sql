-- What a workspace holds, how much it stores and whether it is used. The worker calculates it ahead, so that reading
-- counts nothing. Nobody may learn from it what a single person does: a number about people is kept only when at least
-- three of them are behind it, rounded, and calculated again only after a week, so that no two answers show what
-- somebody did in between. What is too little is not kept at all, and looks like nothing.

CREATE TABLE app.workspace_usage (
  workspace_id      uuid        PRIMARY KEY REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Every hour: what belongs to the team.
  calculated_at     timestamptz NOT NULL,
  members           integer     NOT NULL,
  guests            integer     NOT NULL,
  projects          integer     NOT NULL,
  archived_projects integer     NOT NULL,
  pages             integer     NOT NULL,
  -- The sum of app.workspace_usage_place.
  places_bytes      bigint      NOT NULL,
  trash_bytes       bigint      NOT NULL,
  -- Of the team, but of no place.
  other_bytes       bigint      NOT NULL,
  -- Every week: what tells of people.
  weekly_at         timestamptz NOT NULL,
  -- The first and the last day of the activity in UTC.
  first_day         date        NOT NULL,
  last_day          date        NOT NULL,
  personal_bytes    bigint      CHECK (personal_bytes > 0 AND personal_bytes % 104857600 = 0),
  agents            integer     CHECK (agents > 0 AND agents % 5 = 0),
  active_members    integer     CHECK (active_members > 0 AND active_members % 5 = 0),
  completed_tasks   integer     CHECK (completed_tasks > 0 AND completed_tasks % 5 = 0),
  edited_pages      integer     CHECK (edited_pages > 0 AND edited_pages % 5 = 0),
  -- Percent.
  agent_share       integer     CHECK (agent_share BETWEEN 0 AND 100 AND agent_share % 10 = 0),
  -- Always the sum of what is shown: it must not tell of a part that is left out.
  total_bytes       bigint      GENERATED ALWAYS AS
                                  (places_bytes + trash_bytes + other_bytes + COALESCE(personal_bytes, 0)) STORED,
  CHECK (active_members IS NOT NULL OR num_nonnulls(completed_tasks, edited_pages, agent_share) = 0)
);

-- Only places of the team that hold something and are not in the trash.
CREATE TABLE app.workspace_usage_place (
  place_id     uuid   PRIMARY KEY REFERENCES app.place (id) ON DELETE CASCADE,
  workspace_id uuid   NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  bytes        bigint NOT NULL CHECK (bytes > 0)
);
CREATE INDEX workspace_usage_place_workspace_id_idx ON app.workspace_usage_place (workspace_id);

-- No policy: app.read_workspace_usage decides what somebody sees.
REVOKE ALL ON app.workspace_usage, app.workspace_usage_place FROM buketz_app;
ALTER TABLE app.workspace_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.workspace_usage_place ENABLE ROW LEVEL SECURITY;

-- Every stored file and image of the workspace once. area_id: the personal area it is in, itself or through a project
-- or base there. Left out: images of link previews, of which nobody knows whether they come from a personal area,
-- uploads that have not arrived yet and contents that wait for their removal, which have no size and no workspace.
CREATE FUNCTION app.stored_bytes(ws uuid)
  RETURNS TABLE (place_id uuid, area_id uuid, in_trash boolean, bytes bigint)
  LANGUAGE sql STABLE
AS $$
  SELECT s.place_id, COALESCE(pl.personal_id, pl.area_id), s.deleted OR x.place_id IS NOT NULL, s.bytes
    FROM (
      SELECT f.place_id, f.deleted_at IS NOT NULL AS deleted, v.size AS bytes
        FROM app.file f JOIN app.file_version v ON v.file_id = f.id
       WHERE f.workspace_id = ws
      UNION ALL
      -- An import hands its contents over to files under the same key.
      SELECT i.place_id, false, c.size
        FROM app.page_import_content c JOIN app.page_import i ON i.id = c.import_id
       WHERE c.workspace_id = ws
         AND NOT EXISTS (SELECT 1 FROM app.file_version v WHERE v.storage_key = c.storage_key)
      UNION ALL
      SELECT i.base_id, false, c.size
        FROM app.base_import_content c JOIN app.base_import i ON i.id = c.import_id
       WHERE c.workspace_id = ws
      UNION ALL
      SELECT COALESCE(s.project_id, s.teamspace_id, s.base_id, g.place_id, b.place_id),
             COALESCE(g.deleted_at, b.deleted_at) IS NOT NULL, m.size
        FROM app.symbol s JOIN app.symbol_image m ON m.symbol_id = s.id AND m.content IS NOT NULL
        LEFT JOIN app.page g ON g.id = s.page_id
        LEFT JOIN app.board b ON b.id = s.board_id
       WHERE s.workspace_id = ws
    ) s
    LEFT JOIN app.place pl ON pl.id = s.place_id
    LEFT JOIN app.trashed_place x ON x.place_id = s.place_id
$$;

-- What accounts did in places of the team, from the histories that exist anyway: no rule, nothing that a personal area
-- alone knew at that time, and nothing about boards and files, whose history does not tell where they were. Members
-- who have left count, so that nobody shapes the numbers by removing one. Internal: names accounts.
CREATE FUNCTION app.team_work(ws uuid, since timestamptz, until timestamptz)
  RETURNS TABLE (kind text, object_id uuid, at timestamptz, account_id uuid, by_agent boolean, completes boolean)
  LANGUAGE sql STABLE
AS $$
  WITH team AS (
    SELECT pl.id FROM app.place pl WHERE pl.workspace_id = ws AND pl.kind <> 'personal' AND pl.area_id IS NULL)
  SELECT 'task', e.task_id, e.at, e.account_id, e.by_agent, e.completes
    FROM (
      SELECT h.task_id, h.created_at AS at, h.created_by AS account_id,
             num_nonnulls(h.token_name, h.created_by_token) > 0 AS by_agent,
             h.field = 'status' AND h.new_value #>> '{}' IN (
               SELECT s.id::text FROM app.task_status s WHERE s.workspace_id = ws AND s.category = 'done') AS completes
        FROM app.task_history h
       WHERE h.workspace_id = ws AND h.created_at >= since AND h.created_at < until
         AND h.created_by IS NOT NULL AND h.automation_id IS NULL
         AND (h.project_id IS NULL OR h.project_id IN (SELECT t.id FROM team t))
      UNION ALL
      SELECT c.task_id, c.created_at, c.created_by, num_nonnulls(c.token_name, c.created_by_token) > 0, false
        FROM app.task_comment c
       WHERE c.workspace_id = ws AND c.created_at >= since AND c.created_at < until
         AND c.created_by IS NOT NULL AND c.imported_author IS NULL) e
   -- Where a task was created stands in no history, only the projects it entered and left later.
   WHERE EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = e.task_id AND tp.created_at <= e.at AND tp.project_id IN (SELECT t.id FROM team t))
      OR EXISTS (
           SELECT 1 FROM app.task_history l
            WHERE l.task_id = e.task_id AND l.field = 'projects' AND l.project_id IS NULL
              AND l.old_value IS NOT NULL AND l.created_at >= e.at
              AND NOT EXISTS (
                SELECT 1 FROM app.task_history n
                 WHERE n.task_id = l.task_id AND n.field = 'projects' AND n.new_value = l.old_value
                   AND n.created_at > e.at AND n.seq < l.seq))
  UNION ALL
  SELECT 'page', e.page_id, e.at, e.account_id, e.by_agent, false
    FROM (
      SELECT v.page_id, v.created_at AS at, v.created_by AS account_id, v.created_by_token IS NOT NULL AS by_agent
        FROM app.page_version v WHERE v.workspace_id = ws AND v.reason = 'change'
      UNION ALL
      SELECT v.page_id, COALESCE(a.last_change_at, v.created_at), a.account_id,
             num_nonnulls(a.token_name, a.token_id) > 0
        FROM app.page_version v JOIN app.page_version_actor a ON a.page_id = v.page_id AND a.number = v.number
       WHERE v.workspace_id = ws) e
    JOIN app.page g ON g.id = e.page_id
    LEFT JOIN LATERAL (
      SELECT x.page_id, x.place_id FROM app.page_departure x
       WHERE x.page_id = e.page_id AND x.left_at > e.at ORDER BY x.left_at LIMIT 1) d ON true
   WHERE e.at >= since AND e.at < until AND e.account_id IS NOT NULL
     -- Null for a place that does not exist any more.
     AND CASE WHEN d.page_id IS NULL THEN g.place_id ELSE d.place_id END IN (SELECT t.id FROM team t)
  UNION ALL
  SELECT 'table', COALESCE(l.table_id, l.base_id), l.created_at, l.created_by,
         num_nonnulls(l.token_name, l.created_by_token) > 0, false
    FROM app.base_history_line l
   WHERE l.workspace_id = ws AND l.created_at >= since AND l.created_at < until
     AND l.created_by IS NOT NULL AND l.automation_id IS NULL AND l.base_id IN (SELECT t.id FROM team t)
  UNION ALL
  SELECT 'entry', c.entry_id, c.created_at, c.created_by, num_nonnulls(c.token_name, c.created_by_token) > 0, false
    FROM app.base_comment c
   WHERE c.workspace_id = ws AND c.created_at >= since AND c.created_at < until
     AND c.created_by IS NOT NULL AND c.base_id IN (SELECT t.id FROM team t)
$$;

-- What may be kept of a number about people: null below three of them, else a multiple of step and never nothing.
CREATE FUNCTION app.told_number(number numeric, people bigint, step bigint) RETURNS bigint
  LANGUAGE sql IMMUTABLE
AS $$ SELECT CASE WHEN people >= 3 THEN GREATEST(round(number / step), 1)::bigint * step END $$;

REVOKE EXECUTE ON FUNCTION app.stored_bytes(uuid), app.team_work(uuid, timestamptz, timestamptz),
  app.told_number(numeric, bigint, bigint) FROM PUBLIC;

-- Those the worker calculates next, the oldest first.
CREATE FUNCTION app.workspaces_with_usage_due() RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  RETURN QUERY
    SELECT w.id FROM app.workspace w LEFT JOIN app.workspace_usage u ON u.workspace_id = w.id
     WHERE u.workspace_id IS NULL OR u.calculated_at <= now() - interval '1 hour'
     ORDER BY u.calculated_at NULLS FIRST, w.id;
END;
$$;

-- Does nothing before its time, so that no call makes the numbers follow what somebody has just done.
CREATE FUNCTION app.refresh_workspace_usage(ws uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  today CONSTANT date := (now() AT TIME ZONE 'UTC')::date;
  told app.workspace_usage;
  places uuid[];
  sizes bigint[];
BEGIN
  PERFORM app.only_for_worker();
  -- Another worker is at it.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('workspace-usage:' || ws::text, 0)) THEN
    RETURN;
  END IF;
  SELECT * INTO told FROM app.workspace_usage u WHERE u.workspace_id = ws;
  IF told.calculated_at > now() - interval '1 hour' THEN
    RETURN;
  END IF;

  told.workspace_id := ws;
  told.calculated_at := now();
  SELECT count(*) FILTER (WHERE r.key IS DISTINCT FROM 'guest'), count(*) FILTER (WHERE r.key = 'guest')
    INTO told.members, told.guests
    FROM app.workspace_member m LEFT JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL
   WHERE m.workspace_id = ws;
  SELECT count(*) FILTER (WHERE p.archived_at IS NULL), count(p.archived_at)
    INTO told.projects, told.archived_projects
    FROM app.project p JOIN app.place pl ON pl.id = p.id
   WHERE p.workspace_id = ws AND pl.area_id IS NULL AND NOT app.is_place_trashed(p.id);
  told.pages := (
    SELECT count(*) FROM app.page g JOIN app.place pl ON pl.id = g.place_id
     WHERE g.workspace_id = ws AND g.deleted_at IS NULL AND pl.kind = 'teamspace' AND NOT app.is_place_trashed(pl.id));

  WITH team AS MATERIALIZED (
    SELECT s.place_id, s.in_trash, sum(s.bytes)::bigint AS bytes FROM app.stored_bytes(ws) s
     WHERE s.area_id IS NULL AND s.bytes > 0 GROUP BY 1, 2)
  SELECT array_agg(t.place_id ORDER BY t.place_id) FILTER (WHERE t.place_id IS NOT NULL AND NOT t.in_trash),
         array_agg(t.bytes ORDER BY t.place_id) FILTER (WHERE t.place_id IS NOT NULL AND NOT t.in_trash),
         COALESCE(sum(t.bytes) FILTER (WHERE t.place_id IS NOT NULL AND t.in_trash), 0),
         COALESCE(sum(t.bytes) FILTER (WHERE t.place_id IS NULL), 0)
    INTO places, sizes, told.trash_bytes, told.other_bytes
    FROM team t;

  IF told.weekly_at IS NULL OR told.weekly_at <= now() - interval '7 days' THEN
    told.weekly_at := now();
    told.first_day := today - 30;
    told.last_day := today - 1;
    -- People are the owners of the areas, also former ones, whoever has put a file there.
    told.personal_bytes := (
      SELECT app.told_number(sum(p.bytes), count(DISTINCT p.account_id), 104857600)
        FROM (SELECT COALESCE(pe.owner_id, d.member_id) AS account_id, s.bytes
                FROM app.stored_bytes(ws) s
                JOIN app.personal pe ON pe.id = s.area_id
                LEFT JOIN app.personal_departure d ON d.area_id = pe.id
              UNION ALL
              SELECT e.account_id, e.size FROM app.personal_export e WHERE e.workspace_id = ws) p
       WHERE p.bytes > 0);
    told.agents := (
      SELECT app.told_number(count(*), count(DISTINCT t.user_id), 5)
        FROM app.api_token t
        JOIN app.workspace_member m ON m.workspace_id = ws AND m.user_id = t.user_id
        JOIN app.auth_user a ON a.id = t.user_id AND a.locked_at IS NULL
       WHERE t.revoked_at IS NULL
         AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR EXISTS (
           SELECT 1 FROM app.place pl
            WHERE pl.id = ANY (t.project_ids) AND pl.workspace_id = ws
              AND NOT app.is_private_place(pl.id) AND NOT app.is_place_trashed(pl.id))));
    WITH work AS MATERIALIZED (
      SELECT DISTINCT w.kind, w.object_id, (w.at AT TIME ZONE 'UTC')::date AS day, w.account_id, w.by_agent, w.completes
        FROM app.team_work(ws, told.first_day::timestamp AT TIME ZONE 'UTC', today::timestamp AT TIME ZONE 'UTC') w
    ), active AS (
      SELECT app.told_number(count(DISTINCT w.account_id), count(DISTINCT w.account_id), 5) AS members FROM work w
    ), completed AS (
      -- Those that are still done.
      SELECT app.told_number(count(DISTINCT w.object_id), count(DISTINCT w.account_id), 5) AS tasks
        FROM work w JOIN app.task t ON t.id = w.object_id
        JOIN app.task_status s ON s.id = t.status_id AND s.category = 'done'
       WHERE w.completes
    ), edited AS (
      SELECT app.told_number(count(DISTINCT w.object_id), count(DISTINCT w.account_id), 5) AS pages
        FROM work w WHERE w.kind = 'page'
    ), shared AS (
      -- An object that somebody changed on a day counts once, however often they did.
      SELECT CASE WHEN count(DISTINCT c.account_id) FILTER (WHERE c.by_agent) >= 3
                   AND count(DISTINCT c.account_id) FILTER (WHERE NOT c.by_agent) >= 3
                  THEN round(count(*) FILTER (WHERE c.by_agent) * 10.0 / count(*)) * 10 END AS percent
        FROM (SELECT DISTINCT w.kind, w.object_id, w.day, w.account_id, w.by_agent FROM work w) c)
    SELECT a.members, c.tasks, e.pages, s.percent
      INTO told.active_members, told.completed_tasks, told.edited_pages, told.agent_share
      FROM active a, completed c, edited e, shared s;
  END IF;

  -- Only now, so that nobody waits for the counting. From the outside in: the rows here go with their place and their
  -- workspace, and whoever deletes one of these holds it first.
  PERFORM 1 FROM app.workspace w WHERE w.id = ws FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM app.lock_places(places);
  DELETE FROM app.workspace_usage_place u WHERE u.workspace_id = ws;
  WITH added AS (
    INSERT INTO app.workspace_usage_place (place_id, workspace_id, bytes)
      SELECT pl.id, ws, n.bytes FROM unnest(places, sizes) AS n (id, bytes) JOIN app.place pl ON pl.id = n.id
      RETURNING bytes)
  SELECT COALESCE(sum(a.bytes), 0) INTO told.places_bytes FROM added a;
  INSERT INTO app.workspace_usage AS u (
      workspace_id, calculated_at, members, guests, projects, archived_projects, pages, places_bytes, trash_bytes,
      other_bytes, weekly_at, first_day, last_day, personal_bytes, agents, active_members, completed_tasks,
      edited_pages, agent_share)
    VALUES (
      told.workspace_id, told.calculated_at, told.members, told.guests, told.projects, told.archived_projects,
      told.pages, told.places_bytes, told.trash_bytes, told.other_bytes, told.weekly_at, told.first_day,
      told.last_day, told.personal_bytes, told.agents, told.active_members, told.completed_tasks,
      told.edited_pages, told.agent_share)
    ON CONFLICT (workspace_id) DO UPDATE SET
      calculated_at = excluded.calculated_at, members = excluded.members, guests = excluded.guests,
      projects = excluded.projects, archived_projects = excluded.archived_projects, pages = excluded.pages,
      places_bytes = excluded.places_bytes, trash_bytes = excluded.trash_bytes, other_bytes = excluded.other_bytes,
      weekly_at = excluded.weekly_at, first_day = excluded.first_day, last_day = excluded.last_day,
      personal_bytes = excluded.personal_bytes, agents = excluded.agents, active_members = excluded.active_members,
      completed_tasks = excluded.completed_tasks, edited_pages = excluded.edited_pages,
      agent_share = excluded.agent_share;
END;
$$;

-- For whoever may see the usage and has a second factor. Null before the first calculation. Which places it names
-- follows the rights of now, not those of the calculation: what the account does not see is one sum without a number
-- of places, and what has been deleted since then counts for the trash.
CREATE FUNCTION app.read_workspace_usage(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  u app.workspace_usage;
  seen jsonb;
  seen_bytes bigint;
  deleted_bytes bigint;
BEGIN
  IF NOT app.has_workspace_permission(ws, 'usage.view')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user a JOIN app.auth_two_factor f ON f.user_id = a.id
                     WHERE a.id = app.acting_account()
                       AND a.locked_at IS NULL AND a.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'may not see the usage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO u FROM app.workspace_usage x WHERE x.workspace_id = ws;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.place_id, 'bytes', p.bytes)) FILTER (WHERE v.id IS NOT NULL), '[]'),
         COALESCE(sum(p.bytes) FILTER (WHERE v.id IS NOT NULL), 0),
         COALESCE(sum(p.bytes) FILTER (WHERE x.place_id IS NOT NULL), 0)
    INTO seen, seen_bytes, deleted_bytes
    FROM app.workspace_usage_place p
    LEFT JOIN app.places_with_permission('project.view') v (id) ON v.id = p.place_id
    LEFT JOIN app.trashed_place x ON x.place_id = p.place_id
   WHERE p.workspace_id = ws;
  RETURN jsonb_build_object(
    'calculatedAt', to_char(u.calculated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'counts', jsonb_build_object(
      'members', u.members, 'guests', u.guests, 'projects', u.projects, 'archivedProjects', u.archived_projects,
      'pages', u.pages),
    'storage', jsonb_build_object(
      'totalBytes', u.total_bytes, 'places', seen,
      'hiddenPlacesBytes', u.places_bytes - seen_bytes - deleted_bytes,
      'trashBytes', u.trash_bytes + deleted_bytes, 'otherBytes', u.other_bytes, 'personalBytes', u.personal_bytes),
    'activity', jsonb_build_object(
      'calculatedAt', to_char(u.weekly_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'from', u.first_day, 'to', u.last_day, 'activeMembers', u.active_members, 'completedTasks', u.completed_tasks,
      'editedPages', u.edited_pages, 'agentShare', u.agent_share, 'agents', u.agents));
END;
$$;

REVOKE EXECUTE ON FUNCTION app.workspaces_with_usage_due(), app.refresh_workspace_usage(uuid),
  app.read_workspace_usage(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.workspaces_with_usage_due(), app.refresh_workspace_usage(uuid),
  app.read_workspace_usage(uuid) TO buketz_app;

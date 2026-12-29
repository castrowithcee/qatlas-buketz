-- Where an agent of a workspace shows: it is told apart from people wherever it acts, the overview of access and the
-- usage count it apart, those who manage it write its instructions, and they learn which agents of members work here.

-- As before (V202612230057).
CREATE OR REPLACE FUNCTION app.webhook_payload(
  id uuid, event text, happened timestamptz, project uuid, task uuid, actor uuid, token_name text, more jsonb
) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'version', 1,
    'id', id,
    'type', event,
    'timestamp', to_char(happened AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'data', jsonb_build_object(
      'project', (SELECT jsonb_build_object('id', p.id, 'name', p.name) FROM app.project p WHERE p.id = project),
      'task', (SELECT jsonb_build_object(
                        'id', t.id, 'title', t.title,
                        'status', jsonb_build_object('id', s.id, 'name', s.name, 'category', s.category))
                 FROM app.task t JOIN app.task_status s ON s.id = t.status_id WHERE t.id = task),
      'actor', jsonb_build_object(
        'type', CASE WHEN token_name IS NULL THEN 'account' ELSE 'agent' END,
        'tokenName', token_name,
        'account', (SELECT jsonb_build_object('id', u.id, 'name', u.name)
                             || CASE WHEN u.is_agent THEN '{"workspaceAgent": true}'::jsonb ELSE '{}' END
                      FROM app.auth_user u WHERE u.id = actor))
    ) || more)
$$;

-- As before (V202612242005).
CREATE OR REPLACE FUNCTION app.base_webhook_payload(
  id uuid, event text, happened timestamptz, base uuid, t uuid, entry uuid, actor uuid, token_name text, more jsonb
) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'version', 1,
    'id', id,
    'type', event,
    'timestamp', to_char(happened AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'data', jsonb_build_object(
      'base', (SELECT jsonb_build_object('id', b.id, 'name', b.name) FROM app.base b WHERE b.id = base),
      'table', (SELECT jsonb_build_object('id', x.id, 'name', x.name) FROM app.base_table_with_trash x WHERE x.id = t),
      'entry', (SELECT jsonb_build_object('id', e.id, 'name', (
                         SELECT app.base_entry_name(f.id, f.type, e.doc, f.conversion_id, e.converted) #>> '{}'
                           FROM app.base_field f
                          WHERE f.table_id = e.table_id ORDER BY f.position, f.id LIMIT 1))
                  FROM app.base_entry_with_trash e WHERE e.id = entry),
      'actor', jsonb_build_object(
        'type', CASE WHEN token_name IS NULL THEN 'account' ELSE 'agent' END,
        'tokenName', token_name,
        'account', (SELECT jsonb_build_object('id', u.id, 'name', u.name)
                             || CASE WHEN u.is_agent THEN '{"workspaceAgent": true}'::jsonb ELSE '{}' END
                      FROM app.auth_user u WHERE u.id = actor))
    ) || more)
$$;

-- As before (V202612291155).
CREATE OR REPLACE FUNCTION app.shown_agent(of_agent uuid, t uuid) RETURNS json
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT json_strip_nulls(json_build_object('id', a.id, 'name', a.name,
           'account', json_build_object('id', u.id, 'name', u.name),
           'workspace', CASE WHEN a.workspace_id IS NOT NULL THEN true END))
    FROM app.agent a JOIN app.auth_user u ON u.id = a.user_id
   WHERE a.id = of_agent
     AND (EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.agent_id = of_agent)
            AND (app.has_task_permission(t, 'project.view') OR app.has_task_trash_permission(t))
       OR app.has_task_permission(t, 'project.history')
            AND EXISTS (SELECT 1 FROM app.task_history h
                         WHERE h.task_id = t AND h.field = 'agent'
                           AND to_jsonb(of_agent) IN (h.old_value, h.new_value)))
$$;

-- ------------------------------------------------------------------------------------- instructions

-- Those of an agent of a workspace are written and read by whoever manages it, too: its account signs in nowhere.

-- As before (V202612291132).
CREATE OR REPLACE FUNCTION app.may_change_instructions(ws uuid, project uuid, agent uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND CASE
    WHEN agent IS NOT NULL THEN EXISTS (
      SELECT 1 FROM app.agent a WHERE a.id = agent AND a.deleted_at IS NULL
         AND (a.user_id = app.acting_account() OR a.workspace_id IS NOT NULL AND app.may_manage_agents(a.workspace_id)))
    WHEN project IS NOT NULL THEN app.has_place_permission(project, 'project.manage')
    ELSE app.has_workspace_permission(ws, 'workspace_settings.manage') AND EXISTS (
      SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
       WHERE u.id = app.acting_account() AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) END
$$;

ALTER POLICY instructions_select ON app.instructions
  USING (
    project_id IN (SELECT app.places_with_permission('project.view'))
    OR project_id IS NULL AND workspace_id IS NOT NULL AND app.is_workspace_member(workspace_id)
    OR agent_id IN (SELECT a.id FROM app.agent a
                     WHERE a.user_id = app.acting_account()
                       AND (app.acting_token() IS NULL
                         OR a.id = (SELECT t.agent_id FROM app.api_token t WHERE t.id = app.acting_token()))
                        OR a.user_id IN (SELECT app.managed_agent_accounts()))
  );
ALTER POLICY instructions_version_select ON app.instructions_version
  USING (
    instructions_id IN (SELECT app.places_with_permission('project.history'))
    OR app.acting_token() IS NULL AND (
      instructions_id IN (SELECT a.id FROM app.agent a
                           WHERE a.user_id = app.acting_account()
                              OR a.user_id IN (SELECT app.managed_agent_accounts()))
      OR app.has_workspace_permission(instructions_id, 'workspace_settings.manage'))
  );

-- ------------------------------------------------------------------------------------- overview of access

-- Agents of the workspace follow the members, marked and counted apart. Guests and invitations are people alone.

-- As before (V202612270342).
CREATE OR REPLACE FUNCTION app.read_access_people(
  ws uuid, only_external boolean, only_account uuid, wanted text,
  page_size integer, after_rank integer, after_name text, after_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seen uuid[] := app.reviewed_places(ws);
  guests uuid[] := ARRAY(SELECT app.external_accounts(ws));
  by_person boolean := app.acting_token() IS NULL;
BEGIN
  RETURN (
    WITH found AS MATERIALIZED (
      SELECT CASE WHEN a.is_agent THEN 2 ELSE 0 END AS rank, lower(a.name) AS sort_name, a.id AS entry_id
        FROM app.workspace_member m JOIN app.auth_user a ON a.id = m.user_id
       WHERE m.workspace_id = ws AND (only_account IS NULL OR a.id = only_account)
         AND (NOT only_external OR a.id = ANY (guests))
         AND (wanted IS NULL OR strpos(lower(a.name), lower(wanted)) > 0
           OR (by_person AND NOT a.is_agent AND strpos(a.email, lower(wanted)) > 0))
      UNION ALL
      SELECT 1, CASE WHEN by_person THEN i.email ELSE lower(COALESCE(i.name, '')) END, i.id
        FROM app.invitation i
       WHERE only_external AND i.id = ANY (ARRAY(SELECT app.open_invitations(ws)))
         AND (wanted IS NULL OR strpos(lower(i.name), lower(wanted)) > 0
           OR (by_person AND strpos(i.email, lower(wanted)) > 0))
    ), listed AS MATERIALIZED (
      SELECT f.* FROM found f
       WHERE after_id IS NULL OR (f.rank, f.sort_name, f.entry_id) > (after_rank, after_name, after_id)
       ORDER BY f.rank, f.sort_name, f.entry_id
       LIMIT page_size
    ), entry AS (
      SELECT l.*, jsonb_build_object(
               'kind', 'account', 'id', a.id, 'name', a.name, 'agent', a.is_agent,
               'email', CASE WHEN by_person AND NOT a.is_agent THEN a.email END,
               'role', CASE WHEN a.is_agent THEN '' ELSE r.name END, 'external', a.id = ANY (guests),
               'locked', a.locked_at IS NOT NULL,
               'groups', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name)
                                                    ORDER BY lower(g.name), g.id), '[]')
                            FROM app.account_group_member gm JOIN app.account_group g ON g.id = gm.group_id
                           WHERE gm.user_id = a.id AND gm.workspace_id = ws),
               'placeCount', COALESCE(c.place_count, 0), 'appCount', COALESCE(c.app_count, 0),
               'pageCount', COALESCE(c.page_count, 0)) AS item
        FROM listed l
        JOIN app.auth_user a ON a.id = l.entry_id
        JOIN app.workspace_member m ON m.workspace_id = ws AND m.user_id = a.id
        JOIN app.role r ON r.id = m.role_id
        LEFT JOIN app.access_counts(ARRAY(SELECT x.entry_id FROM listed x WHERE x.rank <> 1), seen) c
          ON c.user_id = a.id
       WHERE l.rank <> 1
      UNION ALL
      SELECT l.*, jsonb_build_object(
               'kind', 'invitation', 'id', i.id, 'name', i.name, 'email', CASE WHEN by_person THEN i.email END,
               'role', r.name, 'expiresAt', i.expires_at)
        FROM listed l
        JOIN app.invitation i ON i.id = l.entry_id
        LEFT JOIN app.role r ON r.id = i.role_id
       WHERE l.rank = 1
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM found f WHERE f.rank = 0),
      'invitations', (SELECT count(*) FROM found f WHERE f.rank = 1),
      'agents', (SELECT count(*) FROM found f WHERE f.rank = 2),
      'hidesPlaces', app.hidden_place_count(ws, seen) > 0,
      'items', COALESCE(jsonb_agg(
        e.item || jsonb_build_object('sort', jsonb_build_object('rank', e.rank, 'name', e.sort_name, 'id', e.entry_id))
        ORDER BY e.rank, e.sort_name, e.entry_id), '[]'))
      FROM entry e);
END;
$$;

-- As before (V202612270342).
CREATE OR REPLACE FUNCTION app.read_access_places(
  ws uuid, only_object uuid, wanted text,
  page_size integer, after_rank integer, after_name text, after_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seen uuid[] := app.reviewed_places(ws);
  guests uuid[] := ARRAY(SELECT app.external_accounts(ws));
  managed uuid[] := CASE WHEN app.acting_token() IS NULL
                      THEN ARRAY(SELECT app.places_with_permission('project.manage')) ELSE '{}' END;
BEGIN
  RETURN (
    WITH published AS MATERIALIZED (
      SELECT COALESCE(s.teamspace_id, l.id) AS object_id
        FROM app.public_links(ws) l LEFT JOIN app.public_share s ON l.kind = 'teamspace' AND s.id = l.id
       WHERE l.kind IN ('teamspace', 'app')
    ), found AS MATERIALIZED (
      SELECT o.*, lower(o.name) AS sort_name
        FROM (SELECT array_position(ARRAY['project', 'teamspace', 'base'], n.kind) AS rank,
                     n.kind, n.place_id AS object_id, n.name, n.archived, n.place_id
                FROM app.place_names(seen) n
              UNION ALL
              SELECT 4, 'app', a.id, a.name, false, a.base_id
                FROM app.base_app a
               WHERE a.id = ANY (ARRAY(SELECT app.open_apps(seen)))
                 AND (EXISTS (SELECT 1 FROM app.base_app_access g WHERE g.app_id = a.id AND g.invitation_id IS NULL)
                   OR a.id IN (SELECT u.object_id FROM published u))) o
       WHERE (only_object IS NULL OR o.object_id = only_object)
         AND (wanted IS NULL OR strpos(lower(o.name), lower(wanted)) > 0)
    ), listed AS MATERIALIZED (
      SELECT f.* FROM found f
       WHERE after_id IS NULL OR (f.rank, f.sort_name, f.object_id) > (after_rank, after_name, after_id)
       ORDER BY f.rank, f.sort_name, f.object_id
       LIMIT page_size
    ), counted AS (
      SELECT w.object_id, count(DISTINCT w.user_id) FILTER (WHERE NOT app.is_agent_account(w.user_id)) AS people,
             count(DISTINCT w.user_id) FILTER (WHERE app.is_agent_account(w.user_id)) AS agents,
             count(DISTINCT w.user_id) FILTER (WHERE w.user_id = ANY (guests)) AS guest_count
        FROM app.access_ways(
               ARRAY(SELECT m.user_id FROM app.workspace_member m WHERE m.workspace_id = ws),
               ARRAY(SELECT x.place_id FROM listed x)) w
       GROUP BY w.object_id
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM found),
      'hiddenPlaces', app.hidden_place_count(ws, seen),
      'items', COALESCE(jsonb_agg(jsonb_build_object(
        'kind', l.kind, 'id', l.object_id, 'name', l.name, 'archived', l.archived,
        'base', CASE WHEN l.kind = 'app' THEN jsonb_build_object('id', b.id, 'name', b.name) END,
        'personCount', COALESCE(c.people, 0), 'guestCount', COALESCE(c.guest_count, 0), 'agentCount', COALESCE(c.agents, 0),
        'public', l.object_id IN (SELECT u.object_id FROM published u),
        'canManage', l.place_id = ANY (managed),
        'sort', jsonb_build_object('rank', l.rank, 'name', l.sort_name, 'id', l.object_id))
        ORDER BY l.rank, l.sort_name, l.object_id), '[]'))
      FROM listed l
      LEFT JOIN counted c ON c.object_id = l.object_id
      LEFT JOIN app.base b ON l.kind = 'app' AND b.id = l.place_id);
END;
$$;

-- As before (V202612270342).
CREATE OR REPLACE FUNCTION app.read_access_to_place(
  ws uuid, of_object uuid, page_size integer, after_rank integer, after_name text, after_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  guests uuid[] := ARRAY(SELECT app.external_accounts(ws));
  -- Nothing for a place that the account does not see.
  there uuid[] := ARRAY(
    SELECT s.id FROM unnest(app.reviewed_places(ws)) s (id)
     WHERE s.id = of_object OR s.id = (SELECT a.base_id FROM app.base_app a WHERE a.id = of_object));
BEGIN
  RETURN (
    WITH named AS (
      SELECT CASE WHEN a.is_agent THEN 1000 ELSE 0 END - e.strength AS rank, lower(a.name) AS sort_name, a.id AS account_id,
             jsonb_build_object(
               'id', a.id, 'name', a.name, 'agent', a.is_agent, 'external', a.id = ANY (guests),
               'locked', a.locked_at IS NOT NULL, 'role', e.role, 'via', e.via, 'besides', e.besides) AS item
        FROM app.access_entries(
               ARRAY(SELECT m.user_id FROM app.workspace_member m WHERE m.workspace_id = ws), there) e
        JOIN app.auth_user a ON a.id = e.user_id
       WHERE e.object_id = of_object
    ), listed AS (
      SELECT x.* FROM named x
       WHERE after_id IS NULL OR (x.rank, x.sort_name, x.account_id) > (after_rank, after_name, after_id)
       ORDER BY x.rank, x.sort_name, x.account_id
       LIMIT page_size
    )
    SELECT jsonb_build_object(
      'groups', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'id', g.id, 'name', g.name, 'role', x.role, 'responsible', x.responsible,
                 'memberCount', (SELECT count(*) FROM app.account_group_member gm WHERE gm.group_id = g.id))
                 ORDER BY lower(g.name), g.id), '[]')
          FROM (SELECT pg.group_id, r.name AS role, pg.responsible
                  FROM app.place_group pg JOIN app.role r ON r.id = pg.role_id
                 WHERE pg.place_id = of_object AND pg.place_id = ANY (there)
                UNION ALL
                SELECT aa.group_id, aa.level, false FROM app.base_app_access aa
                 WHERE aa.app_id = of_object AND aa.group_id IS NOT NULL
                   AND aa.app_id = ANY (ARRAY(SELECT app.open_apps(there)))) x
          JOIN app.account_group g ON g.id = x.group_id),
      'items', COALESCE(jsonb_agg(
        l.item || jsonb_build_object('sort', jsonb_build_object('rank', l.rank, 'name', l.sort_name, 'id', l.account_id))
        ORDER BY l.rank, l.sort_name, l.account_id), '[]'))
      FROM listed l);
END;
$$;

-- ------------------------------------------------------------------------------------- usage

-- Members, guests and those who were active are people. The tokens of agents of the workspace count as agents.

-- As before (V202612291512).
CREATE OR REPLACE FUNCTION app.refresh_workspace_usage(ws uuid) RETURNS void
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
   WHERE m.workspace_id = ws AND NOT app.is_agent_account(m.user_id);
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
      SELECT app.told_number(count(DISTINCT t.agent_id), count(DISTINCT t.user_id) FILTER (WHERE NOT a.is_agent), 5)
        FROM app.api_token t
        JOIN app.workspace_member m ON m.workspace_id = ws AND m.user_id = t.user_id
        JOIN app.auth_user a ON a.id = t.user_id AND a.locked_at IS NULL
       WHERE app.token_is_live(t.revoked_at, t.expires_at)
         AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR EXISTS (
           SELECT 1 FROM app.place pl
            WHERE pl.id = ANY (t.project_ids) AND pl.workspace_id = ws
              AND NOT app.is_private_place(pl.id) AND NOT app.is_place_trashed(pl.id))));
    WITH work AS MATERIALIZED (
      SELECT DISTINCT w.kind, w.object_id, (w.at AT TIME ZONE 'UTC')::date AS day, w.account_id, w.by_agent, w.completes
        FROM app.team_work(ws, told.first_day::timestamp AT TIME ZONE 'UTC', today::timestamp AT TIME ZONE 'UTC') w
    ), active AS (
      SELECT app.told_number(count(DISTINCT w.account_id), count(DISTINCT w.account_id), 5) AS members FROM work w
         WHERE NOT app.is_agent_account(w.account_id)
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

-- As before (V202612241321).
CREATE OR REPLACE FUNCTION app.role_usage(ws uuid)
  RETURNS TABLE (role_id uuid, members integer, groups integer, invitations integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.id,
         (SELECT count(*)::integer FROM app.workspace_member m
           WHERE m.role_id = r.id AND m.workspace_id = ws AND NOT app.is_agent_account(m.user_id))
         + (SELECT count(*)::integer
              FROM app.place_member m JOIN app.place pl ON pl.id = m.place_id
             WHERE m.role_id = r.id AND m.workspace_id = ws AND pl.kind <> 'personal' AND pl.area_id IS NULL),
         (SELECT count(*)::integer FROM app.place_group g WHERE g.role_id = r.id AND g.workspace_id = ws),
         (SELECT count(*)::integer FROM app.invitation i
           WHERE i.role_id = r.id AND i.workspace_id = ws AND i.accepted_at IS NULL)
    FROM app.role r
   WHERE (r.workspace_id IS NULL OR r.workspace_id = ws) AND app.has_workspace_permission(ws, 'roles.manage')
$$;

-- ------------------------------------------------------------------------------------- agents of members

-- For whoever manages the agents of the workspace: which agents of its members can reach something here. Name and
-- person alone. Nothing of one whose tokens reach no place of the team here, and nothing of any other workspace.
CREATE FUNCTION app.member_agents(ws uuid)
  RETURNS TABLE (agent_id uuid, name text, account_id uuid, account_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.name, u.id, u.name
    FROM app.workspace_member m
    JOIN app.auth_user u ON u.id = m.user_id AND NOT u.is_agent AND u.locked_at IS NULL
    JOIN app.agent a ON a.user_id = u.id AND a.workspace_id IS NULL AND a.deleted_at IS NULL
   WHERE m.workspace_id = ws AND app.may_manage_agents(ws)
     AND EXISTS (
       SELECT 1 FROM app.api_token t
        WHERE t.agent_id = a.id AND app.token_is_live(t.revoked_at, t.expires_at)
          AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
             AND EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = m.role_id)
        OR t.agent_id = a.id AND app.token_is_live(t.revoked_at, t.expires_at) AND EXISTS (
          SELECT 1 FROM app.place pl
           WHERE pl.workspace_id = ws AND NOT app.is_private_place(pl.id) AND NOT app.is_place_trashed(pl.id)
             AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR pl.id = ANY (t.project_ids))
             AND app.account_has_place_permission(u.id, pl.id, 'project.view')))
$$;

-- ------------------------------------------------------------------------------------- export

-- The agents of the workspace for its export: those with a role in a place that the acting account sees, and all for
-- whoever manages them. Places and offers in other places are left out. Never a token and never the virtual address.
CREATE FUNCTION app.exported_agents(ws uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH seen AS MATERIALIZED (SELECT app.places_with_permission('project.view') AS id),
  held AS MATERIALIZED (
    SELECT pm.user_id, pm.place_id, pm.kind, r.name AS role
      FROM app.place_member pm JOIN app.place pl ON pl.id = pm.place_id JOIN app.role r ON r.id = pm.role_id
     WHERE pl.workspace_id = ws AND pm.place_id IN (SELECT id FROM seen) AND NOT app.is_place_trashed(pm.place_id))
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', a.id, 'name', a.name, 'description', a.description,
           'responsible', (SELECT jsonb_build_object('id', u.id, 'name', u.name) FROM app.auth_user u
                            WHERE u.id = a.responsible_id),
           'places', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', h.place_id, 'kind', h.kind, 'role', h.role)
                                                ORDER BY h.kind, h.place_id), '[]') FROM held h WHERE h.user_id = a.user_id),
           'offeredProjects', (SELECT COALESCE(jsonb_agg(o.project_id ORDER BY o.project_id), '[]')
                                 FROM app.project_agent o
                                WHERE o.agent_id = a.id AND o.project_id IN (SELECT h.place_id FROM held h)))
         ORDER BY lower(a.name), a.id), '[]')
    FROM app.agent a
   WHERE a.workspace_id = ws AND a.deleted_at IS NULL
     AND app.is_workspace_member(ws) AND app.token_covers_workspace(ws)
     AND (app.may_manage_agents(ws) OR EXISTS (SELECT 1 FROM held h WHERE h.user_id = a.user_id))
$$;

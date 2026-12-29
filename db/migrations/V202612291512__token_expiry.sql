-- A token may end by itself. From then on it is worth as little as a revoked one, but it can be extended: its account
-- gives it another date and its secret stays. Tokens from before have no end.

-- NULL: without an end.
ALTER TABLE app.api_token ADD COLUMN expires_at timestamptz;
GRANT UPDATE (expires_at) ON app.api_token TO buketz_app;

-- Whether a token is valid. Whatever wants to know this asks here. Only what also concerns one that can still be
-- extended asks for revoked_at alone: tests/integration/token-expiry.test.ts names each such place and its reason.
CREATE FUNCTION app.token_is_live(revoked_at timestamptz, expires_at timestamptz) RETURNS boolean
  LANGUAGE sql STABLE
AS $$ SELECT revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()) $$;

-- ------------------------------------------------------------------------------------- signing in

CREATE OR REPLACE FUNCTION app.find_api_token(hash text)
  RETURNS TABLE (user_id uuid, token_id uuid, read_only boolean, can_delete boolean, can_export boolean,
                 can_import boolean, request_limit integer, change_limit integer, concurrency_limit integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.user_id, t.id, t.read_only, t.can_delete, t.can_export, t.can_import,
         t.request_limit, t.change_limit, t.concurrency_limit
    FROM app.api_token t
    JOIN app.auth_user u ON u.id = t.user_id
   WHERE t.token_hash = hash AND app.token_is_live(t.revoked_at, t.expires_at) AND u.locked_at IS NULL
$$;

-- For the answer to whoever presents a token that is not found above. A revoked one stays unknown.
CREATE FUNCTION app.is_api_token_expired(hash text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.api_token t JOIN app.auth_user u ON u.id = t.user_id
     WHERE t.token_hash = hash AND t.revoked_at IS NULL AND t.expires_at <= now() AND u.locked_at IS NULL)
$$;

-- ------------------------------------------------------------------------------------- what a token reaches

-- All as before, for a valid token.

CREATE OR REPLACE FUNCTION app.acting_token_is_read_only() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND app.token_is_live(t.revoked_at, t.expires_at) AND NOT t.read_only
  )
$$;

CREATE OR REPLACE FUNCTION app.token_is_unscoped() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND app.token_is_live(t.revoked_at, t.expires_at) AND t.workspace_ids IS NULL
      AND t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage'
  )
$$;

CREATE OR REPLACE FUNCTION app.token_covers_workspace(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND app.token_is_live(t.revoked_at, t.expires_at)
      AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
  )
$$;

CREATE OR REPLACE FUNCTION app.token_reaches_workspace(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.token_covers_workspace(ws) OR EXISTS (
    SELECT 1
    FROM app.api_token t
    JOIN app.place pl ON pl.id = ANY (t.project_ids)
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND app.token_is_live(t.revoked_at, t.expires_at)
      AND pl.workspace_id = ws AND app.token_level(t, pl.kind) <> 'none'
  )
$$;

CREATE OR REPLACE FUNCTION app.acting_token_covers(p uuid, ws uuid, perm text) RETURNS SETOF boolean
  LANGUAGE sql STABLE ROWS 1
AS $$
  SELECT true FROM app.api_token t
   WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
     AND app.token_is_live(t.revoked_at, t.expires_at)
     AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR p = ANY (t.project_ids))
     AND EXISTS (
       SELECT 1 FROM app.place pl
        WHERE pl.id = p AND NOT (t.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL))
          AND CASE app.token_level(t, pl.kind) WHEN 'manage' THEN true WHEN 'none' THEN false
                ELSE app.token_level(t, pl.kind) = ANY (ARRAY(SELECT l.level FROM app.levels_allowing(perm) l (level)))
                  -- What a project keeps to its managers, its editors do not see either.
                  AND NOT (perm = 'project.history' AND EXISTS (
                    SELECT 1 FROM app.project x WHERE x.id = p AND x.history_access = 'managers')) END)
$$;

CREATE OR REPLACE FUNCTION app.token_covered_place(p uuid, lost_kind text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t LEFT JOIN app.place pl ON pl.id = p
     WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
       AND app.token_is_live(t.revoked_at, t.expires_at)
       AND (t.workspace_ids IS NULL OR pl.workspace_id = ANY (t.workspace_ids) OR p = ANY (t.project_ids))
       AND NOT (t.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL) IS TRUE)
       AND app.token_level(t, COALESCE(pl.kind, lost_kind)) <> 'none')
$$;

CREATE OR REPLACE FUNCTION app.token_leaves(ws uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
     WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
       AND app.token_is_live(t.revoked_at, t.expires_at)
       AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
       AND CASE perm
             WHEN 'projects.create' THEN app.token_level(t, 'project') = 'manage'
             WHEN 'teamspaces.create' THEN app.token_level(t, 'teamspace') = 'manage'
             WHEN 'bases.create' THEN app.token_level(t, 'base') = 'manage'
             WHEN 'personal.use' THEN app.token_level(t, 'personal') = 'manage'
             ELSE t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage' END)
$$;

CREATE OR REPLACE FUNCTION app.may_create_own(ws uuid, kind text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_member m
     WHERE m.workspace_id = ws AND m.user_id = app.acting_account() AND app.role_has_permission(m.role_id, 'personal.use'))
    AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws)
    AND (app.acting_token() IS NULL OR EXISTS (
      SELECT 1 FROM app.api_token t
       WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
         AND app.token_is_live(t.revoked_at, t.expires_at) AND NOT t.read_only AND NOT t.excludes_personal
         AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
         AND app.token_level(t, may_create_own.kind) = 'manage'
         AND CASE app.token_level(t, 'personal') WHEN 'manage' THEN true WHEN 'none' THEN false
               ELSE EXISTS (SELECT 1 FROM app.personal pe
                             WHERE pe.workspace_id = ws AND pe.owner_id = app.acting_account()) END))
$$;

CREATE OR REPLACE FUNCTION app.shared_pages(perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.page_id FROM app.account_shared_pages(app.acting_account(), perm) s
   WHERE (SELECT app.acting_token()) IS NULL
      OR EXISTS (
        SELECT 1 FROM app.api_token t JOIN app.place pl ON pl.id = s.place_id
         WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
           AND app.token_is_live(t.revoked_at, t.expires_at) AND NOT t.excludes_personal
           AND (t.workspace_ids IS NULL OR s.workspace_id = ANY (t.workspace_ids))
           AND (perm = 'project.view' OR NOT t.read_only)
           AND CASE app.token_level(t, pl.kind) WHEN 'manage' THEN true WHEN 'none' THEN false
                 ELSE app.token_level(t, pl.kind) = ANY (
                   ARRAY(SELECT l.level FROM app.levels_allowing(perm) l (level))) END)
$$;

CREATE OR REPLACE FUNCTION app.app_access(of_app uuid)
  RETURNS TABLE (app_id uuid, workspace_id uuid, base_id uuid, account_id uuid, level text, grants uuid[], manages boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.workspace_id, a.base_id, app.acting_account(),
         -- An archived or protected base and the area of an owner who may not use one right now leave only reading.
         CASE WHEN g.edits AND b.archived_at IS NULL AND app.base_refusal(b.id) IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM app.api_token t
                   WHERE t.id = app.acting_token() AND (t.read_only OR app.token_level(t, 'base') NOT IN ('edit', 'manage')))
                AND NOT EXISTS (
                  SELECT 1 FROM app.personal pe
                   WHERE pe.id = app.private_area(a.base_id) AND NOT EXISTS (
                     SELECT 1 FROM app.workspace_member wm
                      WHERE wm.workspace_id = pe.workspace_id AND wm.user_id = pe.owner_id
                        AND app.role_has_permission(wm.role_id, 'personal.use')))
              THEN 'edit' ELSE 'view' END,
         COALESCE(g.ids, '{}'), app.has_place_permission(a.base_id, 'project.manage')
    FROM app.base_app a JOIN app.base b ON b.id = a.base_id
   CROSS JOIN LATERAL (
     SELECT array_agg(x.id ORDER BY x.id) AS ids, bool_or(x.level = 'edit') AS edits
       FROM app.base_app_access x
      WHERE x.app_id = a.id
        AND (x.user_id = app.acting_account() OR x.group_id IN (
          SELECT gm.group_id FROM app.account_group_member gm WHERE gm.user_id = app.acting_account()))
        -- A token restricted to places reaches no app this way, as in app.shared_pages.
        AND (app.acting_token() IS NULL OR EXISTS (
          SELECT 1 FROM app.api_token t
           WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
             AND app.token_is_live(t.revoked_at, t.expires_at) AND NOT t.excludes_personal
             AND app.token_level(t, 'base') <> 'none'
             AND (t.workspace_ids IS NULL OR a.workspace_id = ANY (t.workspace_ids))))) g
   WHERE a.id = of_app AND a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id)
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id)
     AND (g.ids IS NOT NULL OR app.has_place_permission(a.base_id, 'project.view'))
$$;

-- ------------------------------------------------------------------------------------- claims

CREATE OR REPLACE FUNCTION app.claim_holds(t uuid, account uuid, token uuid, expires timestamptz) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT expires > now()
     AND EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = account AND u.locked_at IS NULL)
     AND EXISTS (
       SELECT 1
         FROM app.task_project tp
        WHERE tp.task_id = t AND tp.grants
          AND app.account_has_place_permission(account, tp.project_id, 'project.edit')
          AND (token IS NULL OR EXISTS (
            SELECT 1 FROM app.api_token a
             WHERE a.id = token AND a.user_id = account
               AND app.token_is_live(a.revoked_at, a.expires_at) AND NOT a.read_only
               AND app.token_level(a, 'project') IN ('edit', 'manage')
               AND (a.workspace_ids IS NULL
                 OR tp.workspace_id = ANY (a.workspace_ids)
                 OR tp.project_id = ANY (a.project_ids))
               AND NOT (a.excludes_personal AND app.is_private_place(tp.project_id))))
     )
$$;

-- As before, and when the token of the claim ends earlier. Both, because the token may be extended meanwhile.
CREATE OR REPLACE FUNCTION app.schedule_claim_end() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.job (type, run_at) VALUES ('claims.end', NEW.expires_at);
  INSERT INTO app.job (type, run_at)
    SELECT 'claims.end', t.expires_at FROM app.api_token t
     WHERE t.id = NEW.created_by_token AND t.expires_at < NEW.expires_at;
  RETURN NULL;
END;
$$;

-- An end that is brought forward.
CREATE FUNCTION app.schedule_token_claims_end() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.job (type, run_at)
    SELECT 'claims.end', NEW.expires_at WHERE EXISTS (
      SELECT 1 FROM app.task_claim c WHERE c.created_by_token = NEW.id AND c.expires_at > NEW.expires_at);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.schedule_token_claims_end() FROM PUBLIC;
CREATE TRIGGER api_token_expiry_claims AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.expires_at IS DISTINCT FROM NEW.expires_at)
  EXECUTE FUNCTION app.schedule_token_claims_end();

-- ------------------------------------------------------------------------------------- the agent of a task

-- As before, for valid tokens. The end alone takes no agent off a task, as its account may extend the token.
CREATE OR REPLACE FUNCTION app.agent_covers(of_agent uuid, p uuid, ws uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.api_token k
     WHERE k.agent_id = of_agent AND app.token_is_live(k.revoked_at, k.expires_at) AND NOT k.read_only
       AND k.projects_level IN ('edit', 'manage')
       AND (k.workspace_ids IS NULL OR ws = ANY (k.workspace_ids) OR p = ANY (k.project_ids))
       AND NOT (k.excludes_personal AND app.is_private_place(p)))
    OR NOT EXISTS (
      SELECT 1 FROM app.api_token k WHERE k.agent_id = of_agent AND app.token_is_live(k.revoked_at, k.expires_at))
$$;

-- ------------------------------------------------------------------------------------- changing the end

-- As before, and for the end.
DROP TRIGGER api_token_version ON app.api_token;
CREATE TRIGGER api_token_version BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.label, OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal,
     OLD.projects_level, OLD.knowledge_level, OLD.bases_level, OLD.can_delete, OLD.can_export, OLD.can_import,
     OLD.request_limit, OLD.change_limit, OLD.concurrency_limit, OLD.expires_at)
    IS DISTINCT FROM (NEW.label, NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
     NEW.projects_level, NEW.knowledge_level, NEW.bases_level, NEW.can_delete, NEW.can_export, NEW.can_import,
     NEW.request_limit, NEW.change_limit, NEW.concurrency_limit, NEW.expires_at)
  )
  EXECUTE FUNCTION app.count_version();

-- As before, and with the end of a token that has one. STABLE, as the text of a time depends on the session.
CREATE OR REPLACE FUNCTION app.audit_token_state(t app.api_token, places uuid[]) RETURNS jsonb
  LANGUAGE sql STABLE
AS $$
  SELECT jsonb_build_object('readOnly', t.read_only, 'places', to_jsonb(places))
    || CASE WHEN t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage' THEN '{}'
            ELSE jsonb_build_object('levels', jsonb_build_object(
              'projects', t.projects_level, 'knowledge', t.knowledge_level, 'bases', t.bases_level)) END
    || CASE WHEN t.can_export AND (t.read_only OR (t.can_delete AND t.can_import)) THEN '{}'
            ELSE jsonb_build_object('withheld', to_jsonb(ARRAY(
              SELECT r.name FROM (VALUES ('delete', t.can_delete OR t.read_only), ('export', t.can_export),
                                         ('import', t.can_import OR t.read_only)) r (name, held)
               WHERE NOT r.held))) END
    || CASE WHEN t.expires_at IS NULL THEN '{}' ELSE jsonb_build_object('expiresAt', t.expires_at) END
$$;

DROP TRIGGER api_token_audit_scope ON app.api_token;
CREATE TRIGGER api_token_audit_scope AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    app.acting_account() IS NOT NULL AND NEW.revoked_at IS NULL
    AND (OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.projects_level, OLD.knowledge_level, OLD.bases_level,
         OLD.can_delete, OLD.can_export, OLD.can_import, OLD.expires_at)
        IS DISTINCT FROM (NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.projects_level, NEW.knowledge_level,
         NEW.bases_level, NEW.can_delete, NEW.can_export, NEW.can_import, NEW.expires_at)
  )
  EXECUTE FUNCTION app.audit_token_scope();

-- ------------------------------------------------------------------------------------- numbers of a workspace

-- As before, but only a valid token makes its agent count.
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
      SELECT app.told_number(count(DISTINCT t.agent_id), count(DISTINCT t.user_id), 5)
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

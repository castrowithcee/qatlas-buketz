-- What a token may do is chosen for each of three areas: projects, knowledge (teamspaces and personal areas) and bases,
-- each with everything in it. A level never adds anything, what counts is the weaker of it and of what the account may do.

-- Rows that exist keep exactly what they may do. A token from before that only reads is told by read_only next to the level
-- manage everywhere: it reads whatever its account does, also what no reader sees, such as the audit log.
ALTER TABLE app.api_token
  ADD COLUMN projects_level text NOT NULL DEFAULT 'manage'
    CHECK (projects_level IN ('none', 'read', 'comment', 'edit', 'manage')),
  ADD COLUMN knowledge_level text NOT NULL DEFAULT 'manage'
    CHECK (knowledge_level IN ('none', 'read', 'comment', 'edit', 'manage')),
  ADD COLUMN bases_level text NOT NULL DEFAULT 'manage'
    CHECK (bases_level IN ('none', 'read', 'comment', 'edit', 'manage')),
  ADD COLUMN can_delete boolean NOT NULL DEFAULT true,
  ADD COLUMN can_export boolean NOT NULL DEFAULT true,
  ADD COLUMN can_import boolean NOT NULL DEFAULT true;
UPDATE app.api_token SET can_delete = false, can_import = false WHERE read_only;
ALTER TABLE app.api_token
  ADD CONSTRAINT api_token_levels_check
    CHECK (NOT (projects_level = 'none' AND knowledge_level = 'none' AND bases_level = 'none')),
  ADD CONSTRAINT api_token_read_only_check CHECK (
    CASE WHEN projects_level IN ('none', 'read') AND knowledge_level IN ('none', 'read') AND bases_level IN ('none', 'read')
           THEN read_only
         ELSE NOT read_only OR (projects_level = 'manage' AND knowledge_level = 'manage' AND bases_level = 'manage') END);
GRANT UPDATE (projects_level, knowledge_level, bases_level, can_delete, can_export, can_import)
  ON app.api_token TO buketz_app;

-- ------------------------------------------------------------------------------------- what a level means

-- The only place that knows which kind of place belongs to which area. One that is not named here does not exist for any
-- token.
CREATE FUNCTION app.token_level(t app.api_token, kind text) RETURNS text
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE kind
    WHEN 'project' THEN t.projects_level
    WHEN 'teamspace' THEN t.knowledge_level
    WHEN 'personal' THEN t.knowledge_level
    WHEN 'base' THEN t.bases_level
    ELSE 'none' END
$$;

-- The levels below manage that let through a permission in a place: those whose role of the catalog has it.
CREATE FUNCTION app.levels_allowing(perm text) RETURNS SETOF text
  LANGUAGE sql STABLE
AS $$
  SELECT CASE r.key WHEN 'project_viewer' THEN 'read' WHEN 'project_commenter' THEN 'comment' ELSE 'edit' END
    FROM app.role_permission rp JOIN app.role r ON r.id = rp.role_id
   WHERE rp.permission = perm AND r.workspace_id IS NULL
     AND r.key IN ('project_viewer', 'project_commenter', 'project_editor')
$$;

-- As before, and only as far as the level of its area goes. Manage lets through whatever the account may do there. One row
-- or none.
CREATE FUNCTION app.acting_token_covers(p uuid, ws uuid, perm text) RETURNS SETOF boolean
  LANGUAGE sql STABLE ROWS 1
AS $$
  SELECT true FROM app.api_token t
   WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
     AND t.revoked_at IS NULL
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

-- Whether the place lies in an area that the acting token has no access to. For it nothing there exists, so not even a
-- number tells of it.
CREATE FUNCTION app.is_left_out(p uuid) RETURNS boolean
  LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.api_token t JOIN app.place pl ON pl.id = p
     WHERE t.id = (SELECT app.acting_token()) AND app.token_level(t, pl.kind) = 'none')
$$;

REVOKE EXECUTE ON FUNCTION app.token_level(app.api_token, text), app.levels_allowing(text),
  app.acting_token_covers(uuid, uuid, text), app.is_left_out(uuid) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- places

CREATE OR REPLACE FUNCTION app.has_place_permission(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places(app.acting_account(), perm) a
     WHERE a.place_id = p
       AND ((SELECT app.acting_token()) IS NULL
         OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id, perm)))
       AND (NULLIF(current_setting('buketz.only_private_place', true), '') IS NULL
         OR a.place_id::text = current_setting('buketz.only_private_place', true)
         OR NOT app.is_private_place(a.place_id))
       AND (NULLIF(current_setting('buketz.seen_by', true), '') IS NULL
         OR app.account_has_place_permission(
              NULLIF(current_setting('buketz.seen_by', true), '')::uuid, a.place_id, perm)))
    OR (perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
      AND p IN (SELECT app.inspected_places()))
$$;

CREATE OR REPLACE FUNCTION app.has_place_permission_with_trash(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places_with_trash(app.acting_account(), perm) a
     WHERE a.place_id = p
       AND ((SELECT app.acting_token()) IS NULL
         OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id, perm)))
       AND (NULLIF(current_setting('buketz.seen_by', true), '') IS NULL
         OR EXISTS (SELECT 1 FROM app.account_places_with_trash(
                      NULLIF(current_setting('buketz.seen_by', true), '')::uuid, perm) o
                     WHERE o.place_id = a.place_id)))
    -- Never one in the trash.
    OR (perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
      AND p IN (SELECT app.inspected_places()))
$$;

CREATE OR REPLACE FUNCTION app.places_with_permission(perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.place_id
    FROM (SELECT DISTINCT a.place_id, a.workspace_id
            FROM app.account_places(app.acting_account(), perm) a) p
   WHERE ((SELECT app.acting_token()) IS NULL
      OR EXISTS (SELECT 1 FROM app.acting_token_covers(p.place_id, p.workspace_id, perm)))
     AND (NULLIF(current_setting('buketz.only_private_place', true), '') IS NULL
      OR p.place_id::text = current_setting('buketz.only_private_place', true)
      OR NOT app.is_private_place(p.place_id))
     AND (NULLIF(current_setting('buketz.seen_by', true), '') IS NULL
      OR app.account_has_place_permission(
           NULLIF(current_setting('buketz.seen_by', true), '')::uuid, p.place_id, perm))
  UNION ALL
  SELECT i.id FROM app.inspected_places() i (id)
   WHERE perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION app.deleted_places_in_view() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.place_id FROM app.account_places_with_trash(app.acting_account(), 'project.view') a
   WHERE a.place_id IN (SELECT x.place_id FROM app.trashed_place x)
     AND ((SELECT app.acting_token()) IS NULL
       OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id, 'project.view')))
$$;

CREATE OR REPLACE FUNCTION app.concealed_bases(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE
AS $$
  SELECT pl.id FROM app.place pl
   WHERE pl.workspace_id = ws AND pl.kind = 'base' AND pl.area_id IS NOT NULL
     AND pl.id <> ALL (ARRAY(
       SELECT a.place_id FROM app.account_places_with_trash(app.acting_account(), 'project.view') a
        WHERE (SELECT app.acting_token()) IS NULL
           OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id, 'project.view'))))
$$;

-- And every place of an area that the token has no access to.
CREATE OR REPLACE FUNCTION app.concealed_places(workspaces uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE
AS $$
  SELECT pl.id FROM app.place pl
   WHERE pl.workspace_id = ANY (workspaces)
     AND ((pl.kind = 'personal' OR pl.area_id IS NOT NULL) AND pl.id NOT IN (
         SELECT a.place_id FROM app.account_places_with_trash(app.acting_account(), 'project.view') a
          WHERE app.acting_token() IS NULL
             OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id, 'project.view')))
       OR EXISTS (SELECT 1 FROM app.api_token t
                   WHERE t.id = (SELECT app.acting_token()) AND app.token_level(t, pl.kind) = 'none'))
$$;

CREATE OR REPLACE FUNCTION app.token_covers_place(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.place pl CROSS JOIN LATERAL app.acting_token_covers(pl.id, pl.workspace_id, 'project.view')
     WHERE pl.id = p)
$$;
DROP FUNCTION app.acting_token_covers(uuid, uuid);

-- The same for one that the account has lost, which may be gone by now. Then only the entry of the loss tells its kind.
CREATE FUNCTION app.token_covered_place(p uuid, lost_kind text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t LEFT JOIN app.place pl ON pl.id = p
     WHERE t.id = app.acting_token() AND t.user_id = app.acting_account() AND t.revoked_at IS NULL
       AND (t.workspace_ids IS NULL OR pl.workspace_id = ANY (t.workspace_ids) OR p = ANY (t.project_ids))
       AND NOT (t.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL) IS TRUE)
       AND app.token_level(t, COALESCE(pl.kind, lost_kind)) <> 'none')
$$;

-- A page that is shared belongs to the area of its place.
CREATE OR REPLACE FUNCTION app.shared_pages(perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.page_id FROM app.account_shared_pages(app.acting_account(), perm) s
   WHERE (SELECT app.acting_token()) IS NULL
      OR EXISTS (
        SELECT 1 FROM app.api_token t JOIN app.place pl ON pl.id = s.place_id
         WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
           AND t.revoked_at IS NULL AND NOT t.excludes_personal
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
             AND t.revoked_at IS NULL AND NOT t.excludes_personal AND app.token_level(t, 'base') <> 'none'
             AND (t.workspace_ids IS NULL OR a.workspace_id = ANY (t.workspace_ids))))) g
   WHERE a.id = of_app AND a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id)
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id)
     AND (g.ids IS NOT NULL OR app.has_place_permission(a.base_id, 'project.view'))
$$;

-- ------------------------------------------------------------------------------------- workspaces

-- Whether the acting token leaves a permission in the workspace to its account. A new place needs manage in its area, what
-- concerns the workspace as a whole needs it in all of them.
CREATE FUNCTION app.token_leaves(ws uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
     WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
       AND t.revoked_at IS NULL
       AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
       AND CASE perm
             WHEN 'projects.create' THEN app.token_level(t, 'project') = 'manage'
             WHEN 'teamspaces.create' THEN app.token_level(t, 'teamspace') = 'manage'
             WHEN 'bases.create' THEN app.token_level(t, 'base') = 'manage'
             WHEN 'personal.use' THEN app.token_level(t, 'personal') = 'manage'
             ELSE t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage' END)
$$;

CREATE OR REPLACE FUNCTION app.has_workspace_permission(ws uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.workspace_member m
    JOIN app.role_permission rp ON rp.role_id = m.role_id
    WHERE m.workspace_id = ws
      AND m.user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
      AND rp.permission = perm
  ) AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws)
    AND app.token_leaves(ws, perm)
    AND (perm <> 'personal.inspect' OR (app.acting_token() IS NULL
      AND app.inspection_right_missing(app.acting_account(), ws) IS NULL))
$$;

-- With access to all places of these kinds that the account sees there.
CREATE FUNCTION app.token_covers_workspace(ws uuid, kinds text[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.token_covers_workspace(ws) AND NOT EXISTS (
    SELECT 1 FROM app.api_token t CROSS JOIN unnest(kinds) k (kind)
     WHERE t.id = app.acting_token() AND app.token_level(t, k.kind) = 'none')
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
      AND t.revoked_at IS NULL
      AND pl.workspace_id = ws AND app.token_level(t, pl.kind) <> 'none'
  )
$$;

-- For an instance admin, whose rights go beyond every workspace.
CREATE OR REPLACE FUNCTION app.token_is_unscoped() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND t.revoked_at IS NULL AND t.workspace_ids IS NULL
      AND t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage'
  )
$$;

CREATE OR REPLACE FUNCTION app.visible_groups() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.id FROM app.account_group g
   WHERE g.workspace_id IN (
     SELECT wm.workspace_id
       FROM app.workspace_member wm JOIN app.role_permission rp ON rp.role_id = wm.role_id
      WHERE wm.user_id = app.acting_account() AND app.token_covers_workspace(wm.workspace_id)
        AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = wm.workspace_id)
        AND (rp.permission = 'groups.manage' AND app.token_leaves(wm.workspace_id, rp.permission) OR EXISTS (
          SELECT 1 FROM app.account_places(app.acting_account(), 'project.manage') a
           WHERE a.workspace_id = wm.workspace_id
             AND NOT app.is_private_place(a.place_id)
             AND (app.acting_token() IS NULL
               OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id, 'project.manage'))))))
  UNION
  SELECT pg.group_id FROM app.place_group pg
   WHERE pg.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

CREATE OR REPLACE FUNCTION app.visible_roles() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.id
    FROM app.workspace_member own JOIN app.role r ON r.workspace_id = own.workspace_id
   WHERE own.user_id = app.acting_account()
     AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = own.workspace_id)
     AND ((r.id = own.role_id AND app.token_reaches_workspace(own.workspace_id))
       OR EXISTS (
         SELECT 1 FROM app.role_permission rp
          WHERE rp.role_id = own.role_id
            AND (rp.permission LIKE '%.manage' OR (r.level = 'project'
              AND rp.permission IN ('projects.create', 'teamspaces.create', 'bases.create')))
            AND app.token_leaves(own.workspace_id, rp.permission))
       OR (r.level = 'project' AND (
         EXISTS (SELECT 1 FROM app.place pl
                  WHERE pl.workspace_id = own.workspace_id AND pl.kind <> 'personal' AND pl.area_id IS NULL
                    AND pl.id IN (SELECT app.places_with_permission('project.manage')))
         OR EXISTS (SELECT 1 FROM app.place_member pm
                     WHERE pm.role_id = r.id AND pm.place_id IN (SELECT app.places_with_permission('project.view')))
         OR EXISTS (SELECT 1 FROM app.place_group pg
                     WHERE pg.role_id = r.id AND pg.place_id IN (SELECT app.places_with_permission('project.view'))))))
$$;

-- Whether the actor may create a place of this kind in its own personal area of the workspace. A token needs manage for that
-- kind, and has to see the area or be able to open it.
CREATE FUNCTION app.may_create_own(ws uuid, kind text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_member m
     WHERE m.workspace_id = ws AND m.user_id = app.acting_account() AND app.role_has_permission(m.role_id, 'personal.use'))
    AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws)
    AND (app.acting_token() IS NULL OR EXISTS (
      SELECT 1 FROM app.api_token t
       WHERE t.id = app.acting_token() AND t.user_id = app.acting_account() AND t.revoked_at IS NULL
         AND NOT t.read_only AND NOT t.excludes_personal
         AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
         AND app.token_level(t, may_create_own.kind) = 'manage'
         AND CASE app.token_level(t, 'personal') WHEN 'manage' THEN true WHEN 'none' THEN false
               ELSE EXISTS (SELECT 1 FROM app.personal pe
                             WHERE pe.workspace_id = ws AND pe.owner_id = app.acting_account()) END))
$$;

CREATE OR REPLACE FUNCTION app.create_own_project(ws uuid, project uuid, title text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  area uuid;
BEGIN
  IF NOT app.may_create_own(ws, 'project') THEN
    RETURN false;
  END IF;
  area := app.open_personal(ws);
  IF area IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO app.project (id, workspace_id, name, code)
    VALUES (project, ws, title, app.claim_project_code(project, ws, area, title));
  UPDATE app.place SET area_id = area WHERE id = project;
  PERFORM app.append_change(ws, project, 'project', project, 'access_gained', NULL, app.acting_account());
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION app.create_own_base(ws uuid, base uuid, title text, about text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  area uuid;
BEGIN
  IF NOT app.may_create_own(ws, 'base') THEN
    RETURN false;
  END IF;
  area := app.open_personal(ws);
  IF area IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO app.base (id, workspace_id, name, description) VALUES (base, ws, title, about);
  UPDATE app.place SET area_id = area WHERE id = base;
  PERFORM app.append_change(ws, base, 'base', base, 'access_gained', NULL, app.acting_account());
  RETURN true;
END;
$$;

-- ------------------------------------------------------------------------------------- saved views of tasks and projects

-- They tell of the projects of the workspace.
ALTER POLICY workspace_view_own ON app.workspace_view
  USING (created_by = (SELECT app.acting_account())
    AND app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id, '{project}'));
ALTER POLICY project_list_view_select ON app.project_list_view
  USING (app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id, '{project}')
    AND (shared OR created_by = (SELECT app.acting_account())));
ALTER POLICY project_list_view_insert ON app.project_list_view
  WITH CHECK (app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id, '{project}')
    AND created_by = app.acting_account() AND NOT shared);
ALTER POLICY project_list_view_update ON app.project_list_view
  USING (app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id, '{project}')
    AND (created_by = app.acting_account()
      OR (shared AND app.has_workspace_permission(workspace_id, 'workspace_settings.manage'))));
ALTER POLICY project_list_view_delete ON app.project_list_view
  USING (app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id, '{project}')
    AND (created_by = app.acting_account()
      OR (shared AND app.has_workspace_permission(workspace_id, 'workspace_settings.manage'))));

CREATE OR REPLACE FUNCTION app.record_project_list_view_change(ws uuid, object uuid, change_kind text,
    object_version integer, only_for uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT (app.is_workspace_member(ws) AND app.token_covers_workspace(ws, '{project}')) THEN
    RAISE EXCEPTION 'no access to the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(
    ws, NULL, 'project_list_view', object, change_kind, object_version, only_for);
END;
$$;

CREATE OR REPLACE FUNCTION app.record_workspace_view_change(ws uuid, object uuid, change_kind text, object_version integer)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT (app.is_workspace_member(ws) AND app.token_covers_workspace(ws, '{project}')) THEN
    RAISE EXCEPTION 'no access to the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(
    ws, NULL, 'workspace_view', object, change_kind, object_version, app.acting_account());
END;
$$;

CREATE OR REPLACE FUNCTION app.unshare_project_list_view(view uuid) RETURNS integer
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.project_list_view v SET shared = false
   WHERE v.id = view AND v.shared AND v.created_by IS NOT NULL
     AND app.is_workspace_member(v.workspace_id) AND app.token_covers_workspace(v.workspace_id, '{project}')
     AND (v.created_by = app.acting_account()
       OR app.has_workspace_permission(v.workspace_id, 'workspace_settings.manage'))
  RETURNING v.version
$$;

-- As before, but for a token only with what its levels let it see.
ALTER POLICY change_select ON app.change
  USING (
    CASE
      WHEN token_id IS NOT NULL THEN token_id = (SELECT app.acting_token())
      WHEN object_type IN ('chat_channel', 'chat_channel_member') THEN
        (SELECT app.acting_token()) IS NULL
        AND CASE WHEN kind = 'access_lost' THEN account_id = (SELECT app.acting_account())
                 ELSE COALESCE(account_id = (SELECT app.acting_account()), true)
                      AND object_id IN (SELECT app.readable_chat_channels()) END
      WHEN kind = 'access_lost' THEN
        account_id = (SELECT app.acting_account())
        AND CASE WHEN project_id IS NULL THEN app.token_reaches_workspace(workspace_id)
                 ELSE app.token_covered_place(project_id, object_type) END
      WHEN account_id <> (SELECT app.acting_account()) THEN false
      WHEN object_type = 'task' AND account_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND (kind = 'delete' OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = object_id))
      WHEN object_type = 'task_attachment' AND kind = 'upsert' THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND NOT app.is_unreached_attachment(object_id)
      WHEN object_type = 'workspace_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id, '{project}')
      WHEN object_type = 'project_list_view' THEN
        app.is_workspace_member(workspace_id) AND app.token_covers_workspace(workspace_id, '{project}')
        AND (kind <> 'upsert' OR account_id IS NOT NULL
             OR object_id IN (SELECT v.id FROM app.project_list_view v WHERE v.shared))
      WHEN object_type = 'saved_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.saved_view v WHERE v.shared)
      WHEN object_type = 'base_view' AND kind = 'upsert' AND account_id IS NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
        AND object_id IN (SELECT v.id FROM app.base_view v WHERE v.shared)
      WHEN object_type = 'base_app_draft' THEN
        project_id IN (SELECT app.places_with_permission('project.manage'))
      WHEN project_id IS NOT NULL THEN
        project_id IN (SELECT app.places_with_permission('project.view'))
      WHEN object_type = 'workspace_member' AND object_id <> (SELECT app.acting_account()) THEN
        app.has_workspace_permission(workspace_id, 'members.manage')
      WHEN object_type = 'group' THEN
        object_id IN (SELECT app.visible_groups())
        OR app.has_workspace_permission(workspace_id, 'groups.manage')
      WHEN object_type = 'role' THEN
        object_id IN (SELECT app.visible_roles())
        OR app.has_workspace_permission(workspace_id, 'roles.manage')
      ELSE app.is_workspace_member(workspace_id)
    END);
DROP FUNCTION app.token_covers_project(uuid);

-- ------------------------------------------------------------------------------------- on behalf of a token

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
             WHERE a.id = token AND a.user_id = account AND a.revoked_at IS NULL AND NOT a.read_only
               AND app.token_level(a, 'project') IN ('edit', 'manage')
               AND (a.workspace_ids IS NULL
                 OR tp.workspace_id = ANY (a.workspace_ids)
                 OR tp.project_id = ANY (a.project_ids))
               AND NOT (a.excludes_personal AND app.is_private_place(tp.project_id))))
     )
$$;

CREATE OR REPLACE FUNCTION app.may_mention(writer uuid, token uuid, account uuid, of_task uuid, of_page uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT tp.project_id AS id, tp.workspace_id FROM app.task_project tp
             WHERE tp.task_id = of_task AND tp.grants
            UNION ALL
            SELECT p.place_id, p.workspace_id FROM app.page p WHERE p.id = of_page) o
     WHERE (token IS NULL OR EXISTS (
             SELECT 1 FROM app.api_token t
              WHERE t.id = token AND (t.workspace_ids IS NULL OR o.workspace_id = ANY (t.workspace_ids)
                OR o.id = ANY (t.project_ids))
                AND app.token_level(t, (SELECT pl.kind FROM app.place pl WHERE pl.id = o.id)) <> 'none'
                AND NOT (t.excludes_personal AND app.is_private_place(o.id))))
       AND app.account_has_place_permission(writer, o.id, 'project.view')
       AND app.account_has_place_permission(account, o.id, 'project.view'))
$$;

CREATE OR REPLACE FUNCTION app.may_mention_at_base_entry(writer uuid, token uuid, account uuid, entry uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.base_entry e
     WHERE e.id = entry
       AND (token IS NULL OR EXISTS (
             SELECT 1 FROM app.api_token t
              WHERE t.id = token AND (t.workspace_ids IS NULL OR e.workspace_id = ANY (t.workspace_ids)
                OR e.base_id = ANY (t.project_ids))
                AND app.token_level(t, 'base') <> 'none'
                AND NOT (t.excludes_personal AND app.is_private_place(e.base_id))))
       AND app.account_has_place_permission(writer, e.base_id, 'project.view')
       AND app.account_has_place_permission(account, e.base_id, 'project.view'))
$$;

-- ------------------------------------------------------------------------------------- what is only counted

CREATE OR REPLACE FUNCTION app.count_hidden_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM (
      SELECT 'outgoing' AS direction, l.origin, l.target_kind AS other_kind, l.target_id AS other_id
        FROM app.link_end l WHERE l.source_kind = count_hidden_links.kind AND l.source_id = object
      UNION
      SELECT 'incoming', l.origin, l.source_kind, l.source_id
        FROM app.link_end l WHERE l.target_kind = count_hidden_links.kind AND l.target_id = object
    ) e WHERE app.sees_link_end(e.other_kind, e.other_id) IS FALSE
       AND NOT (e.direction = 'incoming' AND CASE e.other_kind
         WHEN 'page' THEN app.is_private_place((SELECT p.place_id FROM app.page p WHERE p.id = e.other_id))
         WHEN 'board' THEN app.is_private_place((SELECT b.place_id FROM app.board b WHERE b.id = e.other_id))
         WHEN 'task' THEN app.is_concealed_task(e.other_id)
         WHEN 'base_entry' THEN app.is_private_place((SELECT b.base_id FROM app.base_entry_with_trash b WHERE b.id = e.other_id))
         ELSE false END)
       AND NOT app.is_left_out(CASE e.other_kind
         WHEN 'page' THEN (SELECT p.place_id FROM app.page p WHERE p.id = e.other_id)
         WHEN 'board' THEN (SELECT b.place_id FROM app.board b WHERE b.id = e.other_id)
         WHEN 'task' THEN (SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = e.other_id LIMIT 1)
         WHEN 'base_entry' THEN (SELECT b.base_id FROM app.base_entry_with_trash b WHERE b.id = e.other_id)
         ELSE e.other_id END)
  ) ELSE 0 END
$$;

CREATE OR REPLACE FUNCTION app.count_hidden_base_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM app.base_entry_link l JOIN app.base_link k ON k.field_id = l.field_id
     WHERE (l.target_task_id = object OR l.target_project_id = object OR l.target_page_id = object)
       AND l.base_id NOT IN (SELECT app.places_with_permission('project.view'))
       AND NOT app.is_private_place(l.base_id) AND NOT app.is_place_trashed(l.base_id)
       AND NOT app.is_left_out(l.base_id)
  ) ELSE 0 END
$$;

CREATE OR REPLACE FUNCTION app.count_hidden_base_pages(base uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.has_place_permission(base, 'project.view') THEN (
    SELECT count(*)::integer
      FROM app.page_base_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
     WHERE u.base_id = base
       AND p.place_id NOT IN (SELECT app.places_with_permission('project.view'))
       AND NOT app.is_private_place(p.place_id) AND NOT app.is_place_trashed(p.place_id)
       AND NOT app.is_left_out(p.place_id)
  ) ELSE 0 END
$$;

CREATE OR REPLACE FUNCTION app.count_hidden_usages(files uuid[]) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH visible AS MATERIALIZED (
    SELECT app.places_with_permission('project.view') AS id
  ), seen AS MATERIALIZED (
    SELECT f.id FROM app.file f
     WHERE f.id = ANY (files) AND f.place_id IN (SELECT v.id FROM visible v)
       AND (f.only_for IS NULL OR f.only_for = app.acting_account())
       AND (f.deleted_at IS NULL OR app.may_restore_file(f))
  )
  SELECT (
    (SELECT count(DISTINCT u.page_id)
       FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
      WHERE u.file_id IN (SELECT s.id FROM seen s)
        AND p.place_id NOT IN (SELECT v.id FROM visible v)
        AND NOT app.is_private_place(p.place_id) AND NOT app.is_place_trashed(p.place_id)
        AND NOT app.is_left_out(p.place_id))
    + (SELECT count(DISTINCT a.task_id)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id IN (SELECT s.id FROM seen s)
          AND a.project_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(a.project_id) AND NOT app.is_place_trashed(a.project_id)
          AND NOT app.is_left_out(a.project_id))
    + (SELECT count(DISTINCT u.board_id)
         FROM app.board_file_usage u JOIN app.board b ON b.id = u.board_id AND b.deleted_at IS NULL
        WHERE u.file_id IN (SELECT s.id FROM seen s)
          AND b.place_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(b.place_id) AND NOT app.is_place_trashed(b.place_id)
          AND NOT app.is_left_out(b.place_id))
    + (SELECT count(DISTINCT r.entry_id)
         FROM app.base_entry_file r
        WHERE r.file_id IN (SELECT s.id FROM seen s)
          AND r.base_id NOT IN (SELECT v.id FROM visible v) AND NOT app.is_private_place(r.base_id)
          AND NOT app.is_base_entry_gone(r.entry_id)
          AND (r.field_id IS NULL OR EXISTS (SELECT 1 FROM app.base_field f WHERE f.id = r.field_id))
          AND NOT app.is_left_out(r.base_id))
  )::integer
$$;

CREATE OR REPLACE FUNCTION app.places_left_out(ws uuid) RETURNS TABLE (projects integer, teamspaces integer, bases integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (count(*) FILTER (WHERE p.kind = 'project'))::integer,
         (count(*) FILTER (WHERE p.kind = 'teamspace'))::integer,
         (count(*) FILTER (WHERE p.kind = 'base'))::integer
    FROM app.place p
   WHERE p.workspace_id = ws AND p.area_id IS NULL AND NOT app.is_place_trashed(p.id)
     AND (SELECT app.is_workspace_member(ws))
     AND p.id <> ALL (ARRAY(SELECT app.places_with_permission('project.view')))
     AND NOT app.is_left_out(p.id)
$$;

-- Without what the acting token has no access to, as if it was gone.
CREATE OR REPLACE FUNCTION app.base_link_targets(ws uuid, kind text, ids uuid[])
  RETURNS TABLE (id uuid, name text, visible boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET enable_nestloop = on
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v(id)),
  acting AS MATERIALIZED (SELECT t AS token FROM app.api_token t WHERE t.id = app.acting_token())
  SELECT t.id, t.title, EXISTS (SELECT 1 FROM app.task_project tp
                                 WHERE tp.task_id = t.id AND tp.grants
                                   AND tp.project_id IN (SELECT v.id FROM places v))
    FROM app.task t WHERE kind = 'task' AND t.id = ANY (ids) AND t.workspace_id = ws
     AND (t.deleted_at IS NULL AND NOT app.is_task_away(t.id) OR app.is_concealed_task(t.id))
     AND NOT EXISTS (SELECT 1 FROM acting a WHERE app.token_level(a.token, 'project') = 'none')
  UNION ALL
  SELECT p.id, p.name, p.id IN (SELECT v.id FROM places v)
    FROM app.project p WHERE kind = 'project' AND p.id = ANY (ids) AND p.workspace_id = ws
     AND (NOT app.is_place_trashed(p.id) OR app.is_concealed(p.id))
     AND NOT EXISTS (SELECT 1 FROM acting a WHERE app.token_level(a.token, 'project') = 'none')
  UNION ALL
  SELECT p.id, p.title, p.place_id IN (SELECT v.id FROM places v)
    FROM app.page p WHERE kind = 'page' AND p.id = ANY (ids) AND p.workspace_id = ws
     AND (p.deleted_at IS NULL AND p.place_id <> ALL (ARRAY(SELECT x.place_id FROM app.trashed_place x))
       OR app.is_concealed(p.place_id))
     AND NOT EXISTS (SELECT 1 FROM acting a JOIN app.place pl ON pl.id = p.place_id
                      WHERE app.token_level(a.token, pl.kind) = 'none')
$$;

-- concealed: nobody may be told of it, but whoever writes the entry keeps it there.
CREATE OR REPLACE FUNCTION app.entry_file_states(ids uuid[]) RETURNS TABLE (id uuid, state text)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET enable_nestloop = on
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v(id)),
  acting AS MATERIALIZED (SELECT t AS token FROM app.api_token t WHERE t.id = app.acting_token())
  SELECT f.id, CASE
           WHEN EXISTS (SELECT 1 FROM acting a JOIN app.place pl ON pl.id = f.place_id
                         WHERE app.token_level(a.token, pl.kind) = 'none') THEN 'concealed'
           WHEN f.only_for IS NOT NULL AND f.only_for IS DISTINCT FROM app.acting_account() THEN 'hidden'
           WHEN f.place_id IN (SELECT v.id FROM places v) THEN CASE WHEN f.deleted_at IS NULL THEN 'shown' ELSE 'away' END
           WHEN app.is_place_trashed(f.place_id) AND app.has_place_permission_with_trash(f.place_id, 'project.view')
             THEN 'away'
           ELSE 'hidden' END
    FROM app.file f WHERE f.id = ANY (ids)
$$;

CREATE OR REPLACE FUNCTION app.base_linked_rows_sql(l app.base_linked, of_entries boolean, ids text DEFAULT NULL::text)
  RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  e app.base_link_end := l.link;
  -- The columns of both ends, of which each has its own index.
  own text := CASE WHEN e.outgoing THEN 'entry_id' ELSE 'target_entry_id' END;
  other text := CASE WHEN NOT e.outgoing THEN 'entry_id' ELSE format('target_%s_id', e.other_kind) END;
  chosen text;
BEGIN
  IF l.aggregation = 'file' THEN
    chosen := format('r.field_id = %L', l.field_id) || CASE WHEN of_entries THEN ' AND r.entry_id = ANY ($2)' ELSE '' END
      || COALESCE(' AND r.entry_id = ANY (' || l.among || ')', '');
    RETURN format(
      'SELECT r.entry_id, r.file_id AS target_id, r.position AS place, g.state = ''shown'' AS visible, NULL::text AS name
         FROM app.base_entry_file r
         JOIN app.entry_file_states(ARRAY(SELECT DISTINCT r.file_id FROM app.base_entry_file r WHERE %1$s)) g
           ON g.id = r.file_id AND g.state NOT IN (''away'', ''concealed'')
        WHERE %1$s', chosen);
  END IF;
  IF e.link_id IS NULL THEN
    RETURN 'SELECT NULL::uuid AS entry_id, NULL::uuid AS target_id, 0::bigint AS place, false AS visible,
                   NULL::text AS name WHERE false';
  END IF;
  chosen := format('l.field_id = %L', e.link_id)
    || CASE WHEN of_entries THEN format(' AND l.%I = ANY ($2)', own) ELSE '' END
    || COALESCE(format(' AND l.%I = ANY (', own) || l.among || ')', '')
    || CASE WHEN ids IS NOT NULL THEN format(' AND l.%I = ANY (%s)', other, ids) ELSE '' END;
  IF app.is_concealed_end(e) THEN
    RETURN format(
      'SELECT DISTINCT l.%I AS entry_id, NULL::uuid AS target_id, 0::bigint AS place, false AS visible, NULL::text AS name
         FROM app.base_entry_link_with_trash l WHERE %s AND NOT l.%I',
      own, chosen, CASE WHEN e.outgoing THEN 'entry_gone' ELSE 'target_gone' END);
  END IF;
  IF e.other_kind = 'entry' THEN
    RETURN format(
      'SELECT l.%I AS entry_id, l.%I AS target_id, l.%I AS place, %L::boolean AS visible, NULL::text AS name
         FROM app.base_entry_link l WHERE %s',
      own, other, CASE WHEN e.outgoing THEN 'position' ELSE 'target_position' END, e.visible, chosen);
  END IF;
  RETURN format(
    'SELECT l.entry_id, l.%1$I AS target_id, l.position AS place, g.visible, g.name
       FROM app.base_entry_link l
       JOIN app.base_link_targets(%2$L, %3$L, %4$s) g ON g.id = l.%1$I
      WHERE %5$s',
    other, l.workspace_id, e.other_kind,
    COALESCE(ids, format('ARRAY(SELECT DISTINCT l.%I FROM app.base_entry_link l WHERE %s)', other, chosen)), chosen);
END;
$$;

CREATE OR REPLACE FUNCTION app.base_history_targets(ws uuid, of_kind text, of_base uuid, ids uuid[])
  RETURNS TABLE(id uuid, state text, name jsonb, is_deleted boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v (id)),
  known AS (
    SELECT e.id, 'shown' AS state, app.base_entry_name(f.id, f.type, e.doc, f.conversion_id, e.converted) AS name,
           e.deleted_at IS NOT NULL AS is_deleted
      FROM app.base_entry_with_trash e
      JOIN app.base_table t ON t.id = e.table_id
     CROSS JOIN LATERAL (
       SELECT x.id, x.type, x.conversion_id FROM app.base_field x WHERE x.table_id = t.id ORDER BY x.position, x.id LIMIT 1) f
     WHERE of_kind = 'entry' AND e.id = ANY (ids) AND of_base IN (SELECT p.id FROM places p)
    UNION ALL
    SELECT t.id, 'shown', to_jsonb(t.name), false FROM app.base_link_targets(ws, of_kind, ids) t
     WHERE of_kind IN ('task', 'project', 'page') AND t.visible
    UNION ALL
    SELECT t.id, 'away', NULL, true FROM app.task t
     WHERE of_kind = 'task' AND t.id = ANY (ids) AND t.deleted_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = t.id AND tp.grants
                                                       AND tp.project_id IN (SELECT p.id FROM places p))
    UNION ALL
    SELECT x.id, 'away', NULL, true FROM app.project x
     WHERE of_kind = 'project' AND x.id = ANY (ids) AND app.is_place_trashed(x.id)
       AND app.has_place_permission_with_trash(x.id, 'project.view')
    UNION ALL
    SELECT x.id, 'away', NULL, true FROM app.page x
     WHERE of_kind = 'page' AND x.id = ANY (ids) AND x.deleted_at IS NOT NULL AND x.place_id IN (SELECT p.id FROM places p)
    UNION ALL
    SELECT s.id, s.state, CASE s.state WHEN 'shown' THEN to_jsonb(f.name) END, s.state = 'away'
      FROM app.entry_file_states(ids) s JOIN app.file f ON f.id = s.id WHERE of_kind = 'file' AND s.state <> 'concealed'
  )
  SELECT i.id, COALESCE(k.state, CASE WHEN of_base IN (SELECT p.id FROM places p) THEN 'away' ELSE 'hidden' END),
         k.name, COALESCE(k.is_deleted, false)
    FROM (SELECT DISTINCT x.id FROM unnest(ids) x (id)) i LEFT JOIN known k ON k.id = i.id
$$;

CREATE OR REPLACE FUNCTION app.base_deletion_pages(base uuid, of_table uuid)
  RETURNS TABLE(pages uuid[], public_count integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH view AS (
    SELECT v.id::text AS id, v.table_id, v.shared FROM app.base_view v JOIN app.base_table t ON t.id = v.table_id
     WHERE t.base_id = $1
    UNION ALL
    SELECT v.id::text, v.table_id, true FROM app.base_page_view v JOIN app.base_table t ON t.id = v.table_id
     WHERE t.base_id = $1
  )
  SELECT ARRAY(
           SELECT p.id FROM app.page_base_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
            WHERE u.base_id = $1 AND NOT app.is_private_place(p.place_id) AND NOT app.is_place_trashed(p.place_id)
              AND NOT app.is_left_out(p.place_id)
              AND (of_table IS NULL OR EXISTS (
                SELECT 1 FROM app.page_content c CROSS JOIN LATERAL app.bases_on_page(c.content) b
                  LEFT JOIN view v ON v.id = b.view
                 WHERE c.page_id = p.id AND b.base = $1::text
                   AND (v.table_id = of_table
                     -- Without a view, or for all who do not see it, a block shows the first table.
                     OR v.shared IS NOT TRUE AND of_table = (
                       SELECT t.id FROM app.base_table t WHERE t.base_id = $1 ORDER BY t.position, t.id LIMIT 1)))
                OR EXISTS (
                SELECT 1 FROM app.page_content c
                 CROSS JOIN LATERAL jsonb_path_query(
                   c.content, 'strict $.** ? (@.type == "form" || @.type == "button")') b (block)
                 WHERE c.page_id = p.id AND (
                   lower(b.block #>> '{attrs,form}') IN (
                     SELECT f.id::text FROM app.base_page_form f WHERE f.table_id = of_table)
                   OR lower(b.block #>> '{attrs,field}') IN (
                     SELECT d.id::text FROM app.base_field d WHERE d.table_id = of_table))))),
         (SELECT count(*)::integer FROM app.public_base g
           WHERE g.base_id = $1 AND (of_table IS NULL OR g.table_id = of_table) AND app.is_public_base_valid(g))
   WHERE app.has_place_permission($1, 'project.manage')
     AND (of_table IS NULL OR EXISTS (SELECT 1 FROM app.base_table t WHERE t.id = of_table AND t.base_id = $1))
$$;

-- ------------------------------------------------------------------------------------- what a change of the levels sets off

DROP TRIGGER api_token_version ON app.api_token;
CREATE TRIGGER api_token_version BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.label, OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal,
     OLD.projects_level, OLD.knowledge_level, OLD.bases_level, OLD.can_delete, OLD.can_export, OLD.can_import,
     OLD.request_limit, OLD.change_limit, OLD.concurrency_limit)
    IS DISTINCT FROM (NEW.label, NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
     NEW.projects_level, NEW.knowledge_level, NEW.bases_level, NEW.can_delete, NEW.can_export, NEW.can_import,
     NEW.request_limit, NEW.change_limit, NEW.concurrency_limit)
  )
  EXECUTE FUNCTION app.count_version();

DROP TRIGGER api_token_restriction_immutable ON app.api_token;
CREATE TRIGGER api_token_restriction_immutable BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal,
     OLD.projects_level, OLD.knowledge_level, OLD.bases_level, OLD.can_delete, OLD.can_export, OLD.can_import,
     OLD.request_limit, OLD.change_limit, OLD.concurrency_limit)
    IS DISTINCT FROM (NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
     NEW.projects_level, NEW.knowledge_level, NEW.bases_level, NEW.can_delete, NEW.can_export, NEW.can_import,
     NEW.request_limit, NEW.change_limit, NEW.concurrency_limit)
  )
  EXECUTE FUNCTION app.api_token_keep_restriction();

DROP TRIGGER api_token_claims ON app.api_token;
CREATE TRIGGER api_token_claims AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.revoked_at, OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal, OLD.projects_level)
    IS DISTINCT FROM (NEW.revoked_at, NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
     NEW.projects_level)
  )
  EXECUTE FUNCTION app.end_claims_soon();

DROP TRIGGER api_token_revocation_notify ON app.api_token;
CREATE TRIGGER api_token_revocation_notify AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.revoked_at, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal,
     OLD.projects_level, OLD.knowledge_level, OLD.bases_level)
    IS DISTINCT FROM (NEW.revoked_at, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
     NEW.projects_level, NEW.knowledge_level, NEW.bases_level)
  )
  EXECUTE FUNCTION app.notify_streams('user_id');

CREATE OR REPLACE FUNCTION app.record_token_access()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  WITH reach AS MATERIALIZED (
    SELECT m.workspace_id,
           OLD.workspace_ids IS NULL OR m.workspace_id = ANY (OLD.workspace_ids) OR EXISTS (
             SELECT 1 FROM app.place pl
              WHERE pl.id = ANY (OLD.project_ids) AND pl.workspace_id = m.workspace_id
                AND app.token_level(OLD, pl.kind) <> 'none') AS had,
           NEW.workspace_ids IS NULL OR m.workspace_id = ANY (NEW.workspace_ids) OR EXISTS (
             SELECT 1 FROM app.place pl
              WHERE pl.id = ANY (NEW.project_ids) AND pl.workspace_id = m.workspace_id
                AND app.token_level(NEW, pl.kind) <> 'none') AS has
      FROM app.workspace_member m
     WHERE m.user_id = NEW.user_id
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = m.workspace_id)
  ), spot AS MATERIALIZED (
    SELECT pl.id, pl.workspace_id, pl.kind,
           (OLD.workspace_ids IS NULL OR pl.workspace_id = ANY (OLD.workspace_ids) OR pl.id = ANY (OLD.project_ids))
             AND NOT (OLD.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL))
             AND app.token_level(OLD, pl.kind) <> 'none' AS had,
           (NEW.workspace_ids IS NULL OR pl.workspace_id = ANY (NEW.workspace_ids) OR pl.id = ANY (NEW.project_ids))
             AND NOT (NEW.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL))
             AND app.token_level(NEW, pl.kind) <> 'none' AS has
      FROM app.place pl
     WHERE pl.id IN (SELECT a.place_id FROM app.account_places(NEW.user_id, 'project.view') a)
  ), told AS MATERIALIZED (
    SELECT r.workspace_id, NULL::uuid AS place_id, 'workspace' AS type, r.workspace_id AS object_id, r.had
      FROM reach r WHERE r.had <> r.has
    UNION ALL
    SELECT s.workspace_id, s.id, s.kind, s.id, s.had
      FROM spot s JOIN reach r ON r.workspace_id = s.workspace_id AND r.had AND r.has
     WHERE s.had <> s.has
  ), head AS (
    INSERT INTO app.change_head AS h (workspace_id, last_seq)
      SELECT t.workspace_id, count(*) FROM told t GROUP BY t.workspace_id ORDER BY t.workspace_id
    ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq + excluded.last_seq
    RETURNING h.workspace_id, h.last_seq
  )
  INSERT INTO app.change (workspace_id, seq, project_id, object_type, object_id, kind, token_id)
    SELECT t.workspace_id,
           head.last_seq + 1 - row_number() OVER (PARTITION BY t.workspace_id ORDER BY t.object_id DESC),
           t.place_id, t.type, t.object_id, CASE WHEN t.had THEN 'access_lost' ELSE 'access_gained' END, NEW.id
      FROM told t JOIN head ON head.workspace_id = t.workspace_id;
  RETURN NULL;
END;
$$;

DROP TRIGGER api_token_scope_access ON app.api_token;
CREATE TRIGGER api_token_scope_access AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    app.acting_account() IS NOT NULL AND NEW.revoked_at IS NULL
    AND (OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal,
         OLD.projects_level, OLD.knowledge_level, OLD.bases_level)
        IS DISTINCT FROM (NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
         NEW.projects_level, NEW.knowledge_level, NEW.bases_level)
  )
  EXECUTE FUNCTION app.record_token_access();

-- What the audit log keeps of a token. levels is missing where they restrict nothing, as in the entries from before them,
-- and withheld where the token has every further right that means something for it.
CREATE FUNCTION app.audit_token_state(t app.api_token, places uuid[]) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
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
$$;
REVOKE EXECUTE ON FUNCTION app.audit_token_state(app.api_token, uuid[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.audit_token()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- Only app.follow_password revokes from a trigger. app.lock_account locks the account first.
  cause   CONSTANT text := CASE
    WHEN TG_OP = 'INSERT' THEN NULL
    WHEN pg_trigger_depth() > 1 THEN 'password'
    WHEN EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = NEW.user_id AND u.locked_at IS NOT NULL) THEN 'locked' END;
  -- Whoever sets a new password for themselves acts for no account yet.
  is_self CONSTANT boolean := cause = 'password' AND app.acting_account() IS NULL;
  reached record;
  scope   jsonb;
BEGIN
  IF is_self THEN
    PERFORM set_config('buketz.acting_account', NEW.user_id::text, true);
  ELSIF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  FOR reached IN SELECT * FROM app.audit_token_reach(NEW) LOOP
    scope := app.audit_token_state(NEW, reached.places);
    PERFORM app.write_audit('tokens', 'token', false, NULL,
      ARRAY[ROW(reached.workspace_id, NULL, NEW.id, NULL, NEW.name, NULL, NULL)::app.audit_object],
      CASE WHEN TG_OP = 'UPDATE' THEN scope END,
      CASE WHEN TG_OP = 'INSERT' THEN scope WHEN cause IS NOT NULL THEN jsonb_build_object('cause', cause) END,
      NULL, app.audit_holder(NEW.user_id, NULL, NULL));
    -- It is something of the workspace itself. In other_place_ids search and filter by place find it.
    UPDATE app.audit_item i SET other_place_ids = reached.places
     WHERE i.entry_id = currval('app.audit_entry_id_seq') AND reached.places IS NOT NULL;
  END LOOP;
  IF is_self THEN
    PERFORM set_config('buketz.acting_account', '', true);
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.audit_token_scope()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  reached record;
BEGIN
  FOR reached IN
    SELECT COALESCE(o.workspace_id, n.workspace_id) AS workspace_id,
           CASE WHEN o.workspace_id IS NOT NULL THEN
             app.audit_token_state(OLD, o.places) END AS old_scope,
           CASE WHEN n.workspace_id IS NOT NULL THEN
             app.audit_token_state(NEW, n.places) END AS new_scope,
           NULLIF(ARRAY(SELECT DISTINCT p.id FROM unnest(o.places || n.places) p (id)), '{}') AS places
      FROM app.audit_token_reach(OLD) o
      FULL JOIN app.audit_token_reach(NEW) n ON n.workspace_id = o.workspace_id
     ORDER BY 1
  LOOP
    CONTINUE WHEN reached.old_scope IS NOT DISTINCT FROM reached.new_scope;
    PERFORM app.write_audit('tokens', 'token', false, NULL,
      ARRAY[ROW(reached.workspace_id, NULL, NEW.id, NULL, NEW.name, NULL, NULL)::app.audit_object],
      reached.old_scope, reached.new_scope, NULL, app.audit_holder(NEW.user_id, NULL, NULL));
    UPDATE app.audit_item i SET other_place_ids = reached.places
     WHERE i.entry_id = currval('app.audit_entry_id_seq') AND reached.places IS NOT NULL;
  END LOOP;
  RETURN NULL;
END;
$$;

DROP TRIGGER api_token_audit_scope ON app.api_token;
CREATE TRIGGER api_token_audit_scope AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    app.acting_account() IS NOT NULL AND NEW.revoked_at IS NULL
    AND (OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.projects_level, OLD.knowledge_level, OLD.bases_level,
         OLD.can_delete, OLD.can_export, OLD.can_import)
        IS DISTINCT FROM (NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.projects_level, NEW.knowledge_level,
         NEW.bases_level, NEW.can_delete, NEW.can_export, NEW.can_import)
  )
  EXECUTE FUNCTION app.audit_token_scope();

-- PostgreSQL never analyzes tables as small as app.role by itself, and depending on what it estimates it plans every
-- call of these functions anew, which takes several times as long as the call. So one plan serves all.
-- Whoever replaces one of them has to repeat the setting.
ALTER FUNCTION app.has_place_permission(uuid, text) SET plan_cache_mode = force_generic_plan;
ALTER FUNCTION app.shared_pages(text) SET plan_cache_mode = force_generic_plan;

-- As before, but in PL/pgSQL, which hands over all places at once. An SQL function is entered anew for each of them
-- where a policy reads IN (SELECT app.places_with_permission(...)), and changes its settings every time.
CREATE OR REPLACE FUNCTION app.places_with_permission(perm text) RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_generic_plan
AS $$
BEGIN
  RETURN QUERY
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
   WHERE perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL;
END;
$$;

-- As before, but a token that may do everything at every kind of place asks for no place.
CREATE OR REPLACE FUNCTION app.acting_token_covers(p uuid, ws uuid, perm text) RETURNS SETOF boolean
  LANGUAGE sql STABLE ROWS 1
AS $$
  SELECT true FROM app.api_token t
   WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
     AND app.token_is_live(t.revoked_at, t.expires_at)
     AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR p = ANY (t.project_ids))
     AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, ws))
     AND (NOT t.excludes_personal
         AND t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage'
       OR EXISTS (
         SELECT 1 FROM app.place pl
          WHERE pl.id = p AND NOT (t.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL))
            AND CASE app.token_level(t, pl.kind) WHEN 'manage' THEN true WHEN 'none' THEN false
                  ELSE app.token_level(t, pl.kind) = ANY (ARRAY(SELECT l.level FROM app.levels_allowing(perm) l (level)))
                    -- What a project keeps to its managers, its editors do not see either.
                    AND NOT (perm = 'project.history' AND EXISTS (
                      SELECT 1 FROM app.project x WHERE x.id = p AND x.history_access = 'managers')) END))
$$;

-- As before, but the places are looked through once per workspace instead of once per permission in it.
CREATE OR REPLACE FUNCTION app.visible_groups() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_generic_plan
AS $$
  SELECT g.id FROM app.account_group g
   WHERE g.workspace_id IN (
     SELECT wm.workspace_id
       FROM (SELECT m.workspace_id, bool_or(rp.permission = 'groups.manage') AS manages
               FROM app.workspace_member m JOIN app.role_permission rp ON rp.role_id = m.role_id
              WHERE m.user_id = app.acting_account() GROUP BY m.workspace_id) wm
      WHERE app.token_covers_workspace(wm.workspace_id)
        AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = wm.workspace_id)
        AND (wm.manages AND app.token_leaves(wm.workspace_id, 'groups.manage') OR EXISTS (
          SELECT 1 FROM app.account_places(app.acting_account(), 'project.manage') a
           WHERE a.workspace_id = wm.workspace_id
             AND NOT app.is_private_place(a.place_id)
             AND (app.acting_token() IS NULL
               OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id, 'project.manage'))))))
  UNION
  SELECT pg.group_id FROM app.place_group pg
   WHERE pg.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

-- Without a setting its value is NULL, and PostgreSQL went on to look up places or pages before it left the row out.
-- IS TRUE spares that, as in the policies of bases, and lets nobody see more or less.
ALTER POLICY page_trash_select ON app.page
  USING (((SELECT current_setting('buketz.page_trash', true)) = 'on') IS TRUE
    AND app.trash_until(workspace_id, deleted_at) > now()
    AND place_id IN (SELECT app.places_with_permission('project.edit')));
ALTER POLICY page_shared_select ON app.page
  USING (((SELECT current_setting('buketz.shared_pages', true)) = 'on') IS TRUE
    AND deleted_at IS NULL AND id IN (SELECT app.shared_pages('project.view')));

-- Whether the page has values of fields. For the policy below, which has checked that the actor sees the page: with a
-- subquery there every read of the index would plan the policies of values, tasks and pages as well.
CREATE FUNCTION app.page_has_values(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM app.field_value v WHERE v.page_id = p) $$;
ALTER POLICY search_entry_shared_select ON app.search_entry
  USING (((SELECT current_setting('buketz.shared_pages', true)) = 'on') IS TRUE
    AND kind IN ('page', 'shared_page') AND object_id IN (SELECT app.shared_pages('project.view'))
    AND (kind = 'shared_page' OR NOT app.page_has_values(object_id)));

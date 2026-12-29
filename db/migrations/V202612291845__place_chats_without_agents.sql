-- As before (V202612291410), but an agent of the workspace is no guest who reads along: it has no way into a chat.
CREATE OR REPLACE FUNCTION app.places_with_guests(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT r.place_id
    FROM app.workspace_member wm CROSS JOIN LATERAL app.place_roles(wm.user_id) r
   WHERE wm.workspace_id = ws AND r.workspace_id = ws
     AND NOT app.is_agent_account(wm.user_id)
     AND NOT EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = wm.role_id)
     AND r.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

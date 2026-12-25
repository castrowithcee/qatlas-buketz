-- As before, but bases count like projects and teamspaces: the export contains those that the account sees.
CREATE OR REPLACE FUNCTION app.places_left_out(ws uuid)
  RETURNS TABLE (projects integer, teamspaces integer, bases integer)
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
$$;

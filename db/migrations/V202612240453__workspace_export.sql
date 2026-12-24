-- What an export of the workspace leaves out for the acting account and its token: projects and
-- teamspaces they do not see, and every base, because bases are not part of it. Numbers only, and
-- zeros for somebody who is no member.
CREATE FUNCTION app.places_left_out(ws uuid)
  RETURNS TABLE (projects integer, teamspaces integer, bases integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (count(*) FILTER (WHERE p.kind = 'project'))::integer,
         (count(*) FILTER (WHERE p.kind = 'teamspace'))::integer,
         (count(*) FILTER (WHERE p.kind = 'base'))::integer
    FROM app.place p
   WHERE p.workspace_id = ws
     AND (SELECT app.is_workspace_member(ws))
     AND (p.kind = 'base'
       OR p.id <> ALL (ARRAY(SELECT app.places_with_permission('project.view'))))
$$;

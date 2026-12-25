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

-- As before, but with buketz.only_private_place a place in another personal area is concealed also from whoever
-- sees it by its own rights, so that links into it are told as to everybody: at most 1 for each entry.
CREATE OR REPLACE FUNCTION app.is_concealed(p uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT app.is_private_place(p) AND (NOT app.has_place_permission_with_trash(p, 'project.view')
    OR COALESCE(p::text <> NULLIF(current_setting('buketz.only_private_place', true), ''), false))
$$;

-- As before, but such a place does not make a task visible either.
CREATE OR REPLACE FUNCTION app.is_concealed_task(t uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT app.is_private_task(t) AND NOT EXISTS (
    SELECT 1 FROM app.task_project tp
     WHERE tp.task_id = t AND app.has_place_permission_with_trash(tp.project_id, 'project.view')
       AND NOT app.is_concealed(tp.project_id))
$$;

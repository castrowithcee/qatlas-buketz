-- As before, but with a plan that also holds for thousands of tasks of the project, whatever the statistics say of them:
-- their homes are looked up at once. One by one, as for each of its entries, that took up to a minute.
CREATE OR REPLACE FUNCTION app.sees_lists_of(project uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_place_permission(project, 'project.view') OR EXISTS (
    SELECT 1 FROM app.task_homes(ARRAY(
      SELECT home.task_id FROM app.task_project home
       WHERE home.project_id = project AND EXISTS (
         SELECT 1 FROM app.task_project seen
          WHERE seen.task_id = home.task_id AND seen.grants
            AND seen.project_id = ANY (ARRAY(SELECT app.places_with_permission('project.view')))))) h
     WHERE h.project_id = project)
$$;

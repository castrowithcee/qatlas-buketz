-- Required fields: a task needs a field as soon as one of its projects does, also one that the
-- acting account does not see. Such an account learns that a further project requires the field and
-- can fill it in, but neither which project nor how many.

-- What the projects of the tasks require. An archived field takes no new value, so it is not. No
-- definer and no search_path, which lets the planner put the body into the functions below. Hence
-- internal and not callable by the runtime role.
CREATE FUNCTION app.task_requirements() RETURNS TABLE (task_id uuid, project_id uuid, field_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT tp.task_id, tp.project_id, b.definition_id
    FROM app.task_project tp
    JOIN app.project_field b ON b.project_id = tp.project_id AND b.target = 'task' AND b.required
    JOIN app.field_definition d ON d.id = b.definition_id AND NOT d.archived
$$;
REVOKE EXECUTE ON FUNCTION app.task_requirements() FROM PUBLIC;

-- Of those tasks that the acting account sees. project_id is NULL for all hidden projects together.
CREATE FUNCTION app.required_task_fields(tasks uuid[])
  RETURNS TABLE (task_id uuid, field_id uuid, project_id uuid, missing boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT r.task_id, r.field_id,
         CASE WHEN r.project_id IN (SELECT app.places_with_permission('project.view'))
              THEN r.project_id END,
         NOT EXISTS (SELECT 1 FROM app.field_value v
                      WHERE v.task_id = r.task_id AND v.definition_id = r.field_id)
    FROM app.task_requirements() r
   WHERE r.task_id = ANY (tasks) AND app.has_task_permission(r.task_id, 'project.view')
$$;

-- The tasks of a project that lack a required field, as a set for the filter of its list.
CREATE FUNCTION app.incomplete_tasks(p uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id
    FROM app.task_project tp
    JOIN app.task t ON t.id = tp.task_id AND t.deleted_at IS NULL
   WHERE tp.project_id = p AND app.has_place_permission(p, 'project.view')
     AND EXISTS (SELECT 1 FROM app.task_requirements() r
                  WHERE r.task_id = t.id
                    AND NOT EXISTS (SELECT 1 FROM app.field_value v
                                     WHERE v.task_id = r.task_id AND v.definition_id = r.field_id))
$$;

-- A field that belongs to a hidden project alone, and through it its options, for whoever has to
-- fill it in. Only for the tasks a query names in this setting (withRequiredFields in
-- src/lib/fields/required.ts): the row names its project, so no list may show it.
CREATE POLICY field_definition_task_select ON app.field_definition FOR SELECT
  USING (id IN (SELECT r.field_id FROM app.required_task_fields(
           NULLIF(current_setting('buketz.required_fields_of', true), '')::uuid[]) r));

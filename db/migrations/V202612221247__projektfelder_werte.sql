-- project.edit changes the values of the fields of a project. Everything else about the project
-- stays with project.manage.

CREATE OR REPLACE FUNCTION app.can_change_field_value(task uuid, project uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN task IS NOT NULL THEN app.has_task_permission(task, 'project.edit')
              ELSE app.has_place_permission(project, 'project.edit') END
$$;

-- SELECT FOR UPDATE asks USING only. An editor can thus lock the project, but no row it writes
-- passes the check.
CREATE POLICY project_lock ON app.project FOR UPDATE
  USING (app.has_place_permission(id, 'project.edit'))
  WITH CHECK (false);

-- The values are part of the project, so changing them counts its version. Definer: the one
-- column an editor moves, and only by one. The trigger project_version sets the number.
CREATE FUNCTION app.count_project_version(p uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.project SET version = version + 1
   WHERE id = p AND app.has_place_permission(p, 'project.edit')
$$;

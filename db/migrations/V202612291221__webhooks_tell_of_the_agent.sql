-- As before, and the agent of a task. An event names it by its id, which everybody who sees the task learns.

CREATE OR REPLACE FUNCTION app.webhook_shows(account uuid, project uuid, field text, value jsonb, only_in uuid)
  RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF only_in <> project THEN
    RETURN false;
  ELSIF field IN ('created', 'deleted', 'restored', 'title', 'description', 'status', 'type', 'priority',
                  'milestone', 'labels', 'assignee', 'agent', 'planned', 'deadline',
                  'claim') THEN
    RETURN true;
  ELSIF field = 'attachments' THEN
    -- Not app.file_is_withheld, which lets whoever uploaded the file pass.
    RETURN only_in IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.file f WHERE f.id = (value ->> 'file')::uuid AND f.only_for IS NOT NULL);
  ELSIF field LIKE 'customFields.%' THEN
    RETURN EXISTS (
      SELECT 1 FROM app.field_definition d
       WHERE d.id = substr(field, 14)::uuid
         AND (d.project_id IS NULL OR app.account_has_place_permission(account, d.project_id, 'project.view')));
  ELSIF field IN ('blockedBy', 'blocks', 'parent', 'subtasks') THEN
    RETURN EXISTS (
      SELECT 1 FROM app.task t
       WHERE t.id = (value #>> '{}')::uuid AND t.deleted_at IS NULL
         AND app.account_has_task_permission(account, t.id, 'project.view', NULL));
  ELSIF field IN ('section', 'position') THEN
    RETURN value ->> 'project' = project::text;
  ELSIF field = 'projects' THEN
    RETURN value #>> '{}' = project::text;
  END IF;
  RETURN false;
END;
$$;

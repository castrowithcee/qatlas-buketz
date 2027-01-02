-- For the operations that change the projects of tasks: once the rows are as they shall be, every status and type is one
-- of the lists that apply to its task now.

-- Returns the tasks that changed, see app.fit_tasks_to_lists. Whoever moved a task may have no right to it afterwards, so
-- as app.record_task_changes it asks for the membership alone. It can only mend what does not fit.
CREATE FUNCTION app.fit_moved_tasks(tasks uuid[]) RETURNS SETOF uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.task t WHERE t.id = ANY (tasks) AND NOT app.is_workspace_member(t.workspace_id)) THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT app.fit_tasks_to_lists(tasks);
END;
$$;

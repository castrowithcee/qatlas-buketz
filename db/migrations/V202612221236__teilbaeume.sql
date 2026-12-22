-- Operations on a task together with everything below it: sharing, taking out of a project,
-- deleting and restoring. They change nothing unless the acting account may do it with every task,
-- so what it does not see has to be counted, but never named.

-- The task whose deletion took this one along, or itself. No reference: it lasts as long as the
-- task stays in the trash, and both leave it at the same time. NULL for what was deleted before.
ALTER TABLE app.task
  ADD COLUMN deleted_with uuid,
  ADD CHECK (deleted_at IS NOT NULL OR deleted_with IS NULL);

-- The tasks below root, at most as many as asked for, NULL for each that the acting account does
-- not see. A deleted task counts nowhere, so neither does what is still below it. Whoever changes
-- them holds app.lock_task_hierarchy.
CREATE FUNCTION app.task_subtree(root uuid, most integer) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE below (id) AS (
    SELECT root WHERE app.has_task_permission(root, 'project.view')
    UNION ALL
    SELECT c.id
      FROM below
      JOIN app.task_parent h ON h.parent_id = below.id
      JOIN app.task c ON c.id = h.task_id AND c.deleted_at IS NULL
  )
  SELECT CASE WHEN app.has_task_permission(id, 'project.view') THEN id END
    FROM below WHERE id <> root LIMIT most
$$;

-- The tasks below root that were deleted together with it, NULL for each that the acting account
-- may not restore. Only inside withTrash, like app.has_task_trash_permission.
CREATE FUNCTION app.tasks_deleted_with(root uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE below (id, deletion) AS (
    SELECT id, deleted_with FROM app.task WHERE id = root AND app.has_task_trash_permission(id)
    UNION ALL
    SELECT c.id, c.deleted_with
      FROM below
      JOIN app.task_parent h ON h.parent_id = below.id
      JOIN app.task c ON c.id = h.task_id AND c.deleted_with = below.deletion
  )
  SELECT CASE WHEN app.has_task_trash_permission(id) THEN id END FROM below WHERE id <> root
$$;

-- app.lock_assignee without waiting, for whoever holds a lock on a task already.
CREATE FUNCTION app.try_lock_assignee(account uuid) RETURNS boolean
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT pg_try_advisory_xact_lock(hashtextextended('task_assignee:' || account, 0)) $$;

-- As before, but for several tasks that changed together and are recorded on their own.
DROP FUNCTION app.record_neighbour_changes(uuid);
CREATE FUNCTION app.record_neighbour_changes(tasks uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.record_task_changes(ARRAY(
    SELECT n.id
      FROM (SELECT blocker_id FROM app.task_dependency WHERE task_id = ANY (tasks)
            UNION
            SELECT task_id FROM app.task_dependency WHERE blocker_id = ANY (tasks)
            UNION
            SELECT parent_id FROM app.task_parent WHERE task_id = ANY (tasks)
            UNION
            SELECT task_id FROM app.task_parent WHERE parent_id = ANY (tasks)) AS n (id)
     WHERE n.id <> ALL (tasks)));
END;
$$;

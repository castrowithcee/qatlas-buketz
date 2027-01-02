-- The same results as before, but with plans that also hold for thousands of tasks, even right after they came, when there
-- are no statistics of them yet.

CREATE OR REPLACE FUNCTION app.search_comments_moved() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  tasks uuid[];
  ids   uuid[];
BEGIN
  IF TG_TABLE_NAME = 'task' THEN
    -- Planned anew each time, see app.search_base_entries_changed.
    EXECUTE $sql$
      SELECT ARRAY(SELECT n.id FROM changed n JOIN before o ON o.id = n.id
                    WHERE (o.deleted_at IS NULL) <> (n.deleted_at IS NULL))
    $sql$ INTO tasks;
  ELSE
    tasks := ARRAY(SELECT DISTINCT c.task_id FROM changed c);
  END IF;
  SELECT array_agg(c.id) INTO ids FROM app.task_comment c WHERE c.task_id = ANY (tasks);
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('comment', ids);
  END IF;
  RETURN NULL;
END;
$$;

-- As before. Gives tasks that have another project now a status and a type of the lists there.
CREATE OR REPLACE FUNCTION app.fit_tasks_to_lists(tasks uuid[]) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = 'force_custom_plan'
AS $$
  WITH fitting AS (
    SELECT t.id, t.status_id AS old_status, t.type_id AS old_type,
           CASE WHEN s.list_id = p.status_list_id THEN s.id ELSE COALESCE(
             (SELECT x.id FROM app.task_status x
               WHERE x.list_id = p.status_list_id AND x.active AND x.category = s.category
               ORDER BY x.name <> s.name, x.position, x.id LIMIT 1),
             (SELECT x.id FROM app.task_status x
               WHERE x.list_id = p.status_list_id AND x.is_default_done AND s.category = 'discarded'))
           END AS new_status,
           CASE WHEN y.list_id = p.type_list_id THEN y.id ELSE
             (SELECT x.id FROM app.task_type x
               WHERE x.list_id = p.type_list_id AND x.active AND x.name = y.name
               ORDER BY x.position, x.id LIMIT 1) END AS new_type
      FROM app.task_homes(tasks) h
      JOIN app.project p ON p.id = h.project_id
     -- OFFSET 0: each by its id. Joined, every task could be compared with every other one, as few are expected here.
     CROSS JOIN LATERAL (
       SELECT x.id, x.status_id, x.type_id FROM app.task x WHERE x.id = h.task_id OFFSET 0) t
      JOIN app.task_status s ON s.id = t.status_id
      LEFT JOIN app.task_type y ON y.id = t.type_id
  ), changed AS (
    UPDATE app.task t SET status_id = f.new_status, type_id = f.new_type
      FROM fitting f
     WHERE t.id = f.id AND (f.old_status, f.old_type) IS DISTINCT FROM (f.new_status, f.new_type)
    RETURNING t.id, t.workspace_id, f.old_status, f.new_status, f.old_type, f.new_type
  ), told AS (
    INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value)
    SELECT c.id, c.workspace_id, e.field, to_jsonb(e.old), to_jsonb(e.new)
      FROM changed c
     CROSS JOIN LATERAL (VALUES (1, 'status', c.old_status, c.new_status),
                                (2, 'type', c.old_type, c.new_type)) AS e (number, field, old, new)
     WHERE e.old IS DISTINCT FROM e.new
     ORDER BY c.id, e.number
  )
  SELECT c.id FROM changed c
$$;

-- As before.
CREATE OR REPLACE FUNCTION app.task_subtree(root uuid, most integer) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE below (id) AS (
    SELECT root WHERE app.has_task_permission(root, 'project.view')
    UNION ALL
    SELECT c.id
      FROM below
      JOIN app.task_parent h ON h.parent_id = below.id
     -- OFFSET 0: only those below. Joined, the rights to every task there is could be checked.
     CROSS JOIN LATERAL (
       SELECT x.id, x.deleted_at FROM app.task x WHERE x.id = h.task_id OFFSET 0) c
     WHERE c.deleted_at IS NULL AND NOT app.is_concealed_task(c.id) AND NOT app.is_task_away(c.id)
  )
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM app.task_project tp
            WHERE tp.task_id = below.id AND tp.grants
              AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE
         ) THEN id END
    FROM below WHERE id <> root LIMIT most
$$;

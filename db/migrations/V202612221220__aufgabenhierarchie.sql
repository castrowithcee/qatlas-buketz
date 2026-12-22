-- Subtasks: a task has at most one parent, a task of the same workspace, and the parents form no
-- cycle. A table of its own instead of a column, so that the policy hides a parent from accounts
-- that do not see it, and so that the end of a parent in the trash leaves its subtasks as they are.

CREATE TABLE app.task_parent (
  task_id      uuid NOT NULL PRIMARY KEY,
  parent_id    uuid NOT NULL,
  workspace_id uuid NOT NULL,
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (parent_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  CHECK (task_id <> parent_id)
);
CREATE INDEX task_parent_parent_id_idx ON app.task_parent (parent_id);

-- No policy for writing: app.set_task_parent is the only way.
ALTER TABLE app.task_parent ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_parent_select ON app.task_parent FOR SELECT
  USING (app.has_task_permission(task_id, 'project.view')
         AND app.has_task_permission(parent_id, 'project.view'));

-- SECURITY DEFINER like the other helpers: they count hidden tasks, but return only a boolean or a
-- number, and only about tasks the acting account sees. A deleted task counts nowhere.

CREATE FUNCTION app.has_task_parent(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.view') AND EXISTS (
    SELECT 1 FROM app.task_parent h JOIN app.task p ON p.id = h.parent_id
     WHERE h.task_id = t AND p.deleted_at IS NULL
  )
$$;

CREATE FUNCTION app.count_hidden_subtasks(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*)::integer
    FROM app.task_parent h JOIN app.task c ON c.id = h.task_id AND c.deleted_at IS NULL
   WHERE h.parent_id = t AND app.has_task_permission(t, 'project.view')
     AND NOT app.has_task_permission(c.id, 'project.view')
$$;

CREATE FUNCTION app.count_open_subtasks(t uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*)::integer
    FROM app.task_parent h
    JOIN app.task c ON c.id = h.task_id AND c.deleted_at IS NULL
    JOIN app.task_status s ON s.id = c.status_id AND s.category = 'open'
   WHERE h.parent_id = t AND app.has_task_permission(t, 'project.view')
$$;

-- Whether t is root or lies below it. Follows hidden tasks, and deleted ones too, because
-- restoring brings them back.
CREATE FUNCTION app.task_is_within(t uuid, root uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE up (id) AS (
    SELECT t
    UNION
    SELECT h.parent_id FROM app.task_parent h JOIN up ON h.task_id = up.id
  )
  SELECT app.has_task_permission(t, 'project.view') AND app.has_task_permission(root, 'project.view')
     AND EXISTS (SELECT 1 FROM up WHERE id = root)
$$;

-- Two moves at the same time could close a cycle that neither of them sees, so the hierarchy of a
-- workspace changes one after the other. Take it before any lock on a task.
CREATE FUNCTION app.lock_task_hierarchy(ws uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('task_hierarchy:' || ws, 0)) $$;

-- Puts a task below another one, or below none with NULL, and writes the history of all of them.
-- Returns the former and the new parent, whose subtasks changed, and nothing when all stays as it
-- is. The former one may be hidden from the acting account: the result is only for
-- app.record_task_changes.
CREATE FUNCTION app.set_task_parent(t uuid, new_parent uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid := (SELECT workspace_id FROM app.task WHERE id = t);
  former uuid;
BEGIN
  PERFORM app.lock_task_hierarchy(ws);
  former := (SELECT parent_id FROM app.task_parent WHERE task_id = t);
  PERFORM 1 FROM app.task WHERE id = ANY (ARRAY[former, new_parent]) ORDER BY id FOR KEY SHARE;
  -- project.view as well, because app.task_is_within answers only with it.
  IF EXISTS (SELECT 1 FROM unnest(ARRAY[t, new_parent]) AS x (id)
              WHERE x.id IS NOT NULL AND NOT (app.has_task_permission(x.id, 'project.view')
                                              AND app.has_task_permission(x.id, 'project.edit'))) THEN
    RAISE EXCEPTION 'no permission to edit the task and its parent'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app.task_is_within(new_parent, t) THEN
    RAISE EXCEPTION 'the task would be below itself' USING ERRCODE = 'check_violation';
  END IF;
  -- Again: the worker may have deleted the former parent for good until its lock was free.
  former := (SELECT parent_id FROM app.task_parent WHERE task_id = t);
  IF former IS NOT DISTINCT FROM new_parent THEN
    RETURN '{}';
  END IF;
  DELETE FROM app.task_parent WHERE task_id = t;
  IF new_parent IS NOT NULL THEN
    INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES (t, new_parent, ws);
  END IF;
  INSERT INTO app.task_history (task_id, workspace_id, field, old_value, new_value)
  SELECT e.task, ws, e.field, to_jsonb(e.old), to_jsonb(e.new)
    FROM (VALUES (1, t, 'parent', former, NULL),
                 (2, t, 'parent', NULL, new_parent),
                 (3, former, 'subtasks', t, NULL),
                 (4, new_parent, 'subtasks', NULL, t)) AS e (number, task, field, old, new)
   WHERE e.task IS NOT NULL AND COALESCE(e.old, e.new) IS NOT NULL
   ORDER BY e.number;
  RETURN array_remove(ARRAY[former, new_parent], NULL);
END;
$$;

-- Like app.record_task_change, for several tasks that changed without being deleted.
CREATE FUNCTION app.record_task_changes(tasks uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.task x WHERE x.id = ANY (tasks) AND NOT app.is_workspace_member(x.workspace_id)) THEN
    RAISE EXCEPTION 'no member of the workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app.append_task_change(o.id, 'task', o.id, 'upsert', o.version)
     FROM (SELECT id, version FROM app.task
            WHERE id = ANY (tasks) AND deleted_at IS NULL ORDER BY id) o;
END;
$$;

-- As before, and also the parent and the subtasks: for them this task appears or disappears too.
CREATE OR REPLACE FUNCTION app.record_neighbour_changes(t uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.record_task_changes(ARRAY(
    SELECT blocker_id FROM app.task_dependency WHERE task_id = t
    UNION ALL
    SELECT task_id FROM app.task_dependency WHERE blocker_id = t
    UNION ALL
    SELECT parent_id FROM app.task_parent WHERE task_id = t
    UNION ALL
    SELECT task_id FROM app.task_parent WHERE parent_id = t));
END;
$$;

-- Dependencies between tasks of a workspace: task_id is blocked by blocker_id.
--
-- A dependency is only visible to accounts that see both tasks. To everybody else who sees one of
-- them it is a number, and counts for whether the task is blocked.

CREATE TABLE app.task_dependency (
  task_id          uuid        NOT NULL,
  blocker_id       uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, blocker_id),
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (blocker_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  CHECK (task_id <> blocker_id)
);
CREATE INDEX task_dependency_blocker_id_idx ON app.task_dependency (blocker_id);
CREATE INDEX task_dependency_created_by_idx ON app.task_dependency (created_by);
CREATE INDEX task_dependency_created_by_token_idx ON app.task_dependency (created_by_token);

-- SECURITY DEFINER like the other helpers: they count hidden dependencies, but return only a
-- boolean or a number, and only about tasks the acting account sees.

CREATE FUNCTION app.is_task_blocked(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_task_permission(t, 'project.view') AND EXISTS (
    SELECT 1 FROM app.task_dependency d
      JOIN app.task b ON b.id = d.blocker_id
      JOIN app.task_status s ON s.id = b.status_id
     WHERE d.task_id = t AND s.category = 'open'
  )
$$;

-- blockers: whether to count what blocks the task or what it blocks.
CREATE FUNCTION app.count_hidden_dependencies(t uuid, blockers boolean) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*)::integer FROM app.task_dependency d
   WHERE app.has_task_permission(t, 'project.view')
     AND ((blockers AND d.task_id = t AND NOT app.has_task_permission(d.blocker_id, 'project.view'))
       OR (NOT blockers AND d.blocker_id = t AND NOT app.has_task_permission(d.task_id, 'project.view')))
$$;

-- Whether t is blocked by other, directly or through further tasks, hidden ones included.
CREATE FUNCTION app.task_waits_for(t uuid, other uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE chain (id) AS (
    SELECT d.blocker_id FROM app.task_dependency d WHERE d.task_id = t
    UNION
    SELECT d.blocker_id FROM app.task_dependency d JOIN chain c ON d.task_id = c.id
  )
  SELECT app.has_task_permission(t, 'project.view') AND app.has_task_permission(other, 'project.view')
     AND EXISTS (SELECT 1 FROM chain WHERE id = other)
$$;

ALTER TABLE app.task_dependency ENABLE ROW LEVEL SECURITY;

CREATE POLICY task_dependency_select ON app.task_dependency FOR SELECT
  USING (app.has_task_permission(task_id, 'project.view')
         AND app.has_task_permission(blocker_id, 'project.view'));
CREATE POLICY task_dependency_insert ON app.task_dependency FOR INSERT
  WITH CHECK (
    app.has_task_permission(task_id, 'project.edit')
    AND app.has_task_permission(blocker_id, 'project.view')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
  );
CREATE POLICY task_dependency_delete ON app.task_dependency FOR DELETE
  USING (app.has_task_permission(task_id, 'project.edit')
         AND app.has_task_permission(blocker_id, 'project.view'));

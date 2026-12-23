-- Finding and counting tasks across all projects of a workspace (src/lib/tasks/workspace.ts).
--
-- Under row level security every task, label and value asks for its own visibility, which takes
-- seconds for all tasks of a large workspace. These views belong to the owner of the tables and ask
-- the same question for the whole set. They are no security barrier on purpose, because that would
-- keep conditions from the indexes just like a policy. The runtime role only queries them with
-- built-in operators. They hold what tasks are chosen, ordered and counted by. What is shown of a
-- task is read under its policies.

CREATE VIEW app.visible_task AS
  SELECT t.id, t.workspace_id, t.status_id, t.type_id, t.priority, t.assignee_id,
         t.deadline_date, t.deadline_at, t.milestone, t.created_at, t.updated_at,
         -- As app.is_task_blocked, hidden and deleted tasks counted in the same way.
         EXISTS (SELECT 1 FROM app.task_dependency d
                   JOIN app.task b ON b.id = d.blocker_id
                   JOIN app.task_status s ON s.id = b.status_id
                  WHERE d.task_id = t.id AND s.category = 'open' AND b.deleted_at IS NULL) AS blocked,
         EXISTS (SELECT 1 FROM app.task_claim c
                  WHERE c.task_id = t.id
                    AND app.claim_holds(c.task_id, c.created_by, c.created_by_token, c.expires_at)) AS claimed,
         -- As app.has_task_parent.
         EXISTS (SELECT 1 FROM app.task_parent h
                   JOIN app.task p ON p.id = h.parent_id
                  WHERE h.task_id = t.id AND p.deleted_at IS NULL) AS has_parent
    FROM app.task t
   WHERE t.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = t.id
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE);

CREATE VIEW app.visible_task_label AS
  SELECT l.task_id, l.label_id
    FROM app.task_label l
   WHERE EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = l.task_id
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE)
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = l.task_id AND x.deleted_at IS NOT NULL);

CREATE VIEW app.visible_task_value AS
  SELECT v.task_id, v.definition_id, v.text_value, v.number_value, v.date_value, v.boolean_value,
         v.option_id, v.option_ids, v.account_id
    FROM app.field_value v
   WHERE EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = v.task_id
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE)
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = v.task_id AND x.deleted_at IS NOT NULL);

-- Writing through a view would bypass the policies, and the default privileges allow it.
REVOKE ALL ON app.visible_task, app.visible_task_label, app.visible_task_value FROM buketz_app;
GRANT SELECT ON app.visible_task, app.visible_task_label, app.visible_task_value TO buketz_app;

-- As app.incomplete_tasks, for all tasks of a workspace that the acting account sees.
CREATE FUNCTION app.incomplete_workspace_tasks(ws uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT r.task_id
    FROM app.task_requirements() r
   WHERE EXISTS (SELECT 1 FROM app.task_project tp
                  WHERE tp.task_id = r.task_id AND tp.workspace_id = ws
                    AND (tp.project_id IN (SELECT app.places_with_permission('project.view'))) IS TRUE)
     AND NOT EXISTS (SELECT 1 FROM app.task x WHERE x.id = r.task_id AND x.deleted_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM app.field_value v
                      WHERE v.task_id = r.task_id AND v.definition_id = r.field_id)
$$;

-- The default order. The creation never changes, so it costs a write only once.
CREATE INDEX task_created_idx ON app.task (workspace_id, created_at, id) WHERE deleted_at IS NULL;

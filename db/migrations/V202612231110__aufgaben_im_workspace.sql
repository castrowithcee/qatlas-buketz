-- Finding and counting tasks across all projects of a workspace (src/lib/tasks/workspace.ts).
--
-- Under row level security every task, label and value asks for its own visibility, which takes
-- seconds for all tasks of a large workspace. These views belong to the owner of the tables and ask
-- the same question for the whole set. They are no security barrier on purpose, because that would
-- keep conditions from the indexes just like a policy. The runtime role only queries them with
-- built-in operators. They hold what tasks are chosen, ordered and counted by. What is shown of a
-- task is read under its policies.

-- The joins cost nothing where their column is not asked for, and one hash each where it is.
CREATE VIEW app.visible_task AS
  SELECT t.id, t.workspace_id, t.status_id, t.type_id, t.priority, t.assignee_id,
         t.deadline_date, t.deadline_at, t.milestone, t.created_at, t.updated_at,
         blocked.task_id IS NOT NULL AS blocked,
         claim.task_id IS NOT NULL AS claimed,
         parent.task_id IS NOT NULL AS has_parent,
         label.task_id IS NOT NULL AS has_label
    FROM app.task t
    -- As app.is_task_blocked, hidden and deleted tasks counted in the same way.
    LEFT JOIN (SELECT DISTINCT d.task_id
                 FROM app.task_dependency d
                 JOIN app.task b ON b.id = d.blocker_id
                 JOIN app.task_status s ON s.id = b.status_id
                WHERE s.category = 'open' AND b.deleted_at IS NULL) blocked ON blocked.task_id = t.id
    LEFT JOIN app.task_claim claim
           ON claim.task_id = t.id
          AND app.claim_holds(claim.task_id, claim.created_by, claim.created_by_token, claim.expires_at)
    -- As app.has_task_parent.
    LEFT JOIN (SELECT DISTINCT h.task_id
                 FROM app.task_parent h
                 JOIN app.task p ON p.id = h.parent_id
                WHERE p.deleted_at IS NULL) parent ON parent.task_id = t.id
    LEFT JOIN (SELECT DISTINCT l.task_id FROM app.task_label l) label ON label.task_id = t.id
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

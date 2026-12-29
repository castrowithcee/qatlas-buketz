-- What was deleted for good since the first of these migrations left its numbers behind.
LOCK TABLE app.task, app.project IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM app.task_number n
 WHERE NOT EXISTS (SELECT 1 FROM app.task t WHERE t.id = n.task_id)
    OR NOT EXISTS (SELECT 1 FROM app.project p WHERE p.id = n.project_id);

ALTER TABLE app.task_number
  -- Deferred like that of app.task_project, whose rows come before the task.
  ADD FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  ADD FOREIGN KEY (project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE;

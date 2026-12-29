-- Numbers the tasks from before in the order of their creation, those in the trash too. This may take a while. Without
-- foreign keys it locks no task, so everybody goes on working. The first project a task is in counts as its origin.
INSERT INTO app.task_number (project_id, number, task_id, workspace_id, is_origin)
  SELECT tp.project_id, row_number() OVER (PARTITION BY tp.project_id ORDER BY t.created_at, t.id), tp.task_id,
         tp.workspace_id,
         row_number() OVER (PARTITION BY tp.task_id ORDER BY tp.created_at, pl.area_id IS NOT NULL, tp.position) = 1
    FROM app.task_project tp
    JOIN app.task t ON t.id = tp.task_id
    JOIN app.place pl ON pl.id = tp.project_id
   WHERE NOT EXISTS (SELECT 1 FROM app.task_number n WHERE n.task_id = tp.task_id AND n.project_id = tp.project_id)
  ON CONFLICT DO NOTHING;

/**
 * SQL for what lies in a personal area, itself or in one of its projects, as far as the account sees
 * it. An export of the workspace leaves all of it out, also for those who see it.
 */
export const PRIVATE_PLACES =
  "SELECT pl.id FROM place pl WHERE pl.kind = 'personal' OR pl.area_id IS NOT NULL";

/** Whether the account sees the task in no project of the team. id is an SQL expression. */
export const isPrivateTaskSql = (id: string) =>
  `NOT EXISTS (SELECT 1 FROM task_project tx
                WHERE tx.task_id = ${id} AND tx.project_id NOT IN (${PRIVATE_PLACES}))`;

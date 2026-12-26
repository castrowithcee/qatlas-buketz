/**
 * SQL for what lies in a personal area, itself or in a project or base in it, as far as the account sees
 * it. An export of the workspace leaves all of it out, also for those who see it.
 */
export const PRIVATE_PLACES =
  "SELECT pl.id FROM place pl WHERE pl.kind = 'personal' OR pl.area_id IS NOT NULL";

/** Whether the account sees the task in no project of the team. id is an SQL expression. */
export const isPrivateTaskSql = (id: string) =>
  `NOT EXISTS (SELECT 1 FROM task_project tx
                WHERE tx.task_id = ${id} AND tx.project_id NOT IN (${PRIVATE_PLACES}))`;

/** What an export is about: the places of the team, or the own personal area with its projects. */
export type ExportScope = "team" | "own";

/** The personal areas that the acting account owns, with what is in them, as far as it sees them. */
const OWN_PLACES = `SELECT pl.id FROM place pl JOIN personal pe ON pe.id = COALESCE(pl.area_id, pl.personal_id)
  WHERE pe.owner_id = app.acting_account()`;

/** SQL: whether the export is about this place. id is an SQL expression. */
export const inScopeSql = (scope: ExportScope, id: string) =>
  scope === "own"
    ? `${id} IN (${OWN_PLACES})`
    : `${id} NOT IN (${PRIVATE_PLACES})`;

/**
 * SQL: whether the task is part of the export. An own project that only shows a task of the team does
 * not count, the export only names that one.
 */
export const isTaskInScopeSql = (scope: ExportScope, id: string) =>
  scope === "own"
    ? `EXISTS (SELECT 1 FROM task_project tx
                WHERE tx.task_id = ${id} AND tx.grants AND ${inScopeSql(scope, "tx.project_id")})`
    : `NOT (${isPrivateTaskSql(id)})`;

/** SQL: whether the export may name this other task that the account sees, by its id alone. */
export const mayNameTaskSql = (scope: ExportScope, id: string) =>
  scope === "own" ? "true" : `NOT (${isPrivateTaskSql(id)})`;

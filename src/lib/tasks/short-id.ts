import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";

/**
 * Short ids like WEB-12: the code of a project and the number the task has there. A task gets a number in
 * every project it comes into and keeps all of them, see app.task_number. Row level security shows a number
 * only to whoever sees its project and the task, so a hidden one is like one that does not exist.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * SQL for the short id of a task that the actor sees: the one of the project it was created in, also when it
 * left it, and where that is hidden the one of the first other project of the task, those with rights ahead.
 * counts: SQL for a further condition on the id of a project whose number may be named.
 */
export const shortIdSql = (
  taskId: string,
  counts: (projectId: string) => string = () => "true",
) =>
  `(SELECT np.code || '-' || tn.number
      FROM task_number tn
      JOIN project np ON np.id = tn.project_id
      LEFT JOIN task_project ntp ON ntp.task_id = tn.task_id AND ntp.project_id = tn.project_id
     WHERE tn.task_id = ${taskId} AND (tn.is_origin OR ntp.task_id IS NOT NULL) AND ${counts("tn.project_id")}
     ORDER BY tn.is_origin DESC, ntp.grants DESC, ntp.created_at, tn.project_id
     LIMIT 1)`;

// Longer numbers would leave the range of the column.
const SHORT_ID = /^(?:([A-Z0-9]{2,6})-)?([1-9]\d{0,8})$/i;

/** Code in capitals and number, the code empty for a number alone. Null for anything else. */
export function parseShortId(
  text: string,
): { code: string; number: number } | null {
  const found = SHORT_ID.exec(text.trim());
  return (
    found && { code: found[1]?.toUpperCase() ?? "", number: Number(found[2]) }
  );
}

/** Where a short id is looked up. */
export type ShortIdScope = {
  /** Only in this workspace, otherwise in all that the actor reaches. */
  workspaceId?: string;
  /**
   * The project in which a number without a code counts. Without it such a number finds nothing. Of several
   * tasks that one text fits, the one with this number here is meant.
   */
  projectId?: string;
  /** Only what is in the trash, for a query inside withTrash. Otherwise nothing of that. */
  deleted?: boolean;
};

export type ShortIdMatch = {
  taskId: string;
  title: string;
  /** What the task is called today, which may be another short id. */
  shortId: string;
  /** The project whose number was asked for. */
  project: { id: string; name: string };
  workspace: { id: string; name: string };
};

/**
 * The tasks that each of the short ids leads to, by the text as given. Those of a former code of a project and of a
 * project that the task left count too. What the actor does not see is left out like what does not exist.
 */
export async function selectByShortId(
  client: PoolClient,
  shortIds: string[],
  { workspaceId, projectId, deleted = false }: ShortIdScope = {},
): Promise<Map<string, ShortIdMatch[]>> {
  const wanted = [...new Set(shortIds)].flatMap((text) => {
    const parsed = parseShortId(text);
    return parsed ? [{ text, ...parsed }] : [];
  });
  const found = new Map<string, ShortIdMatch[]>();
  if (
    wanted.length === 0 ||
    [workspaceId, projectId].some((id) => id !== undefined && !UUID.test(id))
  ) {
    return found;
  }
  const { rows } = await client.query<{ index: number; match: ShortIdMatch }>(
    `WITH wanted AS (
       SELECT * FROM unnest($1::text[], $2::integer[]) WITH ORDINALITY AS w (code, number, place)
     ), named AS (
       SELECT w.place, n.task_id, n.project_id
         FROM wanted w
         JOIN project_code c ON c.code = w.code
         JOIN task_number n ON n.project_id = c.project_id AND n.number = w.number
        WHERE $3::uuid IS NULL OR c.workspace_id = $3::uuid
       UNION ALL
       SELECT w.place, n.task_id, n.project_id
         FROM wanted w JOIN task_number n ON n.number = w.number
        WHERE w.code = '' AND n.project_id = $4::uuid
     )
     SELECT DISTINCT ON (d.place, t.id) d.place::integer - 1 AS index,
            json_build_object(
              'taskId', t.id, 'title', t.title, 'shortId', ${shortIdSql("t.id")},
              'project', json_build_object('id', p.id, 'name', p.name),
              'workspace', json_build_object('id', ws.id, 'name', ws.name)) AS match
       FROM named d
       JOIN task t ON t.id = d.task_id AND (t.deleted_at IS NOT NULL) = $5
       JOIN project p ON p.id = d.project_id
       JOIN workspace ws ON ws.id = t.workspace_id
      ORDER BY d.place, t.id, p.id IS DISTINCT FROM $4::uuid, p.id`,
    [
      wanted.map(({ code }) => code),
      wanted.map(({ number }) => number),
      workspaceId ?? null,
      projectId ?? null,
      deleted,
    ],
  );
  for (const { index, match } of rows) {
    const { text } = wanted[index]!;
    found.set(text, [...(found.get(text) ?? []), match]);
  }
  return found;
}

export type ResolvedShortId =
  | { status: "found"; task: ShortIdMatch }
  /** Also for one that the actor does not see and for what is no short id. */
  | { status: "not_found" }
  /** Several workspaces, or the team and a personal area, use the code. */
  | { status: "ambiguous"; tasks: ShortIdMatch[] };

/** What one of the texts of selectByShortId means in the same scope. */
export function toResolved(
  tasks: ShortIdMatch[] = [],
  { projectId }: ShortIdScope = {},
): ResolvedShortId {
  const own = projectId?.toLowerCase();
  const here = tasks.filter(({ project }) => project.id === own);
  const [task, ...others] = here.length > 0 ? here : tasks;
  if (!task) return { status: "not_found" };
  return others.length > 0
    ? { status: "ambiguous", tasks }
    : { status: "found", task };
}

/** The one task that a short id leads to. */
export function resolveShortId(
  actor: Actor,
  shortId: string,
  scope?: ShortIdScope,
): Promise<ResolvedShortId> {
  return withActingAccount(actor, async (client) =>
    toResolved(
      (await selectByShortId(client, [shortId], scope)).get(shortId),
      scope,
    ),
  );
}

/** The short ids of tasks as the actor sees them, by the ids. A hidden task has none. */
export async function selectShortIds(
  client: PoolClient,
  taskIds: string[],
): Promise<Map<string, string>> {
  if (taskIds.length === 0) return new Map();
  const { rows } = await client.query<{ id: string; shortId: string | null }>(
    `SELECT x.id, ${shortIdSql("x.id")} AS "shortId" FROM unnest($1::uuid[]) AS x (id)`,
    [[...new Set(taskIds)]],
  );
  return new Map(
    rows.flatMap(({ id, shortId }) => (shortId ? [[id, shortId]] : [])),
  );
}

import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { compareDocuments, type Comparison } from "@/lib/diff";
import {
  prepareTaskChange,
  type PreparedTaskChange,
} from "./description-write";
import { storeTaskChange, type ChangeTaskResult } from "./index";
import { entryActor, instant, isNewActor, type EntryActor } from "./sql";

/**
 * The earlier versions of title and description. The database writes one with every new title, for a
 * description see description-version.ts. Nobody changes one afterwards. Reading needs
 * project.history in one of the projects of the task, restoring also project.edit.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TaskVersion = {
  /** Counts from 1 per task. Not the version of the task. */
  number: number;
  title: string;
  /** Markdown, untrusted. */
  description: string;
  /** Who wrote it last and when; both null for a text from before that was recorded. */
  author: EntryActor | null;
  /** Everybody who changed something since the version before, in the order they began. */
  actors: EntryActor[];
  createdAt: string | null;
};

export const VERSION_COLUMNS = `v.number, v.title, v.description,
  CASE WHEN v.created_at IS NOT NULL THEN ${entryActor("v")} END AS author,
  (SELECT COALESCE(json_agg(${entryActor("a", "account_id")} ORDER BY a.position), '[]'::json)
     FROM task_version_actor a WHERE a.task_id = v.task_id AND a.number = v.number
      AND ${isNewActor("task_version_actor", "task_id")}) AS actors,
  ${instant("v.created_at")} AS "createdAt"`;

type Refused = { status: "not_found" | "forbidden" };

/** Null when the actor may see the versions of the task. */
async function refuseHistory(
  client: PoolClient,
  taskId: string,
): Promise<Refused | null> {
  const access = await client.query<{ allowed: boolean }>(
    `SELECT app.has_task_permission(id, 'project.history') AS allowed
       FROM task WHERE id = $1`,
    [taskId],
  );
  if (!access.rows[0]) return { status: "not_found" };
  return access.rows[0].allowed ? null : { status: "forbidden" };
}

async function selectVersion(
  client: PoolClient,
  taskId: string,
  number: number,
): Promise<TaskVersion | undefined> {
  const result = await client.query<TaskVersion>(
    `SELECT ${VERSION_COLUMNS} FROM task_version v WHERE v.task_id = $1 AND v.number = $2`,
    [taskId, number],
  );
  return result.rows[0];
}

export type ListVersionsResult =
  { status: "ok"; items: TaskVersion[]; next: number | null } | Refused;

/** The versions of a task, oldest first or backwards. after is the number of a version. */
export function listVersions(
  actor: Actor,
  taskId: string,
  input: { descending: boolean; limit: number; after: number | null },
): Promise<ListVersionsResult> {
  if (!UUID.test(taskId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const refused = await refuseHistory(client, taskId);
    if (refused) return refused;
    const [compare, direction] = input.descending
      ? ["<", "DESC"]
      : [">", "ASC"];
    const result = await client.query<TaskVersion>(
      `SELECT ${VERSION_COLUMNS} FROM task_version v
        WHERE v.task_id = $1 AND ($2::integer IS NULL OR v.number ${compare} $2)
        ORDER BY v.number ${direction}
        LIMIT $3`,
      [taskId, input.after, input.limit + 1],
    );
    const items = result.rows.slice(0, input.limit);
    return {
      status: "ok" as const,
      items,
      next: result.rows.length > input.limit ? items.at(-1)!.number : null,
    };
  });
}

export type GetVersionResult = { status: "ok"; version: TaskVersion } | Refused;

export function getVersion(
  actor: Actor,
  taskId: string,
  number: number,
): Promise<GetVersionResult> {
  if (!UUID.test(taskId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const refused = await refuseHistory(client, taskId);
    if (refused) return refused;
    const version = await selectVersion(client, taskId, number);
    return version
      ? { status: "ok" as const, version }
      : { status: "not_found" as const };
  });
}

export type CompareVersionsResult =
  ({ status: "ok"; from: number; to: number } & Comparison) | Refused;

export function compareVersions(
  actor: Actor,
  taskId: string,
  from: number,
  to: number,
): Promise<CompareVersionsResult> {
  if (!UUID.test(taskId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const refused = await refuseHistory(client, taskId);
    if (refused) return refused;
    const before = await selectVersion(client, taskId, from);
    const after = await selectVersion(client, taskId, to);
    if (!before || !after) return { status: "not_found" as const };
    const document = ({ title, description }: TaskVersion) => ({
      title,
      body: description,
    });
    return {
      status: "ok" as const,
      from,
      to,
      ...compareDocuments(document(before), document(after), {
        before: `version ${from}`,
        after: `version ${to}`,
      }),
    };
  });
}

/**
 * Gives the task the title and description of a version again, as a change like any other for
 * storeTaskChange: status and fields stay. version is that of the task the restoring is based on.
 */
export async function prepareRestoredVersion(
  actor: Actor,
  taskId: string,
  number: number,
  version: number,
): Promise<{ status: "prepared"; change: PreparedTaskChange } | Refused> {
  // A version never changes, so it may be read before the transaction of the change.
  const found = await getVersion(actor, taskId, number);
  if (found.status !== "ok") return found;
  const { title, description } = found.version;
  return {
    status: "prepared",
    change: await prepareTaskChange(
      actor,
      taskId,
      { title, description, version },
      // Also what others wrote since the version of the task arose is to be replaced.
      { base: "current", savesNow: true, restores: true },
    ),
  };
}

/** Both steps of restoring a version. */
export async function restoreVersion(
  actor: Actor,
  taskId: string,
  number: number,
  version: number,
): Promise<ChangeTaskResult> {
  const prepared = await prepareRestoredVersion(actor, taskId, number, version);
  if (prepared.status !== "prepared") return prepared;
  // The other answers are only for a change that names the revision of the description.
  return (await storeTaskChange(actor, prepared.change)) as ChangeTaskResult;
}

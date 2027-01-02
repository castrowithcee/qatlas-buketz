import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withSharedTransaction } from "@/lib/db";
import { managementDenied } from "@/lib/fields/definitions";
import {
  deleteCatalogEntry,
  type DeleteEntryResult,
  type EntryDeletion,
} from "./delete-entry";
import {
  changeCatalogEntry,
  createCatalogEntry,
  lockCatalog,
  type CatalogEntryChange,
  type ChangeEntryResult,
  type CreateEntryResult,
  type NewCatalogEntry,
} from "./index";
import { createEntryList, KINDS } from "./lists";
import type { ListedCatalog } from "./rules";

/** Changes an entry of a list of the workspace for one project alone. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProjectEdit =
  | { add: Extract<NewCatalogEntry, { catalog: ListedCatalog }> }
  /** Ids and version as in the list of the workspace. */
  | { entryId: string; change: CatalogEntryChange }
  | { entryId: string; deletion: EntryDeletion };

export type EditForProjectResult =
  | CreateEntryResult
  | ChangeEntryResult
  | DeleteEntryResult
  | {
      status:
        /** The project uses another list by now. */
        | "other_list"
        /** The list of the project does not apply to the task. Says nothing about why. */
        | "not_at_task";
    };

class Refused extends Error {
  constructor(readonly result: EditForProjectResult) {
    super(result.status);
  }
}

/**
 * Gives the project a list for itself that begins as `listId`, the one it uses, and makes the change there. Its tasks
 * keep what they have, see createEntryList. All or nothing: a refused change leaves no list behind. With `taskId` also
 * nothing when the list would not apply to that task, which the actor cannot know of a project it does not see.
 */
export async function editForProject(
  actor: Actor,
  projectId: string,
  catalog: ListedCatalog,
  input: { listId: string; taskId?: string; edit: ProjectEdit },
): Promise<EditForProjectResult> {
  const { taskId } = input;
  if (!UUID.test(projectId)) return { status: "not_found" };
  if (taskId !== undefined && !UUID.test(taskId)) {
    return { status: "not_found" };
  }
  try {
    return await withSharedTransaction(actor, (client) =>
      editInCopy(client, actor, projectId, catalog, input),
    );
  } catch (error) {
    // Thrown, so that the transaction takes the new list back.
    if (error instanceof Refused) return error.result;
    throw error;
  }
}

const DONE: EditForProjectResult["status"][] = [
  "created",
  "changed",
  "deleted",
  "deactivated",
];

async function editInCopy(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  catalog: ListedCatalog,
  { listId, taskId, edit }: Parameters<typeof editForProject>[3],
): Promise<EditForProjectResult> {
  const { lists, entries } = KINDS[catalog];
  const home = await client.query<{ workspaceId: string }>(
    `SELECT workspace_id AS "workspaceId" FROM project WHERE id = $1`,
    [projectId],
  );
  const workspaceId = home.rows[0]?.workspaceId;
  if (!workspaceId) return { status: "not_found" };
  // In front of what is read: whoever gives the project another list holds it as well.
  await lockCatalog(client, workspaceId, catalog);
  const denied = await managementDenied(client, actor, workspaceId, projectId);
  if (denied) return { status: denied };
  const used = await client.query<{ id: string; name: string }>(
    `SELECT l.id, l.name FROM project p JOIN ${lists} l ON l.id = p.${lists}_id
      WHERE p.id = $1 AND l.project_id IS NULL`,
    [projectId],
  );
  const shared = used.rows[0];
  if (shared?.id !== listId.toLowerCase()) return { status: "other_list" };

  if ("entryId" in edit) {
    const { rows } = UUID.test(edit.entryId)
      ? await client.query<{ version: number }>(
          `SELECT version FROM ${entries} WHERE id = $1 AND list_id = $2`,
          [edit.entryId, shared.id],
        )
      : { rows: [] };
    if (!rows[0]) return { status: "not_found" };
    const currentVersion = rows[0].version;
    const { version } = "change" in edit ? edit.change : edit.deletion;
    if (currentVersion !== version) {
      return { status: "version_conflict", currentVersion };
    }
  }

  const made = await createEntryList(actor, workspaceId, catalog, {
    name: shared.name,
    projectId,
  });
  if (made.status !== "created") {
    throw new Refused({
      status: made.status === "forbidden" ? "forbidden" : "not_found",
    });
  }
  const copyId = made.list.id;
  const result =
    "add" in edit
      ? await createCatalogEntry(actor, workspaceId, {
          ...edit.add,
          listId: copyId,
        })
      : await changeCopy(client, actor, workspaceId, catalog, {
          ...{ from: shared.id, to: copyId },
          ...edit,
        });
  if (!DONE.includes(result.status)) throw new Refused(result);
  if (taskId !== undefined) {
    const { rows } = await client.query<{ id: string }>(
      `SELECT ${lists}_id AS id FROM app.task_lists(ARRAY[$1::uuid])`,
      [taskId],
    );
    if (rows[0]?.id !== copyId) throw new Refused({ status: "not_at_task" });
  }
  return result;
}

/** The same change for the copies of the entry and of the one it goes behind or gives way to. */
async function changeCopy(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
  {
    from,
    to,
    ...edit
  }: { from: string; to: string } & Extract<ProjectEdit, { entryId: string }>,
): Promise<ChangeEntryResult | DeleteEntryResult> {
  const { entries } = KINDS[catalog];
  const other =
    "change" in edit ? edit.change.after : edit.deletion.replaceWith;
  // A copy has the place and name of its original.
  const { rows } = await client.query<{
    original: string;
    id: string;
    version: number;
  }>(
    `SELECT o.id AS original, c.id, c.version FROM ${entries} o
       JOIN ${entries} c ON c.list_id = $2 AND c.position = o.position AND c.name = o.name
      WHERE o.list_id = $1 AND o.id = ANY ($3::uuid[])`,
    [from, to, [edit.entryId, other].filter((id) => id && UUID.test(id))],
  );
  const copyOf = (id: string) =>
    rows.find(({ original }) => original === id.toLowerCase());
  const copy = copyOf(edit.entryId);
  if (!copy) return { status: "not_found" };
  const { version } = copy;
  // One that is not in the list has no copy and is refused there.
  const its = other && (copyOf(other)?.id ?? other);
  const at = [actor, workspaceId, catalog, copy.id] as const;
  return "change" in edit
    ? changeCatalogEntry(...at, {
        ...edit.change,
        version,
        ...(its && { after: its }),
      })
    : deleteCatalogEntry(...at, { version, replaceWith: its });
}

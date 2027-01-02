import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { managementDenied } from "@/lib/fields/definitions";
import type { AdministrationDenied } from "@/lib/permissions";
import {
  hasOtherActiveOpenStatus,
  isMember,
  lockCatalog,
  recordEntries,
  selectEntry,
  selectHome,
  toEntry,
  type CatalogEntry,
} from "./index";
import { KINDS, recordLists, type Done } from "./lists";
import type { ListedCatalog } from "./rules";

/** Deleting a single status or task type. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Undeletable = {
  status:
    | AdministrationDenied
    /** The checkbox sets it. The default has to move to another status before. */
    | "default_done"
    /** No other active status of the category open is left in the list. */
    | "last_open";
};

/** The entry when the actor may delete it. For one project alone it needs the right of that project. */
async function selectDeletable(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
  entryId: string,
  forProject?: string,
): Promise<
  | { status: "ok"; entry: CatalogEntry; home: string | null; listId: string }
  | Undeletable
> {
  const found = UUID.test(entryId)
    ? await selectEntry(client, workspaceId, catalog, entryId)
    : null;
  const home = found
    ? await selectHome(client, workspaceId, catalog, found.ownerId)
    : null;
  // Seen at a task alone, whose project stays unknown.
  if (home === undefined) return { status: "forbidden" };
  const at = [client, actor, workspaceId] as const;
  const denied = await managementDenied(...at, forProject ?? home);
  if (denied) return { status: denied };
  if (!found) return { status: "not_found" };
  if (found.isDefaultDone) return { status: "default_done" };
  if (
    found.active &&
    found.category === "open" &&
    !(await hasOtherActiveOpenStatus(client, found.ownerId, found.id))
  ) {
    return { status: "last_open" };
  }
  return { status: "ok", entry: toEntry(found), home, listId: found.ownerId };
}

/** What its tasks can have instead: the other active entries of its list, for a status those of its category. */
const selectReplacements = async (
  client: PoolClient,
  catalog: ListedCatalog,
  listId: string,
  { id, category }: CatalogEntry,
): Promise<{ id: string; name: string }[]> =>
  (
    await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM ${KINDS[catalog].entries}
        WHERE list_id = $1 AND id <> $2 AND active ${catalog === "statuses" ? "AND category = $3" : ""}
        ORDER BY position, id`,
      [listId, id, ...(catalog === "statuses" ? [category] : [])],
    )
  ).rows;

export type EntryDeletionPreview = {
  /** All that have it, also in the trash and those that the actor does not see. */
  tasks: number;
  replacements: { id: string; name: string }[];
};

/**
 * What deleting the entry is about. With `projectId` for that project alone, which uses the list of the entry, see
 * editForProject. Changes nothing.
 */
export function previewEntryDeletion(
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
  entryId: string,
  projectId?: string,
): Promise<{ status: "ok"; preview: EntryDeletionPreview } | Undeletable> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await isMember(client, workspaceId)) ||
      (projectId !== undefined && !UUID.test(projectId))
    ) {
      return { status: "not_found" as const };
    }
    const found = await selectDeletable(
      ...([client, actor, workspaceId, catalog, entryId] as const),
      projectId,
    );
    if (found.status !== "ok") return found;
    const { kind } = KINDS[catalog];
    const counted = await client.query<{ tasks: number | null }>(
      projectId === undefined
        ? "SELECT app.count_entry_tasks($1, $2) AS tasks"
        : "SELECT (SELECT c.tasks FROM app.count_listed_tasks($1) c WHERE c.entry_id = $2) AS tasks",
      [projectId ?? kind, found.entry.id],
    );
    return {
      status: "ok" as const,
      preview: {
        tasks: counted.rows[0]!.tasks ?? 0,
        replacements: await selectReplacements(
          ...([client, catalog, found.listId, found.entry] as const),
        ),
      },
    };
  });
}

/** What deleting takes: with `replaceWith` all that has the entry gets that one before, null is no type. */
export type EntryDeletion = { version: number; replaceWith?: string | null };

export type DeleteEntryResult =
  | { status: "deleted" }
  /** Something still has or names it: it stays readable there and cannot be chosen anew. */
  | { status: "deactivated"; entry: CatalogEntry }
  | Undeletable
  /** Not another active entry of its list, or a status of another category. */
  | { status: "invalid_replacement" }
  | VersionConflict;

/**
 * Deletes a status or type. Tasks that get the replacement tell it in their history, and saved views follow it. What is
 * still in use afterwards is only deactivated, also when that is somewhere the actor does not see.
 */
export function deleteCatalogEntry(
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
  entryId: string,
  { version, replaceWith }: EntryDeletion,
): Promise<DeleteEntryResult> {
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    await lockCatalog(client, workspaceId, catalog);
    const at = [client, actor, workspaceId, catalog, entryId] as const;
    const found = await selectDeletable(...at);
    if (found.status !== "ok") return found;
    const { entry, home, listId } = found;
    // Not lockVersion: others may hold a task while they wait for the key of the entry. The catalog is locked.
    if (entry.version !== version) {
      return {
        status: "version_conflict" as const,
        currentVersion: entry.version,
      };
    }
    const instead = replaceWith?.toLowerCase() ?? null;
    if (replaceWith !== undefined) {
      const isPossible =
        instead === null
          ? catalog === "task-types"
          : (await selectReplacements(client, catalog, listId, entry)).some(
              ({ id }) => id === instead,
            );
      if (!isPossible) return { status: "invalid_replacement" as const };
    }
    const { rows } = await client.query<
      Omit<Done, "lists"> & { deleted: boolean }
    >(
      "SELECT deleted, tasks, views FROM app.delete_catalog_entry($1, $2, $3, $4)",
      [KINDS[catalog].kind, entry.id, replaceWith !== undefined, instead],
    );
    const { deleted, tasks, views } = rows[0]!;
    const left = deleted
      ? null
      : (await selectEntry(client, workspaceId, catalog, entry.id))!;
    await recordEntries(
      client,
      { workspaceId, projectId: home },
      catalog,
      [left ?? entry],
      deleted ? "delete" : "upsert",
    );
    await recordLists(client, workspaceId, catalog, {
      ...{ lists: [], tasks, views },
    });
    return left
      ? { status: "deactivated" as const, entry: toEntry(left) }
      : { status: "deleted" as const };
  });
}

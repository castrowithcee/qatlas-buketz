import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  addProjectList,
  selectWorkspaceLists,
  setProjectLists,
  type ListEntry,
  type ListWithEntries,
  type ProjectCatalogs,
} from "@/lib/catalogs/lists";
import { LISTED_CATALOGS, type ListedCatalog } from "@/lib/catalogs/rules";
import { findEntry, isSameName } from "./match";
import type { PartCatalogs } from "./parts";

/**
 * The statuses and types of a project in a template and in what is made of it. Saving puts everything in the terms of
 * the lists that the project uses, because every member sees the template and a task can have an entry of a list that
 * only a hidden project has. A new project uses lists of the workspace where they fit and otherwise gets its own, which
 * takes no right but the one to create it. Lists of other projects are never looked at.
 */

/** What stands for each of these statuses and types among the active ones of the project. Null when nothing does. */
export async function selectStandIns(
  client: PoolClient,
  ids: string[],
  { statuses, taskTypes }: ProjectCatalogs,
): Promise<
  { kind: ListedCatalog; id: string; name: string; to: string | null }[]
> {
  const { rows } = await client.query<{
    kind: ListedCatalog;
    id: string;
    name: string;
    to: string | null;
  }>(
    `SELECT 'statuses' AS kind, s.id, s.name, app.status_in_list(s.id, $2) AS "to"
       FROM task_status s WHERE s.id = ANY ($1::uuid[])
     UNION ALL
     SELECT 'task-types', y.id, y.name, app.type_in_list(y.id, $3) FROM task_type y WHERE y.id = ANY ($1::uuid[])
     ORDER BY kind, name, id`,
    [ids, statuses.listId, taskTypes.listId],
  );
  const active = new Set(
    [...statuses.entries, ...taskTypes.entries].map(({ id }) => id),
  );
  return rows.map((row) => ({
    ...row,
    to: row.to !== null && active.has(row.to) ? row.to : null,
  }));
}

/** What a template has of one of the lists, or only what it names when it was saved with format 1. */
export type SavedList = {
  original: { id: string; name: string } | null;
  entries: ListEntry[];
};

/** The one of the list for that of the template: itself, or one of its name and category. */
export const findListed = (
  entry: ListEntry,
  entries: readonly ListEntry[],
): string | null =>
  findEntry(
    entry,
    entries.filter(({ category }) => category === entry.category),
  );

/**
 * The list of the workspace to use, null when none fits. lists: of the workspace, the default one in front. used: ids that
 * the template names.
 */
export function chooseList(
  { original, entries }: SavedList,
  lists: readonly ListWithEntries[],
  used: ReadonlySet<string>,
): ListWithEntries | null {
  const named = entries.filter(({ id }) => used.has(id));
  const fits = (list: ListWithEntries) =>
    named.every((entry) => findListed(entry, list.entries) !== null);
  if (!original) return lists.find(fits) ?? null;
  const isSame = (list: ListWithEntries) =>
    list.entries.length === entries.length &&
    list.entries.every(
      ({ name, category, isDefaultDone = false }, i) =>
        isSameName(name, entries[i]!.name) &&
        category === entries[i]!.category &&
        isDefaultDone === (entries[i]!.isDefaultDone ?? false),
    );
  return (
    lists.find((list) => list.id === original.id && fits(list)) ??
    lists.find(isSame) ??
    null
  );
}

/** What an own list of the new project begins with: that of the template, or the default one with what it lacks. */
export function ownList(
  { original, entries }: SavedList,
  first: ListWithEntries,
  used: ReadonlySet<string>,
): Omit<ListWithEntries, "id"> {
  if (original) return { name: original.name, entries };
  const all = [...first.entries];
  for (const entry of entries) {
    if (used.has(entry.id) && !findListed(entry, all)) all.push(entry);
  }
  return { name: first.name, entries: all };
}

/**
 * Gives a project that was just made its lists, and returns their entries by those of the template. The caller has held
 * both catalogs since before it made the project, so no list changes or goes meanwhile.
 */
export async function giveLists(
  client: PoolClient,
  actor: Actor,
  at: { workspaceId: string; projectId: string },
  { lists: originals, statuses, taskTypes }: PartCatalogs,
  used: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  const taken: Partial<Record<ListedCatalog, string>> = {};
  for (const catalog of LISTED_CATALOGS) {
    const saved: SavedList = {
      original: originals?.[catalog] ?? null,
      entries: catalog === "statuses" ? statuses : taskTypes,
    };
    const lists = await selectWorkspaceLists(client, at.workspaceId, catalog);
    const chosen = chooseList(saved, lists, used);
    const list = chosen ?? ownList(saved, lists[0]!, used);
    const made = new Map(
      chosen ? [] : list.entries.map(({ id }) => [id, randomUUID() as string]),
    );
    for (const entry of saved.entries) {
      const id = findListed(entry, list.entries);
      if (id !== null) ids.set(entry.id, made.get(id) ?? id);
    }
    if (chosen) {
      // A new project has the default ones.
      if (chosen !== lists[0]) taken[catalog] = chosen.id;
      continue;
    }
    taken[catalog] = randomUUID();
    await addProjectList(client, at, catalog, {
      ...{ id: taken[catalog], name: list.name },
      entries: list.entries.map((it) => ({ ...it, id: made.get(it.id)! })),
    });
  }
  if (Object.keys(taken).length > 0) {
    const { rows } = await client.query<{ version: number }>(
      "SELECT version FROM project WHERE id = $1",
      [at.projectId],
    );
    const { version } = rows[0]!;
    const given = await setProjectLists(actor, at.projectId, {
      ...{ version, ...taken },
    });
    if (given.status !== "changed") {
      throw new Error(`The project got no lists: ${given.status}`);
    }
  }
  return ids;
}

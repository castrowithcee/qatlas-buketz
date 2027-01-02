import { z } from "zod";
import type { ApiErrorBody } from "@/lib/api/errors";
import { ApiRefusal, type Api } from "./api";
import type { Named } from "./params";

/** The statuses, types and labels of a workspace: their names for ids, and the ids for names that a caller gives. */

export type CatalogName = "statuses" | "task-types" | "labels";
const ONE: Record<CatalogName, string> = {
  statuses: "status",
  "task-types": "type",
  labels: "label",
};

const refuse = (
  field: string,
  message: string,
  possibleValues: string[],
): ApiRefusal =>
  new ApiRefusal(400, {
    code: "invalid_request",
    message,
    field,
    next: "Call again with one of possibleValues or with an id.",
    possibleValues,
  } as ApiErrorBody["error"]);

/** Statuses and types are in lists, of which a project uses one of each. Labels have none. */
type Entry = Named & { listId?: string; active?: boolean };

const distinct = (values: unknown[]) => new Set(values).size;

/**
 * Reads each catalog at most once, and only when asked for. activeOnly: for what can be newly chosen, inactive
 * entries neither match nor count as possible.
 */
export function catalogsOf(
  api: Api,
  workspaceId: () => Promise<string>,
  { activeOnly = false } = {},
) {
  const read = new Map<CatalogName, Promise<Entry[]>>();
  const entries = (catalog: CatalogName): Promise<Entry[]> => {
    let found = read.get(catalog);
    if (!found) {
      found = (async () => {
        const fields = [
          "id,name",
          ...(catalog === "labels" ? [] : ["listId"]),
          ...(activeOnly ? ["active"] : []),
        ];
        const { data } = await api.readAll<Entry>("listCatalog", {
          params: { workspaceId: await workspaceId(), catalog },
          query: { fields: fields.join() },
        });
        return data;
      })();
      read.set(catalog, found);
    }
    return found;
  };
  return {
    names: async (catalog: CatalogName) =>
      new Map((await entries(catalog)).map(({ id, name }) => [id, name])),
    /** The list that the entry is in. */
    listOf: async (catalog: CatalogName, entryId: unknown) =>
      (await entries(catalog)).find(({ id }) => id === entryId)?.listId,
    /**
     * Ids and the words in keep pass as they are. Without listOf the values filter: a name stands for its entry in
     * every list. With listOf they are to be chosen, each name stands for one entry of the list that it tells. It is
     * only asked where there are several lists, and tells undefined where it cannot know.
     */
    ids: async (
      catalog: CatalogName,
      field: string,
      values: string[] | undefined,
      {
        keep = [],
        listOf,
      }: {
        keep?: string[];
        listOf?: () => Promise<string | undefined>;
      } = {},
    ): Promise<string[] | undefined> => {
      if (!values) return undefined;
      const ids: string[] = [];
      for (const value of values) {
        if (keep.includes(value) || z.uuid().safeParse(value).success) {
          ids.push(value);
          continue;
        }
        const all = await entries(catalog);
        const several = distinct(all.map(({ listId }) => listId)) > 1;
        const list = several ? await listOf?.() : undefined;
        const pool = all.filter(
          ({ active, listId }) =>
            (!activeOnly || active !== false) &&
            (list === undefined || listId === list),
        );
        const wanted = value.trim().toLowerCase();
        const matches = pool.filter(
          ({ name }) => name.toLowerCase() === wanted,
        );
        if (matches.length === 0) {
          throw refuse(field, `There is no ${ONE[catalog]} named '${value}'.`, [
            ...new Set(pool.map(({ name }) => name)),
          ]);
        }
        // A filter takes the name in every list, but not twice in one.
        const perList = distinct(matches.map(({ listId }) => listId));
        if (matches.length === 1 || (!listOf && perList === matches.length)) {
          ids.push(...matches.map(({ id }) => id));
          continue;
        }
        const possible = matches.map(({ id, name }) => `${name} (${id})`);
        throw refuse(
          field,
          perList === 1
            ? `More than one ${ONE[catalog]} is named '${value}'.`
            : `Which list applies to this task is not known, and several have a ${ONE[catalog]} named '${value}'. Give the id.`,
          possible,
        );
      }
      return ids;
    },
  };
}

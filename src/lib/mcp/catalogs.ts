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

/**
 * Reads each catalog at most once, and only when asked for. activeOnly: for what can be newly chosen, inactive
 * entries neither match nor count as possible.
 */
export function catalogsOf(
  api: Api,
  workspaceId: () => Promise<string>,
  { activeOnly = false } = {},
) {
  const read = new Map<CatalogName, Promise<Named[]>>();
  const entries = (catalog: CatalogName): Promise<Named[]> => {
    let found = read.get(catalog);
    if (!found) {
      found = (async () => {
        const { data } = await api.readAll<Named & { active?: boolean }>(
          "listCatalog",
          {
            params: { workspaceId: await workspaceId(), catalog },
            query: { fields: activeOnly ? "id,name,active" : "id,name" },
          },
        );
        return data.filter(({ active }) => active !== false);
      })();
      read.set(catalog, found);
    }
    return found;
  };
  return {
    names: async (catalog: CatalogName) =>
      new Map((await entries(catalog)).map(({ id, name }) => [id, name])),
    /** Ids and the words in keep pass as they are, every other value has to name exactly one entry. */
    ids: async (
      catalog: CatalogName,
      field: string,
      values: string[] | undefined,
      keep: string[] = [],
    ): Promise<string[] | undefined> => {
      if (!values) return undefined;
      const ids: string[] = [];
      for (const value of values) {
        if (keep.includes(value) || z.uuid().safeParse(value).success) {
          ids.push(value);
          continue;
        }
        const all = await entries(catalog);
        const wanted = value.trim().toLowerCase();
        const matches = all.filter(({ name }) => name.toLowerCase() === wanted);
        if (matches.length === 1) {
          ids.push(matches[0]!.id);
          continue;
        }
        throw matches.length === 0
          ? refuse(
              field,
              `There is no ${ONE[catalog]} named '${value}'.`,
              all.map(({ name }) => name),
            )
          : refuse(
              field,
              `More than one ${ONE[catalog]} is named '${value}'.`,
              matches.map(({ id, name }) => `${name} (${id})`),
            );
      }
      return ids;
    },
  };
}

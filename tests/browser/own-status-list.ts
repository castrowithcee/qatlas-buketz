import type { Page } from "@playwright/test";
import { send } from "./apps";

type Entry = { id: string; name: string; listId: string; version: number };
export type Made = { id: string; version: number };
export type Place = { id: string; name: string; path: string };

/** Gives the project a list of its own, with these names in place of some of the template. */
export async function ownList(
  page: Page,
  workspaceId: string,
  project: Place,
  names: Record<string, string>,
) {
  const catalog = `workspaces/${workspaceId}/catalogs/statuses`;
  const list = await send(page, "POST", `${catalog}/lists`, {
    name: project.name,
    projectId: project.id,
  });
  const { data } = await send<{ data: Entry[] }>(
    page,
    "GET",
    `${catalog}?limit=100&fields=id,name,listId,version`,
  );
  const entries = new Map<string, Entry>();
  for (const entry of data.filter(({ listId }) => listId === list.id)) {
    const name = names[entry.name];
    entries.set(
      name ?? entry.name,
      name
        ? await send<Entry>(page, "PATCH", `${catalog}/${entry.id}`, {
            version: entry.version,
            name,
          })
        : entry,
    );
  }
  return {
    idOf: (name: string) => entries.get(name)!.id,
    rename: (name: string, next: string) =>
      send(page, "PATCH", `${catalog}/${entries.get(name)!.id}`, {
        version: entries.get(name)!.version,
        name: next,
      }),
  };
}

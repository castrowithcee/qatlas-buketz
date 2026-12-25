import type { AppEntry } from "@/lib/apps";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { inTurn } from "../in-turn";
import type { AppData, AskedEntries } from "./data";

type Page = { data: AppEntry[]; nextCursor: string | null };

/** Null for everything that is not there for the account. */
const ask = <T>(path: string, signal: AbortSignal): Promise<T | null> =>
  inTurn(async () => {
    signal.throwIfAborted();
    const response = await fetch(path, { signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`The app answered ${response.status}`);
    return (await response.json()) as T;
  });

function queryOf({ limit, cursor, filter, sort = [], q }: AskedEntries) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  if (filter) query.set("filter", JSON.stringify(filter));
  if (sort.length > 0) {
    query.set("sort", sort.map(({ fieldId }) => `values.${fieldId}`).join());
    query.set(
      "order",
      sort.map(({ descending }) => (descending ? "desc" : "asc")).join(),
    );
  }
  if (q) query.set("q", q);
  return query;
}

/** What a published app shows of its entries on one of its pages. The server judges every request anew. */
export function apiAppData(appId: string, pageId: string): AppData {
  const page = `${API_V1_PREFIX}apps/${appId}/pages/${pageId}`;
  const placeOf = (blockId: string | null) =>
    blockId === null ? page : `${page}/blocks/${blockId}`;
  return {
    async entries(blockId, asked, signal) {
      const found = await ask<Page>(
        `${placeOf(blockId)}/entries?${queryOf(asked)}`,
        signal,
      );
      return found && { items: found.data, next: found.nextCursor };
    },
    entry: (entryId, signal) => ask(`${page}/entries/${entryId}`, signal),
    summary: (blockId, signal) =>
      ask(`${placeOf(blockId)}/entries/summary`, signal),
    chart: (blockId, signal) => ask(`${placeOf(blockId)}/chart`, signal),
    fileUrl: (blockId, entryId, fileId) =>
      `${placeOf(blockId)}/entries/${entryId}/files/${fileId}/content`,
  };
}

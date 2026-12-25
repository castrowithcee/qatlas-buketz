import type { AppEntry, AppPerson } from "@/lib/apps";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { inTurn } from "../in-turn";
import type { AppData, AppEdit, AskedEntries } from "./data";
import { pageInputsKey } from "./inputs";

const ENTRY_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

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

/** The keys of changes that had no answer yet: the server does nothing twice for the same one. */
const keys = new Map<string, string>();

async function send(path: string, body: string): ReturnType<AppEdit["change"]> {
  const request = `${path} ${body}`;
  const key = keys.get(request) ?? crypto.randomUUID();
  keys.set(request, key);
  const response = await fetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body,
  });
  const { status } = response;
  if (![200, 400, 403, 404, 409].includes(status)) {
    throw new Error(`The app answered ${status}`);
  }
  const answer = (await response.json()) as {
    entry?: AppEntry | null;
    error?: { entry?: AppEntry };
  };
  keys.delete(request);
  if (status === 200) return { status: "changed", entry: answer.entry ?? null };
  const entry = answer.error?.entry;
  if (status === 409 && entry) return { status: "conflict", entry };
  return { status: status === 400 ? "invalid" : "refused" };
}

/** What a published app shows of its entries on one of its pages. The server judges every request anew. */
export function apiAppData(
  appId: string,
  pageId: string,
  /** Whoever is signed in. */
  account: AppPerson,
): AppData {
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
    async entry(entryId, signal) {
      // An address can name anything.
      if (!ENTRY_ID.test(entryId)) return null;
      return ask(`${page}/entries/${entryId}`, signal);
    },
    summary: (blockId, signal) =>
      ask(`${placeOf(blockId)}/entries/summary`, signal),
    chart: (blockId, signal) => ask(`${placeOf(blockId)}/chart`, signal),
    fileUrl: (blockId, entryId, fileId) =>
      `${placeOf(blockId)}/entries/${entryId}/files/${fileId}/content`,
    edit: {
      inputsKey: pageInputsKey(account.id, appId, pageId),
      account,
      change: (blockId, entryId, change) =>
        send(`${placeOf(blockId)}/entries/${entryId}`, JSON.stringify(change)),
    },
  };
}

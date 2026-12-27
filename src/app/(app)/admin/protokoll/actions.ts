"use server";

import type { LogPage } from "@/app/_ui/log/log";
import { readLog } from "./data";
import { EVENT_ID } from "./query";
import { toLogRow } from "./rows";

/** The entries after `before` for the same search; the arguments come from the client. */
export async function loadOlderEvents(
  query: string,
  now: string,
  before: string,
): Promise<LogPage | null> {
  if (!EVENT_ID.test(before) || Number.isNaN(Date.parse(now))) return null;
  const search = new URLSearchParams(query);
  const { page } = await readLog(
    Object.fromEntries(
      [...search.keys()].map((key) => [key, search.getAll(key)]),
    ),
    before,
    new Date(now).toISOString(),
  );
  return page.status === "ok"
    ? { items: page.items.map(toLogRow), next: page.next }
    : null;
}

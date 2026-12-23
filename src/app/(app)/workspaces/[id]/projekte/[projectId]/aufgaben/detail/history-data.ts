import type { ActorRef } from "@/app/_ui/actor";
import type { Actor } from "@/lib/auth/actor";
import { listNamedHistory } from "@/lib/tasks";
import { entryTime } from "./entry-time";
import { historyText } from "./history-text";
import { versionOfEntry, versionsSince } from "./history-version";

export const HISTORY_PAGE = 20;

/** What the browser gets of an entry: the sentence, so that no id leaves the server. */
export type HistoryItem = {
  id: string;
  actor: ActorRef;
  createdAt: string;
  time: string;
  text: string;
  /** Of a change of the description that still has its version. */
  version?: number;
};

/** A page of the history, the newest first. Null without the right to read it. */
export async function historyPage(
  actor: Actor,
  taskId: string,
  after: string | null,
) {
  const page = await listNamedHistory(actor, taskId, {
    descending: true,
    limit: HISTORY_PAGE,
    after,
  });
  if (page.status !== "ok") return null;
  const versions = await versionsSince(
    actor,
    taskId,
    page.items.filter(({ field }) => field === "description"),
  );
  const items: HistoryItem[] = page.items.map((entry) => ({
    id: entry.id,
    actor: entry.actor,
    createdAt: entry.createdAt,
    time: entryTime(entry.createdAt),
    text: historyText(entry, page),
    version:
      entry.field === "description"
        ? versionOfEntry(entry, versions)
        : undefined,
  }));
  return { items, next: page.next };
}

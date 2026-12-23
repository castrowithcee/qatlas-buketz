import type { Actor } from "@/lib/auth/actor";
import { trashCursorSchema } from "@/lib/api/endpoints/aufgaben";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import { listTrashedTasks, type TrashCursor } from "@/lib/tasks";
import { entryTime } from "../../aufgaben/detail/entry-time";

export const TRASH_PAGE = 20;

/** A page of the deleted tasks; null without access or for a cursor that is none. */
export async function trashPage(
  actor: Actor,
  projectId: string,
  after: string | null,
) {
  let cursor: TrashCursor | null = null;
  if (after !== null) {
    try {
      cursor = decodeCursor(after, trashCursorSchema);
    } catch {
      return null;
    }
  }
  const page = await listTrashedTasks(actor, projectId, {
    limit: TRASH_PAGE,
    after: cursor,
  });
  if (page.status !== "ok") return null;
  return {
    items: page.items.map((task) => ({
      id: task.id,
      title: task.title,
      version: task.version,
      deletedBy: task.deletedBy,
      deletedAt: entryTime(task.deletedAt),
      until: task.restorableUntil && entryTime(task.restorableUntil),
      deletedWith: task.deletedWith,
    })),
    next: page.next && encodeCursor(page.next),
  };
}

export type TrashPage = NonNullable<Awaited<ReturnType<typeof trashPage>>>;

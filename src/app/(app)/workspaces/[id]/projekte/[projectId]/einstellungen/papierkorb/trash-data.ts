import type { Actor } from "@/lib/auth/actor";
import { trashCursorSchema } from "@/lib/api/endpoints/aufgaben";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import { listTrashedTasks, type TrashCursor } from "@/lib/tasks";
import { entryTime } from "../../aufgaben/detail/entry-time";

export const TRASH_PAGE = 20;

const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeZone: "UTC",
});
const utcDay = (date: string) => day.format(new Date(date));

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
      // Without the history only dates are there, in UTC.
      deletedAt: task.deletedAt
        ? entryTime(task.deletedAt)
        : utcDay(task.deletedOn),
      until:
        task.restorableUntil &&
        (task.deletedAt ? entryTime : utcDay)(task.restorableUntil),
      deletedWith: task.deletedWith,
    })),
    next: page.next && encodeCursor(page.next),
  };
}

export type TrashPage = NonNullable<Awaited<ReturnType<typeof trashPage>>>;

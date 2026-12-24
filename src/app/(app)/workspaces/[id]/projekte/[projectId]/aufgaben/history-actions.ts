"use server";

import type { HistoryFilter, HistoryPart } from "@/app/_ui/history/items";
import type { CommentTarget } from "./comment-actions";
import { taskHistory } from "./detail/history-data";
import { taskWithHistory } from "./detail/history-access";
import { sessionActor } from "./task-request";

/** The part of the history that begins after `after`; null when it cannot be read. */
export async function olderHistoryAction(
  { workspaceId, projectId, taskId }: CommentTarget,
  filter: HistoryFilter,
  after: string,
): Promise<HistoryPart | null> {
  const actor = await sessionActor();
  const data =
    actor && (await taskWithHistory(actor, workspaceId, projectId, taskId));
  return data ? taskHistory(actor, data.task.id, filter, String(after)) : null;
}

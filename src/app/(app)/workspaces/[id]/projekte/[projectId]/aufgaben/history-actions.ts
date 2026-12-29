"use server";

import type { HistoryFilter, HistoryPart } from "@/app/_ui/history/items";
import { getProject } from "@/lib/projects";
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
  if (!data) return null;
  const project = await getProject(actor, projectId);
  return taskHistory(
    actor,
    data.task.id,
    filter,
    String(after),
    !project?.hidesShortIds,
  );
}

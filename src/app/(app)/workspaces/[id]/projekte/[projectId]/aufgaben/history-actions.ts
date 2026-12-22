"use server";

import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import type { CommentTarget } from "./comment-actions";
import { loadTaskForm } from "./data";
import { historyPage } from "./detail/history-data";
import { isTaskId } from "./detail/task-id";

/** The history before the entry with the id `after`; null when it cannot be read. */
export async function olderHistoryAction(
  { workspaceId, projectId, taskId }: CommentTarget,
  after: string,
) {
  const who = await getSessionActor(await headers());
  if (!who || !isTaskId(String(after))) return null;
  const data = await loadTaskForm(who, workspaceId, projectId, taskId);
  return data?.task ? historyPage(who, data.task.id, after) : null;
}

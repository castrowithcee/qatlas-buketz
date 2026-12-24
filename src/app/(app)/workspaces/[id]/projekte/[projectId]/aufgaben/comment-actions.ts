"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { commentPage } from "@/app/_ui/comments/comment-data";
import {
  addCommentTo,
  changeCommentOf,
  deleteCommentOf,
  type CommentAnswer,
  type CommentedKind,
  type DeleteAnswer,
  type NewCommentAnswer,
} from "@/app/_ui/comments/comment-writes";
import type { Actor } from "@/lib/auth/actor";
import { getSessionActor } from "@/lib/auth/access";
import { loadTaskForm } from "./data";
import { taskComments } from "./detail/comment-data";
import { isTaskId } from "./detail/task-id";

export type CommentTarget = {
  workspaceId: string;
  projectId: string;
  taskId: string;
};

/** The task of the address, only if it is part of the project and the actor sees it. */
async function commentsAt(
  who: Actor,
  { workspaceId, projectId, taskId }: CommentTarget,
) {
  const data = await loadTaskForm(who, workspaceId, projectId, taskId);
  return data?.task ? taskComments(who, data.task.id) : null;
}

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

const TASK: CommentedKind = {
  gone: "Die Aufgabe gibt es hier nicht mehr.",
  open: (who, form) =>
    commentsAt(who, {
      workspaceId: text(form, "workspaceId"),
      projectId: text(form, "projectId"),
      taskId: text(form, "taskId"),
    }),
  refresh,
};

export async function addCommentAction(
  _previous: NewCommentAnswer | null,
  form: FormData,
): Promise<NewCommentAnswer> {
  return addCommentTo(TASK, form);
}

export async function changeCommentAction(
  _previous: CommentAnswer | null,
  form: FormData,
): Promise<CommentAnswer> {
  return changeCommentOf(TASK, form);
}

export async function deleteCommentAction(
  _previous: DeleteAnswer | null,
  form: FormData,
): Promise<DeleteAnswer> {
  return deleteCommentOf(TASK, form);
}

/** The comments before the one with the id `after`; null when they cannot be read. */
export async function olderCommentsAction(
  target: CommentTarget,
  after: string,
) {
  const who = await getSessionActor(await headers());
  if (!who || !isTaskId(String(after))) return null;
  const comments = await commentsAt(who, target);
  const page = comments && (await commentPage(comments, { after }));
  return page && { items: page.items, next: page.next };
}

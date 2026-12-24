"use server";

import { readTextLinkPreviews } from "@/lib/link-previews";
import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import type { SaveAnswer } from "@/app/_ui/use-save";
import { runOnce } from "@/lib/api/idempotency";
import type { Actor } from "@/lib/auth/actor";
import { getSessionActor } from "@/lib/auth/access";
import { getMentionNames, listMentionable } from "@/lib/notifications";
import {
  addComment,
  changeComment,
  deleteComment,
  getComment,
  getCommentRights,
  readTextTargetTitles,
  type AddCommentResult,
} from "@/lib/tasks";
import { loadTaskForm } from "./data";
import {
  commentItem,
  commentPage,
  type CommentItem,
} from "./detail/comment-data";
import { isTaskId } from "./detail/task-id";

export type CommentTarget = {
  workspaceId: string;
  projectId: string;
  taskId: string;
};

export type Draft = { body: string; draft: string };
export type Text = { body: string };
type Refused<T> = Extract<SaveAnswer<T>, { status: "refused" }> & {
  entered: T;
};
export type NewCommentAnswer =
  Extract<SaveAnswer<Draft>, { status: "saved" }> | Refused<Draft>;
export type CommentAnswer =
  | (Extract<SaveAnswer<Text>, { status: "saved" }> & { item: CommentItem })
  | Refused<Text>;
export type DeleteAnswer =
  | { status: "deleted"; item: CommentItem }
  | { status: "refused"; message: string };

const KEEP = "Kopiere deine Eingabe, wenn du sie noch brauchst";
const SIGNED_OUT =
  "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und sende deine Eingabe dann erneut.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const GONE = "Die Aufgabe gibt es hier nicht mehr.";
const COMMENT_GONE = "Den Kommentar gibt es hier nicht mehr.";
const INVALID =
  "Der Kommentar ist leer, zu lang oder enthält unzulässige Zeichen.";

const text = (form: FormData, name: string) => String(form.get(name) ?? "");
const bodyOf = (form: FormData, name = "body") =>
  text(form, name).replace(/\r\n?/g, "\n");

const sessionActor = async () => getSessionActor(await headers());

/** The task of the address, only if it is part of the project and the actor sees it. */
async function taskOf(
  who: Actor,
  { workspaceId, projectId, taskId }: CommentTarget,
): Promise<string | null> {
  const data = await loadTaskForm(who, workspaceId, projectId, taskId);
  return data?.task?.id ?? null;
}

const targetOf = (form: FormData): CommentTarget => ({
  workspaceId: text(form, "workspaceId"),
  projectId: text(form, "projectId"),
  taskId: text(form, "taskId"),
});

/** A comment of this task; the id of the form is not trusted. */
async function commentOf(who: Actor, taskId: string, commentId: string) {
  const comment = await getComment(who, commentId);
  return comment?.task === taskId ? comment : null;
}

class NotCreated extends Error {
  constructor(readonly result: AddCommentResult) {
    super("not created");
  }
}

/**
 * Writes a comment. draft names one written text: sending it again, after an answer that got lost,
 * finds what was stored instead of adding it twice.
 */
export async function addCommentAction(
  _previous: NewCommentAnswer | null,
  form: FormData,
): Promise<NewCommentAnswer> {
  const entered = { body: bodyOf(form), draft: text(form, "draft") };
  const refused = (message: string): NewCommentAnswer => ({
    status: "refused",
    message,
    entered,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const taskId = await taskOf(who, targetOf(form));
  if (!taskId) return refused(`${GONE} ${KEEP}.`);
  const hash = createHash("sha256")
    .update(JSON.stringify([taskId, entered.body]))
    .digest("hex");
  try {
    // The stored answer carries no text, which a later deletion could not reach.
    await runOnce(
      who,
      `ui-comment:${entered.draft.slice(0, 80)}:${hash}`,
      hash,
      async () => {
        const result = await addComment(who, taskId, entered.body);
        if (result.status !== "created") throw new NotCreated(result);
        return Response.json({ status: result.status });
      },
      () => null,
    );
  } catch (error) {
    if (!(error instanceof NotCreated)) throw error;
    switch (error.result.status) {
      case "invalid":
        return refused(INVALID);
      case "forbidden":
        return refused(`${FORBIDDEN} ${KEEP}.`);
      default:
        return refused(`${GONE} ${KEEP}.`);
    }
  }
  refresh();
  return { status: "saved", value: { body: "", draft: "" }, version: 1 };
}

const ATTEMPTS = 3;

/** Changes the text of a comment, based on the text the person saw. */
export async function changeCommentAction(
  _previous: CommentAnswer | null,
  form: FormData,
): Promise<CommentAnswer> {
  const entered = { body: bodyOf(form) };
  const base = bodyOf(form, "base");
  const refused = (message: string, current?: Text): CommentAnswer => ({
    status: "refused",
    message,
    entered,
    current,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const taskId = await taskOf(who, targetOf(form));
  if (!taskId) return refused(`${GONE} ${KEEP}.`);
  const commentId = text(form, "commentId");
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    let comment = await commentOf(who, taskId, commentId);
    if (!comment) return refused(`${COMMENT_GONE} ${KEEP}.`);
    if (comment.body === null) {
      return refused(`Der Kommentar wurde gelöscht. ${KEEP}.`);
    }
    if (comment.body !== entered.body) {
      if (comment.body !== base) {
        refresh();
        return refused(
          "Der Kommentar wurde inzwischen geändert. Deine Eingabe ist noch da, aber nicht gespeichert. Wähle, was gelten soll.",
          { body: comment.body },
        );
      }
      const result = await changeComment(who, comment.id, {
        body: entered.body,
        version: comment.version,
      });
      switch (result.status) {
        case "version_conflict":
          continue;
        case "invalid":
          return refused(INVALID);
        case "forbidden":
          return refused(`${FORBIDDEN} ${KEEP}.`);
        case "not_found":
          return refused(`${COMMENT_GONE} ${KEEP}.`);
        case "already_deleted":
          return refused(`Der Kommentar wurde gelöscht. ${KEEP}.`);
      }
      comment = result.comment;
    }
    const rights = await getCommentRights(who, taskId);
    if (!rights) return refused(`${GONE} ${KEEP}.`);
    refresh();
    const names = await getMentionNames(who, taskId, [comment.body!]);
    return {
      status: "saved",
      value: { body: comment.body! },
      version: comment.version,
      item: commentItem(
        who,
        rights,
        comment,
        names,
        await readTextTargetTitles(who, taskId, [comment.body!]),
        await readTextLinkPreviews(who, taskId, [comment.body!]),
      ),
    };
  }
  return refused(
    "Der Kommentar wird gerade mehrfach geändert. Deine Eingabe ist noch da, sende sie erneut.",
  );
}

export async function deleteCommentAction(
  _previous: DeleteAnswer | null,
  form: FormData,
): Promise<DeleteAnswer> {
  const refused = (message: string): DeleteAnswer => ({
    status: "refused",
    message,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const taskId = await taskOf(who, targetOf(form));
  if (!taskId) return refused(GONE);
  const commentId = text(form, "commentId");
  let comment = await commentOf(who, taskId, commentId);
  if (!comment) return refused(COMMENT_GONE);
  if (comment.body !== null) {
    const result = await deleteComment(
      who,
      comment.id,
      Number(text(form, "version")),
    );
    switch (result.status) {
      case "version_conflict":
        refresh();
        return refused(
          "Der Kommentar wurde inzwischen geändert. Prüfe den aktuellen Stand und lösche ihn dann erneut.",
        );
      case "forbidden":
        return refused(FORBIDDEN);
      case "not_found":
        return refused(COMMENT_GONE);
    }
    comment =
      result.status === "deleted"
        ? result.comment
        : await commentOf(who, taskId, commentId);
  }
  const rights = await getCommentRights(who, taskId);
  if (!comment || !rights) return refused(COMMENT_GONE);
  refresh();
  return { status: "deleted", item: commentItem(who, rights, comment, {}) };
}

/** The comments before the one with the id `after`; null when they cannot be read. */
export async function olderCommentsAction(
  target: CommentTarget,
  after: string,
) {
  const who = await sessionActor();
  if (!who || !isTaskId(String(after))) return null;
  const taskId = await taskOf(who, target);
  const page = taskId ? await commentPage(who, taskId, after) : null;
  return page && { items: page.items, next: page.next };
}

const SUGGESTIONS = 8;

/** Whom the comment field offers after "@". */
export async function mentionableAction(target: CommentTarget, name: string) {
  const who = await sessionActor();
  const taskId = who && (await taskOf(who, target));
  if (!who || !taskId) return [];
  const page = await listMentionable(who, taskId, {
    name: String(name),
    limit: SUGGESTIONS,
    after: null,
  });
  return page?.items ?? [];
}

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import type { SaveAnswer } from "@/app/_ui/use-save";
import { runOnce } from "@/lib/api/idempotency";
import type { Actor } from "@/lib/auth/actor";
import { getSessionActor } from "@/lib/auth/access";
import {
  commentItem,
  type CommentItem,
  type CommentObject,
} from "./comment-data";

/** What the forms of comments do, whatever they are written on. The server actions of each object call it. */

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

/** The kind of object that a form names. */
export type CommentedKind = {
  /** Says that the object is not there. */
  gone: string;
  /** The object of the form, only if the actor sees it at the address that the form names. */
  open: (who: Actor, form: FormData) => Promise<CommentObject | null>;
  /** Brings the page of the form up to date, if it does not do that itself. */
  refresh?: () => void;
};

const KEEP = "Kopiere deine Eingabe, wenn du sie noch brauchst";
const SIGNED_OUT =
  "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und sende deine Eingabe dann erneut.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const ARCHIVED = "Die Base ist archiviert.";
const COMMENT_GONE = "Den Kommentar gibt es hier nicht mehr.";
const INVALID =
  "Der Kommentar ist leer, zu lang oder enthält unzulässige Zeichen.";

const text = (form: FormData, name: string) => String(form.get(name) ?? "");
const bodyOf = (form: FormData, name = "body") =>
  text(form, name).replace(/\r\n?/g, "\n");

const sessionActor = async () => getSessionActor(await headers());

class NotCreated extends Error {
  constructor(readonly status: string) {
    super("not created");
  }
}

/**
 * Writes a comment. draft names one written text: sending it again, after an answer that got lost,
 * finds what was stored instead of adding it twice.
 */
export async function addCommentTo(
  { gone, open, refresh }: CommentedKind,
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
  const object = await open(who, form);
  if (!object) return refused(`${gone} ${KEEP}.`);
  const hash = createHash("sha256")
    .update(JSON.stringify([object.id, entered.body]))
    .digest("hex");
  try {
    // The stored answer carries no text, which a later deletion could not reach.
    await runOnce(
      who,
      `ui-comment:${entered.draft.slice(0, 80)}:${hash}`,
      hash,
      async () => {
        const { status } = await object.add(entered.body);
        if (status !== "created") throw new NotCreated(status);
        return Response.json({ status });
      },
      () => null,
    );
  } catch (error) {
    if (!(error instanceof NotCreated)) throw error;
    switch (error.status) {
      case "invalid":
        return refused(INVALID);
      case "forbidden":
        return refused(`${FORBIDDEN} ${KEEP}.`);
      case "archived":
        return refused(`${ARCHIVED} ${KEEP}.`);
      default:
        return refused(`${gone} ${KEEP}.`);
    }
  }
  refresh?.();
  return { status: "saved", value: { body: "", draft: "" }, version: 1 };
}

const ATTEMPTS = 3;

/** Changes the text of a comment, based on the text the person saw. */
export async function changeCommentOf(
  { gone, open, refresh }: CommentedKind,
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
  const object = await open(who, form);
  if (!object) return refused(`${gone} ${KEEP}.`);
  const commentId = text(form, "commentId");
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    let comment = await object.get(commentId);
    if (!comment) return refused(`${COMMENT_GONE} ${KEEP}.`);
    if (comment.body === null) {
      return refused(`Der Kommentar wurde gelöscht. ${KEEP}.`);
    }
    if (comment.body !== entered.body) {
      if (comment.body !== base) {
        refresh?.();
        return refused(
          "Der Kommentar wurde inzwischen geändert. Deine Eingabe ist noch da, aber nicht gespeichert. Wähle, was gelten soll.",
          { body: comment.body },
        );
      }
      const result = await object.change(comment.id, {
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
        case "archived":
          return refused(`${ARCHIVED} ${KEEP}.`);
        case "not_found":
          return refused(`${COMMENT_GONE} ${KEEP}.`);
        case "already_deleted":
          return refused(`Der Kommentar wurde gelöscht. ${KEEP}.`);
      }
      comment = result.comment;
    }
    const rights = await object.rights();
    if (!rights) return refused(`${gone} ${KEEP}.`);
    refresh?.();
    return {
      status: "saved",
      value: { body: comment.body! },
      version: comment.version,
      item: commentItem(
        who,
        rights,
        comment,
        await object.readTexts([comment.body!]),
      ),
    };
  }
  return refused(
    "Der Kommentar wird gerade mehrfach geändert. Deine Eingabe ist noch da, sende sie erneut.",
  );
}

export async function deleteCommentOf(
  { gone, open, refresh }: CommentedKind,
  form: FormData,
): Promise<DeleteAnswer> {
  const refused = (message: string): DeleteAnswer => ({
    status: "refused",
    message,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const object = await open(who, form);
  if (!object) return refused(gone);
  const commentId = text(form, "commentId");
  let comment = await object.get(commentId);
  if (!comment) return refused(COMMENT_GONE);
  if (comment.body !== null) {
    const result = await object.remove(
      comment.id,
      Number(text(form, "version")),
    );
    switch (result.status) {
      case "version_conflict":
        refresh?.();
        return refused(
          "Der Kommentar wurde inzwischen geändert. Prüfe den aktuellen Stand und lösche ihn dann erneut.",
        );
      case "forbidden":
        return refused(FORBIDDEN);
      case "archived":
        return refused(ARCHIVED);
      case "not_found":
        return refused(COMMENT_GONE);
    }
    comment =
      result.status === "deleted"
        ? result.comment
        : await object.get(commentId);
  }
  const rights = await object.rights();
  if (!comment || !rights) return refused(COMMENT_GONE);
  refresh?.();
  return { status: "deleted", item: commentItem(who, rights, comment) };
}

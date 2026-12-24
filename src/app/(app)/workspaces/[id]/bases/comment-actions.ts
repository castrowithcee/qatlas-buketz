"use server";

import { headers } from "next/headers";
import { z } from "zod";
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
import { getBase } from "@/lib/bases";
import { entryComments } from "./entry-comments";
import { entrySchema, NO_ENTRY, type EntryTarget } from "./entry-target";

/** Whether the entry is there and what the actor may do with its comments, the operations check. */
async function commentsAt(who: Actor, { workspaceId, ...entry }: EntryTarget) {
  const base = await getBase(who, entry.baseId);
  return base?.workspaceId === workspaceId
    ? entryComments(who, workspaceId, entry)
    : null;
}

const ENTRY: CommentedKind = {
  gone: NO_ENTRY,
  async open(who, form) {
    const at = entrySchema.safeParse(Object.fromEntries(form));
    return at.success ? commentsAt(who, at.data) : null;
  },
};

export async function addEntryCommentAction(
  _previous: NewCommentAnswer | null,
  form: FormData,
): Promise<NewCommentAnswer> {
  return addCommentTo(ENTRY, form);
}

export async function changeEntryCommentAction(
  _previous: CommentAnswer | null,
  form: FormData,
): Promise<CommentAnswer> {
  return changeCommentOf(ENTRY, form);
}

export async function deleteEntryCommentAction(
  _previous: DeleteAnswer | null,
  form: FormData,
): Promise<DeleteAnswer> {
  return deleteCommentOf(ENTRY, form);
}

/** The comments before the one with the id `after`; null when they cannot be read. */
export async function olderEntryCommentsAction(
  entry: EntryTarget,
  after: string,
) {
  const who = await getSessionActor(await headers());
  const at = entrySchema.extend({ after: z.guid() }).safeParse({
    ...entry,
    after,
  });
  if (!who || !at.success) return null;
  const { after: last, ...target } = at.data;
  const comments = await commentsAt(who, target);
  const page = comments && (await commentPage(comments, { after: last }));
  return page && { items: page.items, next: page.next };
}

import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import type { Actor } from "@/lib/auth/actor";
import type { CommentListInput, CommentPage } from "@/lib/comments";
import type { LinkPreviewCard } from "@/lib/link-previews";
import type { TargetTitle } from "@/lib/pages/content-titles";
import type { Comment } from "@/lib/tasks";

/** The comments of an object as a page shows them, whatever they are written on. */

export const COMMENT_PAGE = 20;

/** A comment without what it is written on. */
export type StoredComment = Omit<Comment, "task">;

/** What the texts of comments need to be read. */
export type CommentTexts = {
  /** The names of those the texts mention, by account id. */
  mentions: Record<string, string>;
  /** What they refer to, as far as the reader may see it. */
  references?: TargetTitle[];
  /** Stored previews of the addresses that their chips show. */
  previews?: LinkPreviewCard[];
};

export type CommentItem = CommentTexts & {
  id: string;
  author: StoredComment["author"];
  /** Markdown, untrusted. Null once deleted. */
  body: string | null;
  time: string;
  createdAt: string;
  edited: boolean;
  version: number;
  /** Only decides what is offered; the domain operations check themselves. */
  editable: boolean;
  deletable: boolean;
};

/** The comment a notification leads to. */
export type CommentFocus = {
  commentId: string;
  notificationId: string | null;
};

export type CommentRights = { comment: boolean; manage: boolean };

type Refusal =
  "not_found" | "forbidden" | "archived" | "already_deleted" | "invalid";

/** The comments of one object with the operations on them, all of which check the access themselves. */
export type CommentObject = {
  id: string;
  actor: Actor;
  /** Null when the actor does not see the object. */
  rights: () => Promise<CommentRights | null>;
  /** Null for a comment of another object. */
  get: (commentId: string) => Promise<StoredComment | null>;
  list: (
    input: CommentListInput,
  ) => Promise<CommentPage<StoredComment> | { status: "not_found" }>;
  readTexts: (bodies: string[]) => Promise<CommentTexts>;
  add: (body: string) => Promise<{ status: "created" | Refusal }>;
  change: (
    commentId: string,
    input: { body: string; version: number },
  ) => Promise<
    | { status: "changed"; comment: StoredComment }
    | { status: Refusal | "version_conflict" }
  >;
  remove: (
    commentId: string,
    version: number,
  ) => Promise<
    | { status: "deleted"; comment: StoredComment }
    | { status: Refusal | "version_conflict" }
  >;
};

/** The actor is a signed-in person, so it wrote what carries no token name. */
export function commentItem(
  actor: Actor,
  rights: CommentRights,
  comment: StoredComment,
  texts: CommentTexts = { mentions: {} },
): CommentItem {
  const { id, author, body, createdAt, editedAt, deletedAt, version } = comment;
  // An imported comment is nobody's own, whoever imported it.
  const by = author.type === "import" ? null : author;
  const own = by?.account?.id === actor.accountId;
  return {
    ...texts,
    id,
    author,
    body,
    time: entryTime(createdAt),
    createdAt,
    edited: editedAt !== null,
    version,
    editable:
      deletedAt === null && rights.comment && own && by?.tokenName === null,
    deletable: deletedAt === null && (rights.manage || (rights.comment && own)),
  };
}

/**
 * A page of comments, the newest first. Null when the actor does not see the object. With `until` it
 * reaches back to that comment of the object.
 */
export async function commentPage(
  object: CommentObject,
  start: { after: string | null; including?: boolean },
  until: string | null = null,
) {
  const rights = await object.rights();
  if (!rights) return null;
  const load = (from: typeof start) =>
    object.list({ descending: true, limit: COMMENT_PAGE, ...from });
  let page = await load(start);
  if (page.status !== "ok") return null;
  const comments = page.items;
  const wanted = until !== null && (await object.get(until)) !== null;
  // shortcut: everything newer than the comment is shown with it; load around it instead if
  // threads grow to hundreds of comments.
  while (wanted && page.next && !comments.some(({ id }) => id === until)) {
    page = await load({ after: page.next });
    if (page.status !== "ok") return null;
    comments.push(...page.items);
  }
  const texts = await object.readTexts(comments.map(({ body }) => body ?? ""));
  return {
    rights,
    items: comments.map((comment) =>
      commentItem(object.actor, rights, comment, texts),
    ),
    next: page.next,
  };
}

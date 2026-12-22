import type { Actor } from "@/lib/auth/actor";
import { getCommentRights, listComments, type Comment } from "@/lib/tasks";
import { entryTime } from "./entry-time";

export const COMMENT_PAGE = 20;

export type CommentItem = {
  id: string;
  author: Comment["author"];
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

export type Rights = { comment: boolean; manage: boolean };

/** The actor is a signed-in person, so it wrote what carries no token name. */
export function commentItem(
  actor: Actor,
  rights: Rights,
  comment: Comment,
): CommentItem {
  const { id, author, body, createdAt, editedAt, deletedAt, version } = comment;
  // An imported comment is nobody's own, whoever imported it.
  const by = author.type === "import" ? null : author;
  const own = by?.account?.id === actor.accountId;
  return {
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

/** A page of comments, the newest first. Null when the actor does not see the task. */
export async function commentPage(
  actor: Actor,
  taskId: string,
  after: string | null,
) {
  const rights = await getCommentRights(actor, taskId);
  if (!rights) return null;
  const page = await listComments(actor, taskId, {
    descending: true,
    limit: COMMENT_PAGE,
    after,
  });
  if (page.status !== "ok") return null;
  return {
    rights,
    items: page.items.map((comment) => commentItem(actor, rights, comment)),
    next: page.next,
  };
}

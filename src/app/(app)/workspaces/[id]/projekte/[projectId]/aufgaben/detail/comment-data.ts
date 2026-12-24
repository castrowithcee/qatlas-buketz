import type { Actor } from "@/lib/auth/actor";
import {
  readTextLinkPreviews,
  type LinkPreviewCard,
} from "@/lib/link-previews";
import { getMentionNames } from "@/lib/notifications";
import {
  getComment,
  getCommentRights,
  listComments,
  readTextTargetTitles,
  type Comment,
} from "@/lib/tasks";
import type { TargetTitle } from "@/lib/pages/content-titles";
import { entryTime } from "./entry-time";

export const COMMENT_PAGE = 20;

export type CommentItem = {
  id: string;
  author: Comment["author"];
  /** Markdown, untrusted. Null once deleted. */
  body: string | null;
  /** The names of those the body mentions, by account id. */
  mentions: Record<string, string>;
  /** What the body refers to, as far as the reader may see it. */
  references?: TargetTitle[];
  /** Stored previews of the addresses that the chips of the body show. */
  previews?: LinkPreviewCard[];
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

export type Rights = { comment: boolean; manage: boolean };

/** The actor is a signed-in person, so it wrote what carries no token name. */
export function commentItem(
  actor: Actor,
  rights: Rights,
  comment: Comment,
  mentions: Record<string, string>,
  references: TargetTitle[] = [],
  previews: LinkPreviewCard[] = [],
): CommentItem {
  const { id, author, body, createdAt, editedAt, deletedAt, version } = comment;
  // An imported comment is nobody's own, whoever imported it.
  const by = author.type === "import" ? null : author;
  const own = by?.account?.id === actor.accountId;
  return {
    id,
    author,
    body,
    mentions,
    references,
    previews,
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
 * A page of comments, the newest first. Null when the actor does not see the task. With `until` it
 * reaches back to that comment of the task.
 */
export async function commentPage(
  actor: Actor,
  taskId: string,
  start: { after: string | null; including?: boolean },
  until: string | null = null,
) {
  const rights = await getCommentRights(actor, taskId);
  if (!rights) return null;
  const load = (from: typeof start) =>
    listComments(actor, taskId, {
      descending: true,
      limit: COMMENT_PAGE,
      ...from,
    });
  let page = await load(start);
  if (page.status !== "ok") return null;
  const comments = page.items;
  const wanted =
    until !== null && (await getComment(actor, until))?.task === taskId;
  // shortcut: everything newer than the comment is shown with it; load around it instead if
  // threads grow to hundreds of comments.
  while (wanted && page.next && !comments.some(({ id }) => id === until)) {
    page = await load({ after: page.next });
    if (page.status !== "ok") return null;
    comments.push(...page.items);
  }
  const bodies = comments.map(({ body }) => body ?? "");
  const names = await getMentionNames(actor, taskId, bodies);
  const references = await readTextTargetTitles(actor, taskId, bodies);
  const previews = await readTextLinkPreviews(actor, taskId, bodies);
  return {
    rights,
    items: comments.map((comment) =>
      commentItem(actor, rights, comment, names, references, previews),
    ),
    next: page.next,
  };
}

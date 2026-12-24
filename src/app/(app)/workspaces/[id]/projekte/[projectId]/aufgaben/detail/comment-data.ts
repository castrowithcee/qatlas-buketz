import type { CommentObject } from "@/app/_ui/comments/comment-data";
import type { Actor } from "@/lib/auth/actor";
import { readTextLinkPreviews } from "@/lib/link-previews";
import { getMentionNames } from "@/lib/notifications";
import {
  addComment,
  changeComment,
  deleteComment,
  getComment,
  getCommentRights,
  listComments,
  readTextTargetTitles,
} from "@/lib/tasks";

/** The comments of a task. */
export const taskComments = (actor: Actor, taskId: string): CommentObject => ({
  id: taskId,
  actor,
  rights: () => getCommentRights(actor, taskId),
  async get(commentId) {
    const comment = await getComment(actor, commentId);
    return comment?.task === taskId ? comment : null;
  },
  list: (input) => listComments(actor, taskId, input),
  readTexts: async (bodies) => ({
    mentions: await getMentionNames(
      actor,
      { kind: "task", id: taskId },
      bodies,
    ),
    references: await readTextTargetTitles(actor, taskId, bodies),
    previews: await readTextLinkPreviews(actor, taskId, bodies),
  }),
  add: (body) => addComment(actor, taskId, body),
  change: (commentId, input) => changeComment(actor, commentId, input),
  remove: (commentId, version) => deleteComment(actor, commentId, version),
});

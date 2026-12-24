import type { CommentObject } from "@/app/_ui/comments/comment-data";
import type { Actor } from "@/lib/auth/actor";
import {
  addBaseComment,
  changeBaseComment,
  deleteBaseComment,
  getBase,
  getBaseComment,
  listBaseComments,
  readEntryTargetTitles,
  type BaseEntryRef,
} from "@/lib/bases";
import { readPreviewCards, textLinkAddresses } from "@/lib/link-previews";
import { getMentionNames } from "@/lib/notifications";
import { targetsInTexts } from "@/lib/pages/content-titles";
import { hasPlacePermission } from "@/lib/permissions";

/** The comments of an entry of a base. */
export const entryComments = (
  actor: Actor,
  workspaceId: string,
  ref: BaseEntryRef,
): CommentObject => ({
  id: ref.entryId,
  actor,
  async rights() {
    const base = await getBase(actor, ref.baseId);
    if (!base) return null;
    if (base.archived) return { comment: false, manage: false };
    const [comment, manage] = await Promise.all([
      hasPlacePermission("base", actor, ref.baseId, "project.comment"),
      hasPlacePermission("base", actor, ref.baseId, "project.manage"),
    ]);
    return { comment, manage };
  },
  get: (commentId) => getBaseComment(actor, ref, commentId),
  list: (input) => listBaseComments(actor, ref, input),
  async readTexts(bodies) {
    const targets = targetsInTexts(bodies);
    const addresses = [...new Set(bodies.flatMap(textLinkAddresses))];
    const [mentions, references, previews] = await Promise.all([
      getMentionNames(actor, { kind: "base_entry", id: ref.entryId }, bodies),
      targets.length > 0
        ? readEntryTargetTitles(actor, ref.entryId, targets)
        : [],
      addresses.length > 0
        ? readPreviewCards(
            actor,
            { kind: "workspace", id: workspaceId },
            addresses,
          )
        : [],
    ]);
    return { mentions, references, previews };
  },
  add: (body) => addBaseComment(actor, ref, body),
  change: (commentId, input) => changeBaseComment(actor, ref, commentId, input),
  remove: (commentId, version) =>
    deleteBaseComment(actor, ref, commentId, version),
});

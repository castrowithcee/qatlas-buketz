"use client";

import {
  CommentSection,
  NewComment,
  type CommentPageItems,
  type CommentPlace,
} from "@/app/_ui/comments/comment-list";
import type { CommentFocus } from "@/app/_ui/comments/comment-data";
import { loadTaskTitlesAction } from "@/app/_ui/editor/actions";
import { previewsFrom } from "@/app/_ui/editor/links/source";
import { mentionsFrom } from "@/app/_ui/editor/mention-search";
import { findFrom } from "@/app/_ui/editor/reference-search";
import { taskKey } from "@/app/_ui/use-save";
import {
  addCommentAction,
  changeCommentAction,
  deleteCommentAction,
  olderCommentsAction,
  type CommentTarget,
} from "../comment-actions";

/** The comments of a task. */
export function CommentList({
  accountId,
  target,
  first,
  canComment,
  draft,
  focus,
}: {
  accountId: string;
  target: CommentTarget;
  first: CommentPageItems;
  canComment: boolean;
  /** See NewComment. */
  draft: string;
  focus?: CommentFocus;
}) {
  const { projectId, taskId } = target;
  const place: CommentPlace = {
    prefix: taskKey(accountId, projectId, taskId),
    target,
    tools: {
      mentions: mentionsFrom("task", taskId),
      loadTitles: (targets) => loadTaskTitlesAction(taskId, targets),
      findTargets: findFrom("task", taskId),
      previews: previewsFrom("task", taskId),
    },
    actions: {
      add: addCommentAction,
      change: changeCommentAction,
      remove: deleteCommentAction,
      older: (after) => olderCommentsAction(target, after),
    },
  };
  return (
    <>
      <CommentSection
        place={place}
        first={first}
        canComment={canComment}
        focus={focus}
      />
      {canComment && <NewComment place={place} draft={draft} />}
    </>
  );
}

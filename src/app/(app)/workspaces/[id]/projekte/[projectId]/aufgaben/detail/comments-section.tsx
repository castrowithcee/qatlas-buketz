import { randomUUID } from "node:crypto";
import { commentPage } from "@/app/_ui/comments/comment-data";
import { taskComments } from "./comment-data";
import { CommentList } from "./comment-list";
import type { TaskContext } from "./context";
import { TornStand } from "./task-stand";

/** The comments of a task; whoever sees the task reads them. */
export async function CommentsSection({
  actor,
  workspaceId,
  projectId,
  task,
  focus,
}: TaskContext) {
  const page = await commentPage(
    taskComments(actor, task.id),
    { after: null },
    focus?.commentId,
  );
  if (!page) return <TornStand />;
  return (
    <CommentList
      accountId={actor.accountId}
      target={{ workspaceId, projectId, taskId: task.id }}
      first={{ items: page.items, next: page.next }}
      canComment={page.rights.comment}
      draft={randomUUID()}
      focus={focus}
    />
  );
}

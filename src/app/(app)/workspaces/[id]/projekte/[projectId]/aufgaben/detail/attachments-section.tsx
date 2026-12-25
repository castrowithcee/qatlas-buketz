import { maxFileBytes } from "@/lib/files";
import { hasProjectPermission } from "@/lib/permissions";
import { AttachmentList } from "./attachment-list";
import type { TaskContext } from "./context";

/** The files of a task; whoever sees the task sees those of the projects it sees. */
export async function AttachmentsSection({
  actor,
  workspaceId,
  projectId,
  task,
}: TaskContext) {
  // Not canEdit: a new file lies in the project of the address, so its right alone decides.
  const canAttach = await hasProjectPermission(
    actor,
    projectId,
    "project.edit",
  );
  return (
    <AttachmentList
      accountId={actor.accountId}
      target={{ workspaceId, projectId, taskId: task.id }}
      title={task.title}
      items={task.attachments.map(({ attachedAt, ...attachment }) => ({
        ...attachment,
        // Told to whoever may edit in the project of the file, who is also who may detach it.
        detachable: attachedAt !== null,
      }))}
      canAttach={canAttach}
      maxBytes={maxFileBytes()}
    />
  );
}

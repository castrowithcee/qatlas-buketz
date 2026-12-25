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
  const canEditIn = async (project: string) =>
    [
      project,
      await hasProjectPermission(actor, project, "project.edit"),
    ] as const;
  const projects = [projectId, ...task.attachments.map((it) => it.project)];
  const canEdit = new Map(
    await Promise.all([...new Set(projects)].map(canEditIn)),
  );
  return (
    <AttachmentList
      accountId={actor.accountId}
      target={{ workspaceId, projectId, taskId: task.id }}
      title={task.title}
      items={task.attachments.map((attachment) => ({
        ...attachment,
        detachable: canEdit.get(attachment.project)!,
      }))}
      canAttach={canEdit.get(projectId)!}
      maxBytes={maxFileBytes()}
    />
  );
}

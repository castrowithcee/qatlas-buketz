import { listVersions } from "@/lib/tasks";
import { SafeMarkdown } from "../markdown";
import type { TaskContext } from "./context";
import { DescriptionEditor } from "./description-editor";
import { editedTask } from "./edited-task";
import { TaskVersions } from "./task-versions";

export async function DescriptionSection(context: TaskContext) {
  const { actor, workspaceId, projectId, task, canEdit, controls } = context;
  const control = controls.find(({ name }) => name === "description");
  const description =
    canEdit && control ? (
      <DescriptionEditor
        task={editedTask(context, [control])}
        control={control}
      />
    ) : (
      task.description !== "" && <SafeMarkdown>{task.description}</SafeMarkdown>
    );
  // Refused without the right to read the history, then there is no way to the versions.
  const history = await listVersions(actor, task.id, {
    descending: true,
    limit: 1,
    after: null,
  });
  if (history.status !== "ok") return description || null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {description}
      <TaskVersions
        target={{ workspaceId, projectId, taskId: task.id }}
        canEdit={canEdit}
      />
    </div>
  );
}

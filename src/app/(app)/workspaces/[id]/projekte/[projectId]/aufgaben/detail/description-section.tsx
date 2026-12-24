import { readTextLinkPreviews } from "@/lib/link-previews";
import { listVersions, readTextTargetTitles } from "@/lib/tasks";
import { SafeMarkdown } from "../markdown";
import type { TaskContext } from "./context";
import { Description } from "./description-editor";
import { editedTask } from "./edited-task";
import { TaskVersions } from "./task-versions";

export async function DescriptionSection(context: TaskContext) {
  const { actor, workspaceId, projectId, task, canEdit, controls } = context;
  const control = controls.find(({ name }) => name === "description");
  const description = (
    <Description
      accountId={actor.accountId}
      taskId={task.id}
      edit={
        canEdit && control
          ? { task: editedTask(context, [control]), control }
          : null
      }
    >
      {task.description !== "" && (
        <SafeMarkdown
          titles={await readTextTargetTitles(actor, task.id, [
            task.description,
          ])}
          previews={await readTextLinkPreviews(actor, task.id, [
            task.description,
          ])}
        >
          {task.description}
        </SafeMarkdown>
      )}
    </Description>
  );
  // Refused without the right to read the history, then there is no way to the versions.
  const history = await listVersions(actor, task.id, {
    descending: true,
    limit: 1,
    after: null,
  });
  return (
    // The same around both: the editor would begin anew when the task is deleted between the two reads.
    <div id="beschreibung" className="flex min-w-0 flex-col gap-2">
      {description}
      {history.status === "ok" && (
        <TaskVersions
          target={{ workspaceId, projectId, taskId: task.id }}
          canEdit={canEdit}
        />
      )}
    </div>
  );
}

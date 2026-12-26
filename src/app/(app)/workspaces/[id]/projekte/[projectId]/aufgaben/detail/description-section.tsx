import { readTextLinkPreviews } from "@/lib/link-previews";
import { readTextTargetTitles } from "@/lib/tasks";
import { SafeMarkdown } from "../markdown";
import type { TaskContext } from "./context";
import { Description } from "./description-editor";
import { editedTask } from "./edited-task";

export async function DescriptionSection(context: TaskContext) {
  const { actor, task, canEdit, controls } = context;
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
  return (
    <div id="beschreibung" className="flex min-w-0 flex-col gap-2">
      {description}
    </div>
  );
}

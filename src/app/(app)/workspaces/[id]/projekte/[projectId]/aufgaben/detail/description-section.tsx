import { SafeMarkdown } from "../markdown";
import type { TaskContext } from "./context";
import { DescriptionEditor } from "./description-editor";
import { editedTask } from "./edited-task";

export function DescriptionSection(context: TaskContext) {
  const { task, canEdit, controls } = context;
  const control = controls.find(({ name }) => name === "description");
  if (canEdit && control) {
    return (
      <DescriptionEditor
        task={editedTask(context, [control])}
        control={control}
      />
    );
  }
  if (task.description === "") return null;
  return <SafeMarkdown>{task.description}</SafeMarkdown>;
}

import { EntrySection } from "@/app/_ui/entry-section";
import type { TaskContext } from "./context";

export function EntriesSection({ actor, workspaceId, task }: TaskContext) {
  return (
    <EntrySection
      actor={actor}
      workspaceId={workspaceId}
      kind="task"
      id={task.id}
    />
  );
}

import { LinkSection } from "@/app/_ui/link-section";
import type { TaskContext } from "./context";

export function LinksSection({ actor, workspaceId, task }: TaskContext) {
  return (
    <LinkSection
      actor={actor}
      workspaceId={workspaceId}
      kind="task"
      id={task.id}
      title="Verknüpfte Inhalte"
      only={["page", "board"]}
      addKinds={["page", "board"]}
    />
  );
}

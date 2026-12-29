import { ChatBacklinkSection } from "@/app/_ui/chat/backlink-section";
import type { TaskContext } from "./context";

export function ChatSection({ actor, workspaceId, task }: TaskContext) {
  return (
    <ChatBacklinkSection
      actor={actor}
      workspaceId={workspaceId}
      kind="task"
      id={task.id}
    />
  );
}

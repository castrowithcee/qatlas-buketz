import { taskPath } from "@/lib/auth/routes";
import { getTaskLinks } from "@/lib/tasks";
import { ParentHint } from "../subtask-info";
import type { TaskContext } from "./context";

/** The way back from a subtask, above its title. */
export async function ParentLine({
  actor,
  workspaceId,
  projectId,
  task,
}: TaskContext) {
  const { parent, hiddenParent } = task;
  if (!parent && !hiddenParent) return null;
  const [link] = parent
    ? await getTaskLinks(actor, projectId, [parent.id])
    : [];
  return (
    <ParentHint
      parent={parent}
      hidden={hiddenParent}
      href={
        link?.projectId ? taskPath(workspaceId, link.projectId, link.id) : null
      }
    />
  );
}

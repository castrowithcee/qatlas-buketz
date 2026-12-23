import type { TaskContext } from "./context";
import { historyPage } from "./history-data";
import { HistoryList } from "./history-list";

/** What changed in a task, only with the right to read its history. */
export async function HistorySection({
  actor,
  workspaceId,
  projectId,
  task,
  canEdit,
}: TaskContext) {
  const page = await historyPage(actor, task.id, null);
  if (!page) return null;
  return (
    <HistoryList
      target={{ workspaceId, projectId, taskId: task.id }}
      first={page}
      canEdit={canEdit}
    />
  );
}

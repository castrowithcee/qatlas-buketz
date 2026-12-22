import { notFound } from "next/navigation";
import type { TrashContext } from "./kinds";
import { TaskTrashList } from "./task-trash-list";
import { trashPage } from "./trash-data";

export async function TaskTrash({
  actor,
  workspaceId,
  projectId,
}: TrashContext) {
  const first = await trashPage(actor, projectId, null);
  if (!first) notFound();
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">Aufgaben</h3>
      <TaskTrashList
        workspaceId={workspaceId}
        projectId={projectId}
        first={first}
      />
    </section>
  );
}

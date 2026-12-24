import { notFound } from "next/navigation";
import { BoardTrashList } from "./board-trash-list";
import type { TrashContext } from "./kinds";
import { boardTrashPage } from "./trash-data";

export async function BoardTrash({
  actor,
  workspaceId,
  projectId,
}: TrashContext) {
  const first = await boardTrashPage(actor, projectId, null);
  if (!first) notFound();
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">Boards</h3>
      <BoardTrashList
        workspaceId={workspaceId}
        projectId={projectId}
        first={first}
      />
    </section>
  );
}

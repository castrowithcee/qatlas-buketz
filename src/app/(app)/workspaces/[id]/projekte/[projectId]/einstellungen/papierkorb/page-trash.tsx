import { notFound } from "next/navigation";
import type { TrashContext } from "./kinds";
import { PageTrashList } from "./page-trash-list";
import { pageTrashPage } from "./trash-data";

export async function PageTrash({
  actor,
  workspaceId,
  projectId,
}: TrashContext) {
  const first = await pageTrashPage(actor, projectId, null);
  if (!first) notFound();
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">Seiten</h3>
      <PageTrashList
        workspaceId={workspaceId}
        projectId={projectId}
        first={first}
      />
    </section>
  );
}

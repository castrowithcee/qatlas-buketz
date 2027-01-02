import { notFound } from "next/navigation";
import { FieldTrashList } from "../../../../felder/field-trash-list";
import { fieldTrashPage } from "../../../../felder/field-trash-data";
import type { TrashContext } from "./kinds";

/** Only the fields of this project. Those of the workspace lie in the central trash. */
export async function FieldTrash({
  actor,
  workspaceId,
  projectId,
}: TrashContext) {
  const first = await fieldTrashPage(actor, workspaceId, projectId, null);
  if (!first) notFound();
  return (
    <FieldTrashList
      heading="Felder"
      workspaceId={workspaceId}
      projectId={projectId}
      first={first}
    />
  );
}

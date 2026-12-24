import { notFound } from "next/navigation";
import { FileTrashList } from "./file-trash-list";
import type { TrashContext } from "./kinds";
import { fileTrashPage } from "./trash-data";

export async function FileTrash({ actor, projectId }: TrashContext) {
  const first = await fileTrashPage(actor, projectId, null);
  if (!first) notFound();
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">Dateien</h3>
      <FileTrashList projectId={projectId} first={first} />
    </section>
  );
}

import { fieldTrashCursorSchema } from "@/lib/api/endpoints/felder";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import type { Actor } from "@/lib/auth/actor";
import { listFieldTrash, type FieldTrashCursor } from "@/lib/fields";
import {
  deletionTimes,
  TRASH_PAGE,
  type TrashPage,
} from "../projekte/[projectId]/einstellungen/papierkorb/trash-data";

/** A page of the deleted fields and options that the actor may restore; with a project only its own. */
export async function fieldTrashPage(
  actor: Actor,
  workspaceId: string,
  projectId: string | null,
  after: string | null,
): Promise<TrashPage | null> {
  let cursor: FieldTrashCursor | null = null;
  if (after !== null) {
    try {
      cursor = decodeCursor(after, fieldTrashCursorSchema);
    } catch {
      return null;
    }
  }
  const page = await listFieldTrash(actor, workspaceId, {
    projectId: projectId ?? undefined,
    limit: TRASH_PAGE,
    after: cursor,
  });
  if (!page) return null;
  return {
    items: page.items.map((item) => {
      const owner = item.project
        ? `aus Projekt „${item.project.name}“`
        : "des Workspace";
      return {
        id: item.field
          ? `option:${item.field.id}:${item.id}`
          : `field:${item.id}`,
        shortId: undefined,
        title: item.field
          ? `${item.name} (Wert von „${item.field.name}“, Feld ${owner})`
          : `${item.name} (Feld ${owner})`,
        version: item.version,
        deletedBy: item.deletedBy,
        ...deletionTimes(item),
        deletedWith: null,
      };
    }),
    next: page.next && encodeCursor(page.next),
  };
}

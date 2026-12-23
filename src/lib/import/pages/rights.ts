import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { PagePlace } from "@/lib/pages/read";
import { clientHasPlacePermission } from "@/lib/permissions";

/** What the actor may do with imports of pages in the place; null when it may not import there. */
export function getPageImportRights(
  actor: Actor,
  place: PagePlace,
): Promise<{ canOverwrite: boolean; isArchived: boolean } | null> {
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.edit" | "project.manage") =>
      clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.edit"))) return null;
    const { rows } = await client.query<{ open: boolean }>(
      "SELECT app.place_is_open($1) AS open",
      [place.id],
    );
    return {
      canOverwrite: await may("project.manage"),
      isArchived: !rows[0]!.open,
    };
  });
}

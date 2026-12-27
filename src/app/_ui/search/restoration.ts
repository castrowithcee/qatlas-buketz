import type { ShownHit } from "./hit";
import type { Restoration } from "./restore";

export const inBase = ({ kind }: Pick<ShownHit, "kind">) =>
  kind === "base_table" || kind === "base_field" || kind === "base_entry";

/** What the restore operation takes of a hit in the trash, to where it was. */
export const restorationOf = (hit: ShownHit): Restoration => ({
  kind: hit.kind,
  id: hit.id,
  workspaceId: hit.workspace.id,
  version: hit.deletion!.version,
  ...(inBase(hit) && {
    within: { baseId: hit.place!.id, tableId: hit.parent?.id },
  }),
});

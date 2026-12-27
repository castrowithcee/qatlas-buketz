import type { ShownHit } from "@/app/_ui/search/hit";
import type { AuditContent, AuditKind, AuditPlace } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import { hasPlacePermission } from "@/lib/permissions";
import { search, type SearchKind } from "@/lib/search";

/** What the trash holds of a deleted content, as far as the reader may act on it. */
export type TrashState =
  | { state: "open"; hit: ShownHit }
  | { state: "gone" | "place" | "right" | "archived" | "missing" };

/** The kinds with an operation that restores. Comments, folders and versions of files have none. */
const TRASH_KINDS: Partial<Record<AuditKind, SearchKind>> = {
  task: "task",
  page: "page",
  board: "board",
  file: "file",
  project: "project",
  teamspace: "teamspace",
  base: "base",
  base_table: "base_table",
  base_field: "base_field",
  base_entry: "base_entry",
  app: "base_app",
};

/** Restoring those takes managing their base, see src/lib/bases/trash.ts. */
const MANAGED: AuditKind[] = ["base_table", "base_field", "app"];
const PLACES: AuditKind[] = ["project", "teamspace", "base"];

export const hasTrash = (kind: AuditKind) => kind in TRASH_KINDS;

/**
 * The state of each of the deleted contents, in their order. Undefined for one that is hidden or of a kind without
 * a way back. Only for contents of a line of this workspace that deleted something.
 */
export async function trashStates(
  actor: Actor,
  workspaceId: string,
  contents: AuditContent[],
): Promise<(TrashState | undefined)[]> {
  const wanted = contents.map((content) =>
    !content.hidden && !content.final && content.id && hasTrash(content.kind)
      ? content.id
      : null,
  );
  const ids = [...new Set(wanted.filter((id) => id !== null))];
  // The same search as that of the trash: it finds only what the account may restore from.
  const found = ids.length
    ? (
        await search(actor, {
          text: "",
          filter: { deleted: true, workspace: [workspaceId], ids },
          limit: ids.length,
          after: null,
          counts: false,
        })
      ).items
    : [];
  const hits = new Map(found.map((hit) => [hit.id, hit]));
  const may = new Map<string, Promise<boolean>>();
  const allowed = (content: AuditContent, place: AuditPlace) => {
    const permission = MANAGED.includes(content.kind)
      ? "project.manage"
      : "project.edit";
    const key = `${permission} ${place.id}`;
    let answer = may.get(key);
    if (!answer) {
      answer = hasPlacePermission(place.kind!, actor, place.id!, permission);
      may.set(key, answer);
    }
    return answer;
  };
  return Promise.all(
    contents.map(async (content, index): Promise<TrashState | undefined> => {
      const id = wanted[index];
      if (content.gone && hasTrash(content.kind)) return { state: "gone" };
      if (!id) return undefined;
      const open = content.places.filter(({ state }) => state === "available");
      const hit = hits.get(id);
      // What is by now in a personal area does not show here.
      if (hit && hit.place?.kind !== "personal") {
        if (MANAGED.includes(content.kind)) {
          const rights = await Promise.all(
            open.map((place) => allowed(content, place)),
          );
          if (!rights.includes(true)) return { state: "right" };
        }
        // Without a target of its own it only comes back where it was.
        if (
          hit.place?.archived &&
          (content.kind === "app" || content.kind.startsWith("base_"))
        ) {
          return { state: "archived" };
        }
        return {
          state: "open",
          hit: { ...hit, title: hit.title || "Ohne Namen" },
        };
      }
      if (!PLACES.includes(content.kind) && open.length === 0) {
        return { state: "place" };
      }
      // A place in the trash is missing from the search only for who may not bring it back.
      const rights = await Promise.all(
        open.map((place) => allowed(content, place)),
      );
      return { state: rights.includes(true) ? "missing" : "right" };
    }),
  );
}

import {
  projectBoardPath,
  projectPath,
  projectTablePath,
} from "@/lib/auth/routes";
import type { IgnoredPart, SavedView } from "@/lib/views";
import {
  filterGroups,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "./view-options";

/** What the row of saved views needs to know about one. Without server code. */
export type SavedViewItem = Pick<
  SavedView,
  "id" | "name" | "shared" | "canChange" | "version"
> & {
  /** The address that shows the view as it is stored. */
  href: string;
  /** What opening it left out, in words. */
  ignored: string[];
};

const PATHS: Record<SavedView["presentation"], typeof projectPath> = {
  list: projectPath,
  board: projectBoardPath,
  table: projectTablePath,
};

export function savedViewHref(
  workspaceId: string,
  projectId: string,
  presentation: SavedView["presentation"],
  options: ViewOptions,
): string {
  return PATHS[presentation](workspaceId, projectId) + viewQuery(options);
}

const PARTS: Record<string, string> = {
  gruppe: "die Gruppierung",
  sortierung: "die Sortierung",
  felder: "Spalten der Tabelle",
};

/** Names what was left out, never by id: the thing may be gone or hidden from this account. */
export function ignoredNotes(
  ignored: IgnoredPart[],
  source: ViewSource,
): string[] {
  const groups = filterGroups(source);
  return [
    ...new Set(
      ignored.map(({ key }) => {
        if (Object.hasOwn(PARTS, key)) return PARTS[key]!;
        const name = groups.find(({ id }) => id === key)?.name;
        return name
          ? `ein Wert im Filter „${name}“`
          : "ein Filter nach einem Feld, das es hier nicht mehr gibt";
      }),
    ),
  ];
}

/**
 * The `after` of a move by one step: the id to stand behind, null for the front, undefined when the
 * view cannot move that way.
 */
export function moveTarget(
  ids: string[],
  id: string,
  step: -1 | 1,
): string | null | undefined {
  const to = ids.indexOf(id) + step;
  if (!ids.includes(id) || to < 0 || to >= ids.length) return undefined;
  return step === 1 ? ids[to]! : (ids[to - 1] ?? null);
}

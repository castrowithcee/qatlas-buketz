import { BASE_PROTECTED } from "./base-locked";
import type { IgnoredPart, SavedView } from "@/lib/views";
import type { FilterGroup } from "./filter";
import type { AnyPresentation } from "./presentations";

/** What the row of saved views needs to know about one. Without server code. */
export type SavedViewItem = Pick<
  SavedView,
  "id" | "name" | "shared" | "canChange" | "version"
> & {
  presentation: AnyPresentation;
  /** The address that shows the view as it is stored. */
  href: string;
  /** What opening it left out, in words. */
  ignored: string[];
};

export type SavedViewRequest =
  | {
      intent: "create";
      name: string;
      presentation: AnyPresentation;
      /** The display options as the address writes them. */
      query: string;
    }
  | ({ viewId: string; version: number } & (
      | { intent: "rename"; name: string }
      | { intent: "save"; presentation: AnyPresentation; query: string }
      | { intent: "move"; after: string | null }
      | { intent: "share" | "unshare" | "remove" }
    ));

export type SavedViewAnswer =
  /** viewId: the new view. left: the view is gone for this account. */
  | { ok: true; message: string; viewId?: string; left?: boolean }
  | { ok: false; message: string };

const MESSAGES = {
  // Only of a base.
  ...BASE_PROTECTED,
  invalid_name:
    "Der Name fehlt oder ist länger als 100 Zeichen. Korrigiere ihn und sende ihn erneut.",
  invalid:
    "Die Angaben sind nicht gültig. Lade die Seite neu und versuche es erneut.",
  invalid_options:
    "Die Anzeige nennt etwas, das es nicht mehr gibt. Lade die Seite neu und speichere erneut.",
  invalid_after:
    "Die Reihenfolge hat sich inzwischen geändert. Du siehst den aktuellen Stand, versuche es erneut.",
  version_conflict:
    "Die Ansicht wurde inzwischen geändert. Nichts wurde gespeichert, du siehst den aktuellen Stand. Sende deine Eingabe erneut, wenn sie noch passt.",
  not_found:
    "Diese Ansicht gibt es nicht mehr. Kopiere den Namen, wenn du ihn noch brauchst, und lade die Seite neu.",
  forbidden:
    "Dafür fehlt dir die Berechtigung. Speichere die Anzeige als eigene Ansicht oder wende dich an jemanden, der %s verwaltet.",
  author_gone:
    "Das Teilen lässt sich nicht zurücknehmen, weil es das anlegende Konto nicht mehr gibt. Lösche die Ansicht, wenn sie niemand mehr braucht.",
};

export type ViewRefusal = keyof typeof MESSAGES;

/** `place` is what the views belong to, in the accusative. */
export const refusal = (status: ViewRefusal, place: string) => ({
  ok: false as const,
  message: MESSAGES[status].replace("%s", place),
});

const PARTS: Record<string, string> = {
  gruppe: "die Gruppierung",
  spalten: "das Feld für die Spalten",
  sortierung: "die Sortierung",
  felder: "Spalten der Tabelle",
  breite: "Spaltenbreiten der Tabelle",
  summen: "Teile der Zusammenfassung",
  bild: "das Bildfeld",
  wert: "das Feld für den Wert des Diagramms",
  "zweite-gruppe": "die zweite Gruppe des Diagramms",
};

/** Names what was left out, never by id: the thing may be gone or hidden from this account. */
export function ignoredNotes(
  ignored: (Pick<IgnoredPart, "key"> & Partial<IgnoredPart>)[],
  groups: (Pick<FilterGroup, "id" | "name"> & Partial<FilterGroup>)[],
): string[] {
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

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
  "id" | "name" | "shared" | "canChange" | "version" | "presentation"
> & {
  /** The address that shows the view as it is stored. */
  href: string;
  /** What opening it left out, in words. */
  ignored: string[];
};

const MESSAGES = {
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
    "Dafür fehlt dir die Berechtigung. Speichere die Anzeige als eigene Ansicht oder wende dich an jemanden, der das Projekt verwaltet.",
  author_gone:
    "Das Teilen lässt sich nicht zurücknehmen, weil es das anlegende Konto nicht mehr gibt. Lösche die Ansicht, wenn sie niemand mehr braucht.",
};

export const refusal = (status: keyof typeof MESSAGES) => ({
  ok: false as const,
  message: MESSAGES[status],
});

/** `path` is the page that shows the views. */
export function savedViewHref(path: string, options: ViewOptions): string {
  return path + viewQuery(options);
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

import type { AuditContent, AuditPlace } from "@/lib/audit";
import { toLocalTime } from "@/lib/tasks/local-time";
import { readable } from "@/app/(app)/admin/protokoll/rows";
import { auditKind } from "@/app/_ui/audit-labels";
import { isAboutPeople, peopleChange } from "./people";
import { isAboutSettings, settingsChange } from "./settings";

export const NO_PERMISSION = "Keine Berechtigung";
const NOT_PUBLIC = "Nicht öffentlich";

export function placeName(place: AuditPlace): string {
  if (place.state === "hidden") return NO_PERMISSION;
  return place.name ?? "Gelöschter Ort";
}

/** As day and time of the clock in the time zone. */
export function momentText(at: string, timeZone: string): string {
  const { date, time } = toLocalTime(at, timeZone);
  return `${date.split("-").reverse().join(".")}, ${time}`;
}

type Value = Record<string, unknown>;

/** What is public, from the state that the audit log keeps of it. */
function publicState(state: Value, timeZone: string): string {
  switch (state.public) {
    case "link":
      return `Öffentlicher Link, Suchmaschinen ${state.searchable ? "erlaubt" : "ausgeschlossen"}`;
    case "domain":
      return `Eigene Domain ${readable(state.domain)}`;
    case "base":
      return `Base auf einer öffentlichen Seite: ${placeName(state.base as AuditPlace)}`;
    case "app":
      return [
        "Öffentliche App",
        state.dailyEntries &&
          `höchstens ${String(state.dailyEntries)} neue Einträge pro Tag`,
        state.addressEntries &&
          `höchstens ${String(state.addressEntries)} je Adresse`,
        state.editLinks
          ? `Ändern über Link${state.editDays ? ` für ${String(state.editDays)} Tage` : ""}`
          : "Ändern über Link aus",
      ]
        .filter(Boolean)
        .join(", ");
    case "guests": {
      const end =
        typeof state.expiresAt === "string" &&
        momentText(state.expiresAt, timeZone);
      return [
        "Link für Gäste",
        state.mayDraw ? "Zeichnen erlaubt" : "nur ansehen",
        end && `bis ${end}`,
      ]
        .filter(Boolean)
        .join(", ");
    }
    default:
      return readable(state);
  }
}

/** Where in the tree of its place a page, file or folder was. */
function within(value: Value): string | undefined {
  const at = "parent" in value ? value.parent : value.folder;
  if (at === undefined) return undefined;
  if (at === null) return "Oberste Ebene";
  return (at as { title: string | null }).title ?? NO_PERMISSION;
}

const FORMATS: Record<string, string> = {
  json: "als JSON",
  archive: "als ZIP mit Dateien",
  csv: "als CSV",
  markdown: "als Markdown",
};

/** How something left with an export, which `after` tells of one. */
export function exportNotes({ after }: AuditContent): string[] {
  const format = after?.format;
  return [
    typeof format === "string" ? (FORMATS[format] ?? format) : "",
    after?.subpages ? "mit Unterseiten" : "",
  ].filter(Boolean);
}

/** What was before and is since, in words. */
export function changeOf(
  content: AuditContent,
  action: string,
  timeZone: string,
): { before: string; after: string } | undefined {
  const { kind, before, after, from, to } = content;
  if (action === "exported") return undefined;
  if (isAboutPeople(action)) return peopleChange(content, action);
  if (isAboutSettings(action, kind)) return settingsChange(content, timeZone);
  if (!before && !after) {
    if (!from || !to) return undefined;
    const names = (places: AuditPlace[]) =>
      places.map(placeName).join(", ") || "Nichts";
    return { before: names(from), after: names(to) };
  }
  if (action === "shared") {
    const state = (value: Value | null) =>
      value ? publicState(value, timeZone) : NOT_PUBLIC;
    return { before: state(before), after: state(after) };
  }
  const words = (value: Value | null) =>
    value
      ? (within(value) ?? (auditKind(kind).value ?? readable)(value))
      : "Nichts";
  return { before: words(before), after: words(after) };
}

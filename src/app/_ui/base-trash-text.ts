import type {
  BaseDeletionPreview,
  ShownOn,
  TakenLink,
  UnavailableFields,
} from "@/lib/bases";

/** What the deletion of a table, a field or entries says before, and a restoration afterwards. */

export type BaseTarget = { baseId: string; tableId: string } & (
  | { kind: "table"; version: number }
  | { kind: "field"; fieldId: string; version: number }
  | { kind: "entries"; entries: { id: string; version: number }[] }
);

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString("de-DE")} ${n === 1 ? one : many}`;

type Named = BaseDeletionPreview["linkFields"][number];

/** A field of another base is told apart by it. */
const fieldName = (field: Named, baseId: string) =>
  `„${field.name}“ (${field.baseId === baseId ? "" : `Base ${field.baseName}, `}Tabelle ${field.tableName})`;

/** The names that are seen and how many more there are; null for neither. */
function listed(names: string[], hidden: number): string | null {
  const all = [
    ...names,
    ...(hidden > 0
      ? [
          names.length > 0
            ? `${hidden.toLocaleString("de-DE")} weitere, die du nicht siehst`
            : `${hidden.toLocaleString("de-DE")}, die du nicht siehst`,
        ]
      : []),
  ];
  return all.length === 0 ? null : new Intl.ListFormat("de").format(all);
}

/** Where pages show a base or a table, before it is deleted. */
export function shownOnLines(
  { pageCount, pages, hiddenPageCount, publicCount }: ShownOn,
  noun: "Base" | "Tabelle",
): string[] {
  const lines: string[] = [];
  if (pageCount > 0) {
    const more = pageCount - hiddenPageCount - pages.length;
    const named = listed(
      [
        ...pages.map(({ title }) => `„${title}“`),
        ...(more > 0 ? [`${more.toLocaleString("de-DE")} weitere`] : []),
      ],
      hiddenPageCount,
    );
    const isHidden = pageCount === hiddenPageCount;
    const who = isHidden
      ? count(
          pageCount,
          "Seite, die du nicht siehst, zeigt",
          "Seiten, die du nicht siehst, zeigen",
        )
      : count(pageCount, "Seite zeigt", "Seiten zeigen");
    lines.push(
      `${who} die ${noun} dann nicht mehr${isHidden ? "" : `: ${named}`}. Nach dem Wiederherstellen erscheint sie dort wieder.`,
    );
  }
  if (publicCount > 0) {
    lines.push(
      publicCount === 1
        ? "1 öffentliche Freigabe auf einer Seite endet dadurch. Sie kommt auch mit dem Wiederherstellen nicht zurück."
        : `${publicCount.toLocaleString("de-DE")} öffentliche Freigaben auf Seiten enden dadurch. Sie kommen auch mit dem Wiederherstellen nicht zurück.`,
    );
  }
  return lines;
}

/** One paragraph per effect, only of what there is. `until`: as it is shown, null without an end. */
export function deletionLines(
  preview: BaseDeletionPreview,
  { kind, baseId }: BaseTarget,
  until: string | null,
  /** The numbers of entries and links in the field are the least there can be, see isLeast in the action. */
  isLeast = false,
): string[] {
  const lines: string[] = [];
  const least = isLeast ? "Mindestens " : "";
  const { entryCount, linkCount, commentCount, otherSide } = preview;
  if (entryCount > 0) {
    lines.push(
      kind === "table"
        ? `${count(entryCount, "Eintrag geht", "Einträge gehen")} mit.`
        : kind === "field"
          ? `${least}${count(entryCount, "Eintrag hat", "Einträge haben")} darin einen Wert oder eine Verknüpfung.`
          : `${count(entryCount, "Eintrag wird", "Einträge werden")} gelöscht.`,
    );
  }
  if (linkCount > 0) {
    lines.push(
      `${least}${count(linkCount, "Verknüpfung zwischen Einträgen entfällt", "Verknüpfungen zwischen Einträgen entfallen")}.`,
    );
  }
  if (commentCount > 0) {
    lines.push(
      `${count(commentCount, "Kommentar geht", "Kommentare gehen")} mit.`,
    );
  }
  if (otherSide) {
    lines.push(
      `Das Gegenfeld ${fieldName(otherSide, baseId)} wird mit gelöscht.`,
    );
  }
  const linking = listed(
    preview.linkFields.map((field) => fieldName(field, baseId)),
    preview.hiddenLinkFields,
  );
  if (linking) {
    lines.push(`Diese Verknüpfungsfelder verlieren ihre Ziele: ${linking}.`);
  }
  const reading = listed(
    preview.dependents.map((field) => fieldName(field, baseId)),
    preview.hiddenDependents,
  );
  if (reading) {
    lines.push(
      kind === "entries"
        ? `Formeln und Werte aus Verknüpfung rechnen danach anders: ${reading}.`
        : `Nicht mehr verfügbar sind dann diese Formeln und Werte aus Verknüpfung: ${reading}.`,
    );
  }
  const views = listed(
    preview.views.map(({ name }) => `„${name}“`),
    preview.hiddenViews,
  );
  if (views) {
    lines.push(
      kind === "table"
        ? `Gespeicherte Ansichten gehen mit: ${views}.`
        : `Gespeicherte Ansichten nennen das Feld: ${views}.`,
    );
  }
  if (preview.appCount > 0) {
    lines.push(
      `${count(preview.appCount, "App nutzt das und zeigt", "Apps nutzen das und zeigen")} es dann nicht mehr.`,
    );
  }
  if (preview.ruleCount > 0) {
    lines.push(
      kind === "table"
        ? `${count(preview.ruleCount, "Regel ruht", "Regeln ruhen")}, solange die Tabelle im Papierkorb ist.`
        : `${count(preview.ruleCount, "Regel braucht", "Regeln brauchen")} das Feld und ${preview.ruleCount === 1 ? "hält" : "halten"} an.`,
    );
  }
  if (preview.shownOn) lines.push(...shownOnLines(preview.shownOn, "Tabelle"));
  lines.push(
    until
      ? `Bis ${until} lässt sich alles aus dem Papierkorb zurückholen.`
      : "Aus dem Papierkorb lässt sich alles ohne Frist zurückholen.",
  );
  return lines;
}

/** What did not come back or does not work, in sentences; empty when everything is as before. */
export function restoreNotes({
  unavailable = [],
  hiddenUnavailable = 0,
  takenLinks = [],
  hiddenTakenLinks = 0,
  waitingLinks = 0,
  lostLinks = 0,
}: Partial<
  UnavailableFields & {
    takenLinks: TakenLink[];
    hiddenTakenLinks: number;
    waitingLinks: number;
  }
>): string[] {
  const notes = unavailable.map(({ name, tableName, reason }) =>
    reason === "missing"
      ? `„${name}“ (Tabelle ${tableName}) bleibt nicht verfügbar, weil noch etwas fehlt, das es liest oder verknüpft.`
      : `„${name}“ (Tabelle ${tableName}) passt nicht mehr zu dem, was es liest. Ändere die Formel oder lege den Wert aus Verknüpfung neu an.`,
  );
  if (hiddenUnavailable > 0) {
    notes.push(
      `${count(hiddenUnavailable, "Feld, das du nicht siehst, bleibt", "Felder, die du nicht siehst, bleiben")} nicht verfügbar.`,
    );
  }
  for (const { field, name } of takenLinks) {
    notes.push(
      `Die Verknüpfung in „${field.name}“ mit „${name || "Ohne Namen"}“ kam nicht zurück, weil das Feld inzwischen ein anderes Ziel hat.`,
    );
  }
  if (hiddenTakenLinks > 0) {
    notes.push(
      // Without the number: all into one base in a personal area count as one.
      "Weitere Verknüpfungen, die du nicht siehst, kamen nicht zurück, weil die Felder inzwischen andere Ziele haben.",
    );
  }
  if (waitingLinks > 0) {
    notes.push(
      waitingLinks === 1
        ? "1 Verknüpfung führt zu einem Eintrag im Papierkorb und kommt mit ihm zurück."
        : `${waitingLinks.toLocaleString("de-DE")} Verknüpfungen führen zu Einträgen im Papierkorb und kommen mit ihnen zurück.`,
    );
  }
  if (lostLinks > 0) {
    notes.push(
      `${count(lostLinks, "Verknüpfung ist", "Verknüpfungen sind")} weg, weil das andere Ende endgültig gelöscht wurde.`,
    );
  }
  return notes;
}

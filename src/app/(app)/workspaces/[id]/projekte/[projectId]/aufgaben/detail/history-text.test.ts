import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "@/lib/tasks";
import { historyText } from "./history-text";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const known = {
  names: {
    [id(1)]: "Offen",
    [id(2)]: "Erledigt",
    [id(3)]: "Konto Ada",
    [id(4)]: "Dringend-Etikett",
    [id(5)]: "Projekt A",
    [id(6)]: "Heute",
    [id(7)]: "Aufwand",
    [id(8)]: "Kunde",
  },
  shortIds: {},
  fieldTypes: { [id(7)]: "number" as const, [id(8)]: "single_select" as const },
};
const text = (field: string, oldValue: unknown, newValue: unknown) =>
  historyText({ field, oldValue, newValue } as HistoryEntry, known);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;
const cases: [string, unknown, unknown, string][] = [
  ["created", null, "Neu", "hat die Aufgabe „Neu“ angelegt"],
  ["deleted", null, null, "hat die Aufgabe in den Papierkorb gelegt"],
  ["milestone", false, true, "als Meilenstein gekennzeichnet"],
  ["milestone", true, false, "Kennzeichnung als Meilenstein entfernt"],
  ["restored", null, null, "hat die Aufgabe wiederhergestellt"],
  ["title", "a", "b", "den Titel von „a“ auf „b“"],
  ["status", id(1), id(2), "von „Offen“ auf „Erledigt“"],
  ["type", null, id(9), "den Typ von leer auf (nicht mehr vorhanden)"],
  ["priority", "none", "high", "von „Keine“ auf „Hoch“"],
  ["labels", [], [id(4), id(9)], "auf „Dringend-Etikett“, (nicht mehr"],
  ["assignee", id(3), null, "von „Konto Ada“ auf leer"],
  [
    "agent",
    null,
    { id: id(9), name: "Nachtlauf", account: { id: id(3), name: "Konto Ada" } },
    "den Agent von leer auf „Nachtlauf“ (Konto Ada) geändert",
  ],
  ["planned", null, { date: "2027-03-01" }, "von leer auf 01.03.2027"],
  [
    "deadline",
    null,
    { at: "2027-03-01T11:00:00.000Z", timeZone: "Europe/Berlin" },
    "01.03.2027, 12:00 Uhr (Europe/Berlin)",
  ],
  ["description", { length: 3 }, { length: 9 }, "vorher 3, jetzt 9 Zeichen"],
  ["claim", null, { expiresAt: "2027-03-01T11:00:00.000Z" }, "übernommen"],
  ["claim", { expiresAt: "2027-03-01T11:00:00.000Z" }, null, "beendet"],
  ["projects", null, id(5), "dem Projekt „Projekt A“ zugeordnet"],
  ["projects", id(5), null, "aus dem Projekt „Projekt A“ genommen"],
  [
    "attachments",
    null,
    { file: id(9), name: "Entwurf.png" },
    "hat die Datei „Entwurf.png“ angehängt",
  ],
  [
    "attachments",
    { file: id(9), name: "Entwurf.png" },
    null,
    "hat den Anhang „Entwurf.png“ gelöst",
  ],
  ["blockedBy", null, id(9), "auf (nicht mehr vorhanden) wartet"],
  ["blocks", id(9), null, "hat entfernt"],
  [
    "section",
    { project: id(5), section: null },
    { project: id(5), section: id(6) },
    "von ohne Abschnitt nach Abschnitt „Heute“",
  ],
  [
    "position",
    { project: id(5), position: "1" },
    { project: id(5), position: "2" },
    "in der Reihenfolge verschoben",
  ],
  [`customFields.${id(7)}`, 1.5, 2, "„Aufwand“ von 1,5 auf 2"],
  [`customFields.${id(8)}`, null, id(9), "auf (nicht mehr vorhanden)"],
  [`customFields.${id(9)}`, null, id(3), "nicht mehr vorhandenes Feld"],
  ["parent", null, id(1), "hat die Aufgabe „Offen“ untergeordnet"],
  ["parent", id(9), null, "übergeordneten Aufgabe (nicht mehr vorhanden)"],
  ["subtasks", null, id(1), "Unteraufgabe „Offen“ hinzugefügt"],
  ["subtasks", id(1), null, "Unteraufgabe „Offen“ entfernt"],
  ["neueArt", null, id(9), "hat etwas an der Aufgabe geändert"],
];

describe("historyText", () => {
  it.each(cases)("says what happened to %s", (field, from, to, expected) => {
    const sentence = text(field, from, to);
    expect(sentence).toContain(expected);
    expect(sentence).not.toMatch(UUID);
  });

  it.each<[string, unknown, unknown, string]>([
    ["text to choice", "Heute", id(6), "von „Heute“ auf „Heute“"],
    ["choice to text", id(6), "Heute", "von „Heute“ auf „Heute“"],
    ["several choices", [id(6), id(4)], "a", "„Heute“, „Dringend-Etikett“ auf"],
    ["an emptied value", "bald", null, "von „bald“ auf leer"],
    ["a date", "2027-03-01", "2027-03-01", "von 01.03.2027 auf"],
    ["yes to number", false, 0, "von Nein auf 0"],
    ["a word objects know", "constructor", null, "von „constructor“ auf leer"],
  ])("shows a converted field: %s", (_, from, to, expected) => {
    expect(text(`customFields.${id(7)}`, from, to)).toContain(expected);
  });
});

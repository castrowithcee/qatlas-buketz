import { describe, expect, it } from "vitest";
import type { BaseDeletionPreview } from "@/lib/bases";
import { deletionLines, restoreNotes } from "./base-trash-text";

const nothing: BaseDeletionPreview = {
  status: "ok",
  restorableUntil: null,
  entryCount: 0,
  linkCount: 0,
  commentCount: 0,
  otherSide: null,
  linkFields: [],
  hiddenLinkFields: 0,
  dependents: [],
  hiddenDependents: 0,
  views: [],
  hiddenViews: 0,
  appCount: 0,
  ruleCount: 0,
  shownOn: null,
};
const table = {
  kind: "table",
  baseId: "base",
  tableId: "table",
  version: 1,
} as const;
const field = {
  id: "f",
  name: "Weingut",
  tableId: "other",
  tableName: "Güter",
  baseId: "base",
  baseName: "Keller",
};

describe("deletionLines", () => {
  it("names the pages that show a table and what is over for good", () => {
    const page = (n: number) => ({ id: `p${n}`, title: `Seite ${n}` });
    const linesOf = (shownOn: BaseDeletionPreview["shownOn"]) =>
      deletionLines({ ...nothing, shownOn }, table, null).slice(0, -1);
    expect(
      linesOf({
        pageCount: 5,
        pages: [page(1), page(2)],
        hiddenPageCount: 2,
        publicCount: 1,
      }),
    ).toEqual([
      "5 Seiten zeigen die Tabelle dann nicht mehr: „Seite 1“, „Seite 2“, 1 weitere und 2 weitere, die du nicht siehst. Nach dem Wiederherstellen erscheint sie dort wieder.",
      "1 öffentliche Freigabe auf einer Seite endet dadurch. Sie kommt auch mit dem Wiederherstellen nicht zurück.",
    ]);
    expect(
      linesOf({ pageCount: 1, pages: [], hiddenPageCount: 1, publicCount: 0 }),
    ).toEqual([
      "1 Seite, die du nicht siehst, zeigt die Tabelle dann nicht mehr. Nach dem Wiederherstellen erscheint sie dort wieder.",
    ]);
    expect(
      linesOf({ pageCount: 0, pages: [], hiddenPageCount: 0, publicCount: 0 }),
    ).toEqual([]);
  });

  it("says only until when it comes back when nothing else changes", () => {
    expect(deletionLines(nothing, table, "1. Mai")).toEqual([
      "Bis 1. Mai lässt sich alles aus dem Papierkorb zurückholen.",
    ]);
  });

  it("names what is affected and counts what is hidden", () => {
    const lines = deletionLines(
      {
        ...nothing,
        entryCount: 2,
        linkCount: 1,
        commentCount: 3,
        linkFields: [field],
        hiddenLinkFields: 1,
        hiddenViews: 2,
        appCount: 2,
        ruleCount: 2,
      },
      table,
      null,
    );
    expect(lines).toContain("2 Einträge gehen mit.");
    expect(lines).toContain("1 Verknüpfung zwischen Einträgen entfällt.");
    expect(lines).toContain("3 Kommentare gehen mit.");
    expect(lines).toContain(
      "2 Regeln ruhen, solange die Tabelle im Papierkorb ist.",
    );
    expect(lines).toContain(
      "Diese Verknüpfungsfelder verlieren ihre Ziele: „Weingut“ (Tabelle Güter) und 1 weitere, die du nicht siehst.",
    );
    expect(lines).toContain(
      "Gespeicherte Ansichten gehen mit: 2, die du nicht siehst.",
    );
    expect(lines).toContain("2 Apps nutzen das und zeigen es dann nicht mehr.");
    expect(
      deletionLines(
        { ...nothing, ruleCount: 1 },
        { ...table, kind: "field", fieldId: "f" },
        null,
      ),
    ).toContain("1 Regel braucht das Feld und hält an.");
  });
});

it("does not give the least number of links for the exact one", () => {
  const field = { kind: "field", fieldId: "f" } as const;
  const lines = deletionLines(
    { ...nothing, entryCount: 1, linkCount: 1 },
    { ...table, ...field },
    null,
    true,
  );
  expect(lines).toContain(
    "Mindestens 1 Verknüpfung zwischen Einträgen entfällt.",
  );
  expect(lines[0]).toMatch(/^Mindestens 1 Eintrag hat /);
});

describe("restoreNotes", () => {
  it("is empty when everything is as before", () => {
    expect(
      restoreNotes({ unavailable: [], waitingLinks: 0, lostLinks: 0 }),
    ).toEqual([]);
  });

  it("names what does not work and what did not come back", () => {
    expect(
      restoreNotes({
        unavailable: [{ ...field, reason: "missing" }],
        waitingLinks: 2,
        lostLinks: 1,
      }),
    ).toHaveLength(3);
  });

  it("gives no number of links that are hidden", () => {
    const [note] = restoreNotes({ hiddenTakenLinks: 1 });
    expect(note).toMatch(/^Weitere Verknüpfungen, die du nicht siehst/);
  });
});

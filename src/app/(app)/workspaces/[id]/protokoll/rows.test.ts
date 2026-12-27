import { describe, expect, it } from "vitest";
import type { AuditContent, AuditLine } from "@/lib/audit";
import { toLogRow } from "./rows";

const HIDDEN = {
  state: "hidden",
  id: null,
  kind: null,
  name: null,
} as const;

const content = (more: Partial<AuditContent>): AuditContent => ({
  kind: "task",
  final: false,
  at: "2027-01-01T10:00:00.000Z",
  hidden: false,
  gone: false,
  id: "c",
  titleId: "c",
  title: "Angebot",
  version: null,
  contents: null,
  before: null,
  after: null,
  places: [],
  ...more,
});

const line = (more: Partial<AuditLine>): AuditLine => ({
  id: "l",
  action: "deleted",
  actor: {
    type: "token",
    account: { id: "a", name: "Mira", deleted: false },
    token: { id: "t", name: "Nachtlauf", deleted: false },
    automation: null,
  },
  channel: "api",
  reason: null,
  place: null,
  startedAt: "2027-01-01T10:00:00.000Z",
  endedAt: "2027-01-01T10:00:00.000Z",
  count: 1,
  kinds: [{ kind: "task", final: false, count: 1 }],
  content: content({}),
  ...more,
});

describe("toLogRow", () => {
  it("names agent, content and channel", () => {
    expect(toLogRow(line({}), "w")).toMatchObject({
      who: "Agent ‚Nachtlauf‘ für Mira",
      what: "hat die Aufgabe „Angebot“ gelöscht",
      cells: ["", "API"],
      avatar: { kind: "agent" },
    });
  });

  it("says only that something happened at a hidden place", () => {
    const row = toLogRow(
      line({
        place: HIDDEN,
        content: content({ hidden: true, id: null, title: null }),
      }),
      "w",
    );
    expect(row.what).toBe("hat eine Aufgabe gelöscht");
    expect(row.cells?.[0]).toBe("Keine Berechtigung");
    expect(row.contents).toEqual([
      { name: "Keine Berechtigung", notes: ["Aufgabe"] },
    ]);
  });

  it("counts several and speaks of unknown kinds", () => {
    const kinds = [{ kind: "rocket", final: true, count: 3 }] as never;
    expect(
      toLogRow(line({ count: 3, kinds, content: null }), "w"),
    ).toMatchObject({
      what: "hat 3 Inhalte endgültig gelöscht",
      contents: null,
    });
  });

  it("puts a changed setting into words", () => {
    const row = toLogRow(
      line({
        action: "settings",
        kinds: [{ kind: "audit_retention", final: false, count: 1 }],
        content: content({
          kind: "audit_retention",
          title: null,
          before: { months: 24 },
          after: { months: 1 },
        }),
      }),
      "w",
    );
    expect(row.what).toBe("hat die Aufbewahrung des Protokolls geändert");
    expect(row.details).toContainEqual({
      label: "Änderung",
      before: "24 Monate",
      after: "1 Monat",
    });
  });
});

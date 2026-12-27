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
  from: null,
  to: null,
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
    expect(toLogRow(line({}), "w", "UTC")).toMatchObject({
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
      "UTC",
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
      toLogRow(line({ count: 3, kinds, content: null }), "w", "UTC"),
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
      "UTC",
    );
    expect(row.what).toBe("hat die Aufbewahrung des Protokolls geändert");
    expect(row.details).toContainEqual({
      label: "Änderung",
      before: "24 Monate",
      after: "1 Monat",
    });
  });

  it("names both sides of a move and never a hidden one", () => {
    const place = {
      state: "available",
      id: "p",
      kind: "project",
      name: "Katalog",
    } as const;
    const moved = (more: Partial<AuditContent>) =>
      toLogRow(
        line({ action: "moved", place, content: content(more) }),
        "w",
        "UTC",
      );
    const row = moved({ places: [place], from: [place], to: [HIDDEN] });
    expect(row.what).toBe("hat die Aufgabe „Angebot“ verschoben");
    expect(row.details).toContainEqual({
      label: "Änderung",
      before: "Katalog",
      after: "Keine Berechtigung",
    });
    expect(
      moved({
        kind: "page",
        before: { parent: null },
        after: { parent: { id: null, title: null } },
      }).details,
    ).toContainEqual({
      label: "Änderung",
      before: "Oberste Ebene",
      after: "Keine Berechtigung",
    });
  });

  it("tells whether a share begins, changes or ends", () => {
    const link = (searchable: boolean) => ({ public: "link", searchable });
    const guests = {
      public: "guests",
      mayDraw: true,
      expiresAt: "2027-01-31T23:30:00.000Z",
    };
    const shared = (before: object | null, after: object | null) =>
      toLogRow(
        line({
          action: "shared",
          content: content({ before, after } as Partial<AuditContent>),
        }),
        "w",
        "Europe/Berlin",
      );
    expect(shared(null, link(false)).what).toBe(
      "hat „Angebot“ öffentlich freigegeben",
    );
    expect(shared(link(false), link(true)).what).toBe(
      "hat den öffentlichen Zugang zu „Angebot“ geändert",
    );
    const ended = shared(guests, null);
    expect(ended.what).toBe("hat den öffentlichen Zugang zu „Angebot“ beendet");
    expect(ended.details).toContainEqual({
      label: "Änderung",
      before: "Link für Gäste, Zeichnen erlaubt, bis 01.02.2027, 00:30",
      after: "Nicht öffentlich",
    });
  });

  it("tells how something was exported, not as a change", () => {
    const row = toLogRow(
      line({
        action: "exported",
        kinds: [{ kind: "page", final: false, count: 1 }],
        content: content({
          kind: "page",
          contents: 3,
          after: { format: "markdown", subpages: true },
        }),
      }),
      "w",
      "UTC",
    );
    expect(row.what).toBe("hat die Seite „Angebot“ exportiert");
    expect(row.details.map(({ label }) => label)).not.toContain("Änderung");
    expect(row.contents?.[0]?.notes).toEqual([
      "Seite",
      "mit 3 Inhalten",
      "als Markdown",
      "mit Unterseiten",
    ]);
  });
});

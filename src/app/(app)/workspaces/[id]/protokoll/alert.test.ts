import { describe, expect, it, vi } from "vitest";
import { alertHint } from "./alert-data";
import { withCheck } from "./alert-row";
import type { AuditRow } from "./rows";

vi.mock("@/lib/audit/alerts", () => ({}));

const row: AuditRow = {
  id: "line",
  at: "2027-01-02T08:00:00.000Z",
  avatar: { kind: "person", name: "Ada" },
  who: "Ada",
  what: "hat 27 Aufgaben gelöscht",
  details: [],
  contents: null,
};
const check = { id: "a", contents: 27, checkedAt: null, checkedBy: null };

describe("alerts in the log", () => {
  it("marks a line until it is checked, then tells who did and when", () => {
    const open = withCheck(row, check, "Europe/Berlin");
    expect(open.badge).toBeTruthy();
    expect(open.details).toEqual([]);
    const done = withCheck(
      open,
      {
        ...check,
        checkedAt: "2027-01-02T09:40:00.000Z",
        checkedBy: { id: "b", name: "Bo", deleted: false },
      },
      "Europe/Berlin",
    );
    expect(done.badge).toBeUndefined();
    expect(done.details).toEqual([
      { label: "Geprüft", value: "Bo, 02.01.2027, 10:40" },
    ]);
  });

  it("tells who, how much, when, how long and where", () => {
    expect(
      alertHint(
        {
          id: "a",
          lineId: "line",
          action: "deleted",
          actor: {
            type: "token",
            automation: null,
            account: { id: "b", name: "Bo", deleted: false },
            token: { id: "t", name: "Nachtlauf", deleted: false },
          },
          contents: 27,
          startedAt: "2027-01-02T06:42:00.000Z",
          endedAt: "2027-01-02T06:49:00.000Z",
          place: {
            state: "available",
            id: "p",
            kind: "project",
            name: "Haus",
          },
          morePlaces: 0,
        },
        "w",
        "2027-01-02T09:00:00.000Z",
        "Europe/Berlin",
      ),
    ).toEqual({
      id: "a",
      contents: 27,
      what: "Agent ‚Nachtlauf‘ für Bo hat 27 Inhalte gelöscht",
      when: "Heute, 07:42, innerhalb von 7 Minuten, im Projekt „Haus“",
      href: "/workspaces/w/protokoll?vorgang=line",
    });
  });
});

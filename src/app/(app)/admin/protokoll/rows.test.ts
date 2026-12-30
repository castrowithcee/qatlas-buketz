import { describe, expect, it } from "vitest";
import type { AccountEvent } from "@/lib/accounts/administration";
import { readable, toLogRow } from "./rows";

const event = (part: Partial<AccountEvent>): AccountEvent => ({
  id: "1",
  createdAt: new Date("2027-01-01T10:00:00Z"),
  action: "setting_changed",
  actor: { id: "a", name: "Anna" },
  target: null,
  workspace: null,
  setting: null,
  details: null,
  ...part,
});

describe("the rows of the log of the instance", () => {
  it("shows any value of a setting, also of an unknown one", () => {
    expect(
      toLogRow(
        event({
          setting: "new.limits",
          details: {
            secret: false,
            before: null,
            after: { on: true, nets: ["a", "b"], per: { minute: 5 } },
          },
        }),
      ),
    ).toMatchObject({
      what: "hat die Einstellung „new.limits“ geändert",
      details: [
        {
          before: "Nichts",
          after: "on: Ja\nnets: a, b\nper:\n  minute: 5",
        },
      ],
    });
    expect(readable([])).toBe("Nichts");
  });

  it("tells of a secret only what happened to it", () => {
    expect(
      toLogRow(
        event({
          setting: "sign_in.turnstile",
          details: { secret: true, change: "removed" },
        }),
      ).details,
    ).toEqual([{ label: "Änderung", value: "Entfernt" }]);
  });

  it("names an invited person who is gone, and the app as who acted", () => {
    expect(
      toLogRow(
        event({
          action: "account_invited",
          target: { id: null, name: null },
        }),
      ).what,
    ).toBe("hat Eingeladene Person eingeladen");
    expect(
      toLogRow(
        event({
          action: "version_changed",
          actor: null,
          details: { secret: false, before: "0.1.0", after: "0.2.0" },
        }),
      ),
    ).toMatchObject({
      who: "Qatlas One",
      what: "läuft in Version 0.2.0",
      avatar: { kind: "system" },
    });
  });

  it("names a changed limit of the storage as people read it", () => {
    expect(
      toLogRow(
        event({
          action: "storage_limit_changed",
          workspace: { id: "w", name: "Vertrieb" },
          details: { secret: false, before: null, after: 50 * 1024 ** 3 },
        }),
      ),
    ).toMatchObject({
      what: "hat die Speichergrenze für den Workspace „Vertrieb“ geändert",
      details: [{ label: "Grenze", before: "Ohne Grenze", after: "50 GB" }],
    });
  });
});

import { describe, expect, it } from "vitest";
import type { Inspection } from "./index";
import type { InspectionEndReason, InspectionLogEntry } from "./log";
import { INSPECTED_KINDS, loosens, type InspectionRules } from "./rules";
import type { InspectionSettings } from "./settings";
import { barOf, logText, omittedText, ruleSentences } from "./text";

const timeZone = "Europe/Berlin";
const olga = { id: "o", name: "Olga" };
const mia = { id: "m", name: "Mia" };

const entry = (input: Partial<InspectionLogEntry>): InspectionLogEntry => ({
  id: "e",
  at: "2026-07-01T10:00:00Z",
  kind: "opened",
  account: olga,
  member: null,
  inspection: {
    id: "i",
    member: mia,
    account: olga,
    reason: "Übergabe fehlt",
    openedAt: "2026-07-01T10:00:00Z",
    // Already the next day in the zone.
    endsAt: "2026-07-08T22:30:00Z",
    closedAt: null,
  },
  object: null,
  target: null,
  endReason: null,
  rule: null,
  oldValue: null,
  newValue: null,
  appliesAt: null,
  ...input,
});
const log = (input: Partial<InspectionLogEntry>, mine = false) =>
  logText(entry(input), { mine, timeZone });

describe("the log", () => {
  it("says who opened what, why and until when in the zone of the reader", () => {
    expect(log({})).toBe(
      "hat den persönlichen Bereich von Mia geöffnet, bis 09.07.2026. Begründung: Übergabe fehlt",
    );
    expect(log({}, true)).toMatch(/^hat deinen persönlichen Bereich geöffnet/);
    const page = { kind: "page", id: "p", title: "Halle 3" } as const;
    expect(log({ kind: "object_opened", object: page }, true)).toBe(
      "hat die Seite „Halle 3“ aus deinem persönlichen Bereich geöffnet",
    );
    const target = { id: "t", name: "Lager" };
    expect(log({ kind: "copied", object: page, target })).toBe(
      "hat die Seite „Halle 3“ aus dem persönlichen Bereich von Mia nach „Lager“ kopiert",
    );
  });

  it("tells whoever does not see an object only its kind", () => {
    for (const kind of INSPECTED_KINDS) {
      const object = { kind, id: null, title: null };
      const text = log({ kind: "copied", object }, true);
      expect(text, kind).toMatch(
        /^hat (die|ein|eine|einen) .+ aus deinem persönlichen Bereich ins Team kopiert$/,
      );
      expect(text, kind).not.toContain("null");
    }
  });

  it("has a sentence for every way to end", () => {
    const by: InspectionEndReason[] = ["by_account", "by_other"];
    for (const endReason of by) {
      expect(log({ kind: "ended", endReason })).toMatch(/^hat .+ beendet$/);
    }
    for (const endReason of [
      "expired",
      "setting_off",
      "area_gone",
      "membership_ended",
      "right_lost",
      "instance_admin",
      "account_locked",
    ] as const) {
      const text = log({ kind: "ended", account: null, endReason });
      expect(text, endReason).toMatch(
        /^Der Zugriff von Olga auf den persönlichen Bereich von Mia ist zu Ende\. [A-Z]/,
      );
      expect(text, endReason).not.toContain("undefined");
    }
  });

  it("names a changed rule with both values", () => {
    const rule = {
      inspection: null,
      rule: "notify",
      oldValue: "now",
      newValue: "after_end",
    } as const;
    expect(log({ ...rule, kind: "rule_changed" })).toBe(
      "hat „Mitglied benachrichtigen“ geändert: „Nach dem Ende“ statt „Sofort“",
    );
    const loose = {
      ...rule,
      kind: "rule_loosened",
      appliesAt: "2026-07-08T10:00:00Z",
    } as const;
    expect(log(loose)).toBe(
      "hat „Mitglied benachrichtigen“ gelockert, ab 08.07.2026: „Nach dem Ende“ statt „Sofort“",
    );
    expect(log({ ...loose, account: null })).toMatch(/^Ab 08\.07\.2026 gilt/);
    expect(
      log({
        ...rule,
        kind: "rule_kept",
        newValue: "now",
        oldValue: "after_end",
      }),
    ).toContain("Es bleibt bei „Sofort“");
    expect(
      log({ kind: "rule_changed", inspection: null, rule: "notice" }),
    ).toBe("hat den eigenen Hinweis des Workspace geändert");
    expect(
      log({
        ...rule,
        kind: "rule_changed",
        rule: "departure_days",
        oldValue: "30",
        newValue: "90",
      }),
    ).toBe(
      "hat „Bereich nach dem Ausscheiden behalten“ geändert: „90 Tage“ statt „30 Tage“",
    );
  });

  it("tells what becomes of the area of a former member", () => {
    const of = (input: Partial<InspectionLogEntry>, mine = false) =>
      log(
        {
          account: null,
          inspection: null,
          member: mia,
          appliesAt: "2026-07-31T10:00:00Z",
          ...input,
        },
        mine,
      );
    const deletion =
      "Der persönliche Bereich von Mia wird am 31.07.2026 gelöscht";
    expect(of({ kind: "departed", account: olga })).toBe(
      `hat Mia aus dem Workspace entfernt. ${deletion}`,
    );
    expect(of({ kind: "departed", account: mia })).toBe(
      `hat den Workspace verlassen. ${deletion}`,
    );
    expect(of({ kind: "departed" })).toBe(
      `Mia gehört nicht mehr zum Workspace. ${deletion}`,
    );
    expect(of({ kind: "departure_extended", account: olga })).toBe(
      "hat die Frist für den persönlichen Bereich von Mia verlängert. Er wird am 31.07.2026 gelöscht",
    );
    expect(of({ kind: "deletion_announced" })).toBe(
      `${deletion}. Die Owner haben einen Hinweis bekommen`,
    );
    expect(of({ kind: "returned", appliesAt: null })).toBe(
      "Mia ist zurück im Workspace und hat den persönlichen Bereich wieder",
    );
    expect(of({ kind: "area_deleted", appliesAt: null })).toBe(
      "Der persönliche Bereich von Mia wurde endgültig gelöscht",
    );
    for (const kind of [
      "departed",
      "departure_extended",
      "deletion_announced",
      "returned",
      "area_deleted",
    ] as const) {
      expect(of({ kind }, true), kind).not.toContain("Mia");
    }
  });
});

describe("the bar of an inspection", () => {
  const bar = (input: Partial<Inspection>, accountId = "x") =>
    barOf(
      {
        id: "i",
        state: "open",
        member: mia,
        account: olga,
        approver: null,
        reason: "Übergabe fehlt",
        requestedAt: "2026-07-01T10:00:00Z",
        openedAt: "2026-07-01T10:00:00Z",
        endsAt: null,
        own: false,
        canAnswer: false,
        ...input,
      },
      { accountId, timeZone },
    );

  it("offers what the role in it allows", () => {
    expect(bar({ own: true })).toMatchObject({
      title: "Zugriff auf den persönlichen Bereich von Mia",
      detail: "Bis auf Widerruf. Übergabe fehlt",
      isOwnOpen: true,
      actions: ["end"],
    });
    expect(bar({})).toMatchObject({
      title: "Olga hat Zugriff auf den persönlichen Bereich von Mia",
      isOwnOpen: false,
      actions: ["end"],
    });
    expect(bar({}, "m").title).toBe(
      "Olga hat Zugriff auf deinen persönlichen Bereich",
    );
    const waits = { state: "requested", approver: { id: "p", name: "Pia" } };
    expect(bar({ ...waits, own: true } as Partial<Inspection>)).toMatchObject({
      title: "Wartet auf Zustimmung von Pia",
      actions: ["withdraw"],
    });
    expect(
      bar({ ...waits, canAnswer: true } as Partial<Inspection>),
    ).toMatchObject({
      title: "Olga bittet um deine Zustimmung",
      actions: ["agree", "decline"],
    });
    expect(bar(waits as Partial<Inspection>).actions).toEqual([]);
  });
});

describe("what counts", () => {
  const sentences = (
    rules: Partial<InspectionRules>,
    waiting: InspectionSettings["waiting"] = [],
    ownerName: string | null = null,
  ) =>
    ruleSentences(
      {
        rules: {
          access: "reason",
          second_person: "off",
          notify: "now",
          keep_months: "24",
          notice: "",
          ...rules,
        },
        waiting,
      },
      { workspaceName: "Weinhof", ownerName, timeZone },
    );
  const appliesAt = "2026-07-08T10:00:00Z";

  it("tells the owner of the area what is possible", () => {
    expect(sentences({})).toEqual([
      "Nur du und wen du einlädst.",
      "Bei einem Ausfall kann Weinhof den Bereich mit Begründung öffnen. Du erfährst davon.",
      "Jeder Zugriff steht im Protokoll, das 24 Monate lang aufbewahrt wird.",
    ]);
    expect(sentences({ access: "off" })).toEqual([
      "Nur du und wen du einlädst.",
    ]);
    expect(
      sentences({ second_person: "on", notify: "after_end" }, [], "Mia")[1],
    ).toBe(
      "Bei einem Ausfall kann Weinhof den Bereich mit Begründung und Zustimmung einer zweiten Person öffnen. Mia erfährt davon, sobald der Zugriff endet, spätestens nach 30 Tagen.",
    );
  });

  it("names what gets looser with its day", () => {
    expect(
      sentences({ access: "off" }, [
        { rule: "access", value: "reason", appliesAt },
      ])[1],
    ).toMatch(/^Ab 08\.07\.2026 kann bei einem Ausfall Weinhof/);
    const changes = sentences({ second_person: "on" }, [
      { rule: "keep_months", value: "12", appliesAt },
      { rule: "second_person", value: "off", appliesAt },
      { rule: "notify", value: "after_end", appliesAt },
    ]).slice(3);
    expect(changes).toEqual([
      "Ab 08.07.2026 braucht es dafür keine Zustimmung einer zweiten Person mehr.",
      "Ab 08.07.2026 erfährst du davon erst, wenn der Zugriff endet, spätestens nach 30 Tagen.",
      "Ab 08.07.2026 wird das Protokoll nur noch 12 Monate lang aufbewahrt.",
    ]);
  });

  it("knows which value is looser", () => {
    expect(loosens("access", "off", "reason")).toBe(true);
    expect(loosens("access", "reason", "off")).toBe(false);
    expect(loosens("keep_months", "24", "36")).toBe(false);
    expect(loosens("keep_months", "unlimited", "36")).toBe(true);
  });
});

it("names in one sentence what a copy lacks", () => {
  expect(omittedText([])).toBeNull();
  expect(omittedText(["comments", "labels", "comments"])).toBe(
    "Nicht mitkopiert: Kommentare und Etiketten.",
  );
});

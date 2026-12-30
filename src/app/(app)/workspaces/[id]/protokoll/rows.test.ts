import { describe, expect, it } from "vitest";
import type { AuditContent, AuditLine } from "@/lib/audit";
import { settingsChange } from "./settings";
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
  subject: null,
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

  it("tells whom a change of members, groups and access concerns", () => {
    const mira = { type: "account", id: "m", name: "Mira", deleted: false };
    const role = (name: string) => ({ role: { id: name, name } });
    const told = (
      action: AuditLine["action"],
      more: object,
      kind: AuditContent["kind"] = "member",
    ) => {
      const row = toLogRow(
        line({
          action,
          content: content({ kind, title: null, ...more } as never),
        }),
        "w",
        "UTC",
      );
      const change = row.details.find(({ label }) => label === "Änderung");
      return [row.what, change && "before" in change && change.before];
    };
    expect(
      told("members", {
        subject: mira,
        before: role("Gast"),
        after: role("Mitglied"),
      }),
    ).toEqual(["hat die Rolle von Mira geändert", "Gast"]);
    expect(
      told(
        "members",
        {
          subject: { type: "invitation", id: null, name: null, deleted: false },
          after: role("Gast"),
        },
        "invitation",
      ),
    ).toEqual(["hat eine Person eingeladen", "Nicht eingeladen"]);
    expect(
      told(
        "groups",
        { title: "Vertrieb", subject: mira, before: { lead: true } },
        "group",
      ),
    ).toEqual(["hat Mira aus der Gruppe „Vertrieb“ entfernt", "Leitung"]);
    expect(
      told(
        "access",
        { title: "Katalog", subject: mira, after: role("Bearbeiten") },
        "project",
      ),
    ).toEqual([
      "hat für Mira den Zugriff auf das Projekt „Katalog“ erlaubt",
      "Kein Zugriff",
    ]);
    // Only the permissions that differ.
    expect(
      told(
        "roles",
        {
          title: "Prüfer",
          before: {
            name: "Prüfer",
            permissions: ["project.comment", "project.view"],
          },
          after: { name: "Prüfer", permissions: ["project.view"] },
        },
        "role",
      ),
    ).toEqual(["hat die Rolle „Prüfer“ geändert", "Prüfer, mit: Kommentieren"]);
  });

  it("says nothing about whom when the place is hidden", () => {
    const row = toLogRow(
      line({
        action: "access",
        place: HIDDEN,
        content: content({ kind: "project", hidden: true, title: null }),
      }),
      "w",
      "UTC",
    );
    expect(row.what).toBe("hat 1 Änderung an Zugriffen vorgenommen");
  });

  it("tells of tokens, settings, webhooks, catalogs and fields", () => {
    const told = (
      action: AuditLine["action"],
      kind: string,
      more: Partial<AuditContent>,
    ) => {
      const row = toLogRow(
        line({
          action,
          content: content({ kind: kind as never, ...more }),
        }),
        "w",
        "UTC",
      );
      const change = row.details.find(({ label }) => label === "Änderung");
      return [row.what, change && "after" in change && change.after];
    };
    const scope = { readOnly: true, places: [HIDDEN] };
    expect(
      told("tokens", "token", { title: "Nachtlauf", after: scope }),
    ).toEqual([
      "hat dem Token „Nachtlauf“ Zugriff gegeben",
      "Recht: Nur lesen\nUmfang: Keine Berechtigung",
    ]);
    expect(
      told("tokens", "token", { title: "Nachtlauf", before: scope }),
    ).toEqual(["hat dem Token „Nachtlauf“ den Zugriff entzogen", "Nichts"]);
    expect(
      told("tokens", "token", {
        title: "Nachtlauf",
        before: scope,
        after: { readOnly: false, places: null },
      }),
    ).toEqual([
      "hat das Token „Nachtlauf“ geändert",
      "Recht: Lesen und schreiben\nUmfang: Ganzer Workspace",
    ]);
    expect(
      told("tokens", "token", {
        title: "Nachtlauf",
        before: { readOnly: false, places: null },
        after: { cause: "password" },
      }),
    ).toEqual([
      "hat mit einem neuen Passwort das Token „Nachtlauf“ beendet",
      "Grund: Neues Passwort",
    ]);
    const claude = {
      ...{ readOnly: false, places: null },
      assistant: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    };
    const ofClaude = (before: object | null, after: object | null) =>
      told("tokens", "token", { title: "Claude", before, after } as never);
    expect(ofClaude(null, claude)).toEqual([
      "hat den Assistenten „Claude“ mit dem Workspace verbunden",
      "Recht: Lesen und schreiben\nUmfang: Ganzer Workspace\nAssistent: Claude",
    ]);
    expect(ofClaude(claude, { ...claude, readOnly: true })[0]).toBe(
      "hat den Assistenten „Claude“ geändert",
    );
    const ended = "vom Workspace getrennt";
    for (const [after, how, why] of [
      [null, "", "Nichts"],
      [
        { cause: "password" },
        "mit einem neuen Passwort ",
        "Grund: Neues Passwort",
      ],
      [{ cause: "unused" }, "", "Grund: 90 Tage nicht benutzt"],
      [{ cause: "reused" }, "", "Grund: Zugang ein zweites Mal verwendet"],
    ] as const) {
      expect(ofClaude(claude, after)).toEqual([
        `hat ${how}den Assistenten „Claude“ ${ended}`,
        why,
      ]);
    }
    const narrowed = {
      readOnly: false,
      places: null,
      levels: { projects: "read", knowledge: "none", bases: "edit" },
      withheld: ["export", "import"],
    };
    const before = { readOnly: false, places: null };
    // The side from before the levels says what it left out.
    expect(
      settingsChange(
        content({ kind: "token", before, after: narrowed }),
        "UTC",
      ),
    ).toEqual({
      before:
        "Recht: Lesen und schreiben\nUmfang: Ganzer Workspace\nStufen: Projekte: Verwalten, Wissen: Verwalten, Bases: Verwalten\nOhne Zusatzrecht: Nichts",
      after:
        "Recht: Lesen und schreiben\nUmfang: Ganzer Workspace\nStufen: Projekte: Lesen, Wissen: kein Zugriff, Bases: Bearbeiten\nOhne Zusatzrecht: Exportieren, Importieren",
    });
    expect(
      told("tokens", "token", { title: "Nachtlauf", after: narrowed })[1],
    ).toContain("Stufen: Projekte: Lesen");
    expect(
      settingsChange(content({ kind: "token", before: narrowed }), "UTC")
        ?.before,
    ).toContain("Ohne Zusatzrecht: Exportieren, Importieren");
    expect(
      settingsChange(
        content({
          ...{ kind: "token", before },
          after: { ...before, chat: "write", granted: ["automate"] },
        }),
        "UTC",
      ),
    ).toEqual({
      before:
        "Recht: Lesen und schreiben\nUmfang: Ganzer Workspace\nChat: kein Zugriff\nMit Zusatzrecht: Nichts",
      after:
        "Recht: Lesen und schreiben\nUmfang: Ganzer Workspace\nChat: Schreiben\nMit Zusatzrecht: Webhooks und Regeln",
    });
    const ending = { ...before, expiresAt: "2027-03-31T21:59:59.999+00:00" };
    expect(
      settingsChange(
        content({ kind: "token", before, after: ending }),
        "Europe/Berlin",
      ),
    ).toEqual({
      before:
        "Recht: Lesen und schreiben\nUmfang: Ganzer Workspace\nGültig: Unbegrenzt",
      after:
        "Recht: Lesen und schreiben\nUmfang: Ganzer Workspace\nGültig: Bis 31.03.2027, 23:59",
    });
    expect(
      told("settings", "workspace", {
        title: "Werk",
        before: { historyDays: 30, publicApps: false },
        after: { historyDays: null, publicApps: true, turnstileKeys: "set" },
      }),
    ).toEqual([
      "hat den Workspace „Werk“ geändert",
      "Verlauf: Unbegrenzt\nÖffentliche Apps: An\nSchlüssel von Turnstile: Gesetzt",
    ]);
    const shorter = { chatDays: 90, chatDaysFrom: "2027-03-31T10:00:00.000Z" };
    const kept = { kind: "workspace", before: { chatDays: null } } as const;
    expect(
      settingsChange(content({ ...kept, after: shorter }), "Europe/Berlin"),
    ).toEqual({
      before: "Nachrichten im Chat: Unbegrenzt",
      after: "Nachrichten im Chat: 90 Tage\nGültig ab: 31.03.2027, 12:00",
    });
    expect(
      told("settings", "project", {
        title: "Relaunch",
        before: {},
        after: { instructions: "set" },
      }),
    ).toEqual([
      "hat das Projekt „Relaunch“ geändert",
      "Anweisungen für Agents: Gesetzt",
    ]);
    expect(
      told("settings", "webhook", {
        title: "example.org",
        before: { paused: false },
        after: { paused: true, cause: "failing" },
      }),
    ).toEqual([
      "hat den Webhook an „example.org“ angehalten",
      "Pausiert: Ja\nGrund: der Empfänger antwortet nicht",
    ]);
    expect(
      told("settings", "automation", {
        title: null,
        after: { trigger: "task.created", action: "notify" },
      }),
    ).toEqual([
      "hat eine Regel angelegt",
      "Auslöser: Aufgabe angelegt\nAktion: Person benachrichtigen",
    ]);
    expect(
      told("settings", "base", {
        title: "Lager",
        before: { protection: "none", timeZone: "Europe/Berlin" },
        after: { protection: "restricted", timeZone: "Asia/Tokyo" },
      }),
    ).toEqual([
      "hat die Base „Lager“ geändert",
      "Schutz: Eingeschränkt\nZeitzone: Asia/Tokyo",
    ]);
    expect(
      told("settings", "app", {
        title: "Portal",
        before: { botProtection: "altcha", alwaysAtSignIn: false },
        after: { botProtection: "workspace", alwaysAtSignIn: true },
      }),
    ).toEqual([
      "hat die App „Portal“ geändert",
      "Schutz vor Bots: Wie im Workspace\nPrüfung bei der Anmeldung: Immer",
    ]);
    expect(
      told("settings", "project", {
        title: "Vorhaben",
        before: { sharing: "editors" },
        after: { sharing: "managers" },
      }),
    ).toEqual([
      "hat das Projekt „Vorhaben“ geändert",
      "Aufgaben teilen: Nur Verwalter",
    ]);
    expect(
      told("settings", "label", { title: "Dringend", before: { name: "x" } }),
    ).toEqual(["hat das Etikett „Dringend“ gelöscht", "Nichts"]);
    expect(
      told("settings", "field", {
        title: "Kunde",
        after: { target: "task", required: true },
      })[0],
    ).toBe("hat das Feld „Kunde“ zum Projekt hinzugefügt");
    expect(
      told("settings", "field", {
        title: "Kunde",
        before: {},
        after: { brandNew: 3, type: "rocket", constructor: "x" },
      }),
    ).toEqual([
      "hat das Feld „Kunde“ geändert",
      "brandNew: 3\nFeldtyp: rocket\nconstructor: x",
    ]);
  });

  it("offers no trash for a deleted workspace", () => {
    const row = toLogRow(
      line({
        kinds: [{ kind: "workspace", final: false, count: 1 }],
        content: content({ kind: "workspace", title: "Werk" }),
      }),
      "w",
      "UTC",
    );
    expect(row.trash).toBeUndefined();
    expect(row.contents).toHaveLength(1);
  });
});

describe("an agent of the workspace in the log", () => {
  const subject = {
    type: "account",
    id: "g",
    name: "Martina",
    deleted: false,
    workspaceAgent: true,
  } as const;
  const sentenceOf = (
    action: AuditLine["action"],
    more: Partial<AuditContent>,
  ) =>
    toLogRow(
      line({ action, content: content({ kind: "agent", subject, ...more }) }),
      "w",
      "UTC",
    ).what;

  it("acts for nobody", () => {
    const row = toLogRow(
      line({
        actor: {
          type: "token",
          account: {
            id: "g",
            name: "Martina",
            deleted: false,
            workspaceAgent: true,
          },
          token: { id: "t", name: "Martina", deleted: false },
          automation: null,
        },
      }),
      "w",
      "UTC",
    );
    expect(row.who).toBe("Agent ‚Martina‘ des Workspace");
    expect(row.details).toContainEqual({
      label: "Kanal",
      value: "API, über den Agent „Martina“ des Workspace",
    });
  });

  it("is created, renamed, handed over, offered and deleted as itself", () => {
    const agent = "Agent ‚Martina‘ des Workspace";
    expect(sentenceOf("members", { after: { name: "Martina" } })).toBe(
      `hat ${agent} angelegt`,
    );
    expect(sentenceOf("members", { before: { name: "Martina" } })).toBe(
      `hat ${agent} gelöscht`,
    );
    expect(
      sentenceOf("members", {
        before: { name: "Marta" },
        after: { name: "Martina" },
      }),
    ).toBe("hat den Agent ‚Marta‘ des Workspace in ‚Martina‘ umbenannt");
    expect(
      sentenceOf("members", {
        before: { person: { id: "a", name: "Mira" } },
        after: { person: { id: "b", name: "Ben" } },
      }),
    ).toBe(`hat die verantwortliche Person von ${agent} geändert`);
    expect(
      sentenceOf("access", {
        kind: "project",
        title: "Umzug",
        after: { offered: true },
      }),
    ).toBe(`hat ${agent} im Projekt „Umzug“ freigegeben`);
  });
});

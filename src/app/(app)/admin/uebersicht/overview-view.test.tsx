// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InstanceOverview, Services } from "@/lib/instance-overview";
import {
  FILES_AT_PROVIDER_NOTE,
  REASONS,
  SERVICE_LABELS,
} from "@/lib/instance-overview/reasons";
import type { StartLists } from "./data";
import { OverviewView } from "./overview-view";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

afterEach(cleanup);

const at = "2026-12-25T08:40:00.000Z";
const fine = { status: "ok", reason: null, checkedAt: at } as const;
const services: Services = {
  database: { ...fine, responseMs: 3 },
  storage: fine,
  virusScan: { ...fine, signaturesFrom: at },
  mail: { ...fine, waiting: 0, failed: 0 },
  jobs: { ...fine, oldestDueSeconds: 0, failed: 0 },
  liveEditing: fine,
  push: { ...fine, failed: 0 },
  fileReading: fine,
  linkPreviews: fine,
  backup: { ...fine, finishedAt: at, filesAtProvider: false },
};
const overview: InstanceOverview = {
  version: "1.2.3",
  release: null,
  accounts: { total: 5, locked: 1, guests: 2 },
  storage: {
    calculatedAt: at,
    totalBytes: 3 * 1024 ** 3,
    previewBytes: 0,
    freeBytes: 7 * 1024 ** 3,
    workspaces: [
      { id: "a", name: "Werk", bytes: 3 * 1024 ** 3 },
      { id: "b", name: "Neu", bytes: null },
    ],
  },
  services,
};

const space = (name: string, gigabytes: number | null, deleted = false) => ({
  id: name,
  name,
  owners: [{ name: "Anna", email: "" }],
  members: 1,
  bytes: gigabytes === null ? null : gigabytes * 1024 ** 3,
  deletion: deleted ? { at, until: at } : null,
});
const lists: StartLists = {
  workspaces: [
    space("Eins", 1),
    space("Offen", null),
    space("Fort", 9, true),
    space("Fünf", 5),
    space("Zwei", 2),
    space("Drei", 3),
  ],
  lockedNames: ["Ben", "Cem", "Dea"],
  invitations: [],
  events: [],
};

const view = (
  changed: Partial<InstanceOverview> = {},
  listed: Partial<StartLists> = {},
) =>
  render(
    <OverviewView
      overview={{ ...overview, ...changed }}
      lists={{ ...lists, ...listed }}
      now={at}
      timeZone="Europe/Berlin"
    />,
  );
const show = (changed: Partial<Services> = {}) =>
  view({ services: { ...services, ...changed } });

const box = () => within(screen.getByRole("region", { name: "Zustand" }));
const items = (name: string) =>
  within(screen.getByRole("list", { name })).queryAllByRole("listitem");
const row = (name: string) =>
  [...items("Zustand der Dienste"), ...troubles()].find((item) =>
    within(item).getByRole("heading").textContent!.startsWith(name),
  )!;
const troubles = () =>
  screen.queryByRole("list", { name: "Störungen" }) ? items("Störungen") : [];
const link = (name: RegExp) =>
  screen.getByRole("link", { name }).getAttribute("href");

describe("OverviewView", () => {
  it("shows every service in order when all is well", () => {
    show();
    const boxed = Object.entries(SERVICE_LABELS).filter(
      ([service]) => service !== "backup",
    );
    expect(
      items("Zustand der Dienste").map(
        (item) => within(item).getByRole("heading").textContent,
      ),
    ).toEqual(boxed.map(([, name]) => `${name}: In Ordnung`));
    expect(box().getByRole("heading", { level: 2 }).textContent).toBe(
      "Alles läuft",
    );
    expect(troubles()).toEqual([]);
    expect(row("Datenbank").textContent).toContain("Antwortet in 3 ms");
    fireEvent.click(box().getByRole("button", { name: "Erneut prüfen" }));
    expect(refresh).toHaveBeenCalled();
    const button = box().getByRole("button", { name: "9 Dienste laufen" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  it("puts one trouble above with its next step", () => {
    show({ storage: { ...fine, status: "error", reason: "storage_full" } });
    expect(box().getByText("Eine Störung, sonst läuft alles")).toBeTruthy();
    expect(troubles()).toHaveLength(1);
    expect(troubles()[0]!.textContent).toContain(REASONS.storage_full.next);
    expect(items("Zustand der Dienste")).toHaveLength(8);
  });

  it("names each status, and counts only troubles", () => {
    show({
      storage: { ...fine, status: "error", reason: "storage_full" },
      virusScan: {
        ...fine,
        status: "off",
        reason: "scan_off",
        signaturesFrom: null,
      },
      mail: {
        ...fine,
        status: "warning",
        reason: "mail_waiting",
        waiting: 2,
        failed: 0,
      },
      fileReading: { ...fine, status: "unknown", reason: "worker_silent" },
    });
    for (const [name, status] of [
      ["Dateispeicher", "Störung"],
      ["Virenprüfung", "Abgeschaltet"],
      ["Mailversand", "Warnung"],
      ["Lesen von Dateien", "Unbekannt"],
    ]) {
      expect(within(row(name!)).getByRole("heading").textContent).toBe(
        `${name}: ${status}`,
      );
    }
    expect(box().getByText("2 Störungen")).toBeTruthy();
    expect(troubles()).toHaveLength(2);
    expect(row("Mailversand").textContent).toContain("2 Nachrichten warten");
    expect(
      within(row("Virenprüfung")).getByRole("link").getAttribute("href"),
    ).toBe("/admin/virenscan");
  });

  it("does not count an unknown service as a trouble", () => {
    show({
      linkPreviews: { ...fine, status: "unknown", reason: "worker_silent" },
    });
    expect(box().getByText("Nicht alles ließ sich prüfen")).toBeTruthy();
    expect(troubles()).toEqual([]);
    expect(row("Link-Vorschau").textContent).toContain(
      REASONS.worker_silent.message,
    );
  });

  it("says so without a backup", () => {
    show({
      backup: {
        ...fine,
        status: "warning",
        reason: "backup_never",
        finishedAt: null,
        filesAtProvider: false,
      },
    });
    expect(troubles()[0]!.textContent).toContain(REASONS.backup_never.next);
    expect(screen.getByText("Keine")).toBeTruthy();
  });

  it("shows a backup elsewhere and files at a provider", () => {
    view({
      services: {
        ...services,
        backup: {
          ...fine,
          status: "external",
          reason: "backup_external",
          finishedAt: null,
          filesAtProvider: true,
        },
      },
      storage: { ...overview.storage, freeBytes: null },
    });
    expect(screen.getByText("Extern")).toBeTruthy();
    const text = document.body.textContent;
    expect(text).toContain(REASONS.backup_external.message);
    expect(text).toContain(FILES_AT_PROVIDER_NOTE);
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("keeps the state when the database does not answer", () => {
    view(
      {
        services: {
          ...services,
          database: {
            ...fine,
            status: "error",
            reason: "database_no_answer",
            responseMs: null,
          },
        },
      },
      { workspaces: null, lockedNames: null, invitations: null, events: null },
    );
    expect(troubles()[0]!.textContent).toContain(
      REASONS.database_no_answer.next,
    );
    expect(
      screen.getAllByText("Die Liste ließ sich gerade nicht lesen."),
    ).toHaveLength(2);
    expect(link(/Offene Einladungen/)).toBe("/admin/konten#einladungen");
  });

  it("names the four largest workspaces and leads each number to its list", () => {
    show();
    expect(items("Größte Workspaces").map((item) => item.textContent)).toEqual([
      expect.stringContaining("Fünf"),
      expect.stringContaining("Drei"),
      expect.stringContaining("Zwei"),
      expect.stringContaining("Eins"),
    ]);
    expect(items("Größte Workspaces")[0]!.textContent).toContain(
      "Owner Anna, 1 Mitglied",
    );
    expect(link(/^Alle 6$/)).toBe("/admin");
    expect(link(/^Alle 5$/)).toBe("/admin/konten");
    expect(link(/Aktiv\s*4/)).toBe("/admin/konten?status=aktiv");
    expect(link(/Davon Gäste\s*2/)).toBe("/admin/konten?status=gaeste");
    expect(link(/Gesperrt.*1/)).toBe("/admin/konten?status=gesperrt");
    expect(link(/Speicher/)).toBe("/admin/speicher");
    expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("30");
  });

  it("names three locked accounts and counts the others", () => {
    view({ accounts: { total: 9, locked: 5, guests: 0 } });
    expect(screen.getByText("Ben, Cem, Dea und 2 weitere")).toBeTruthy();
  });

  it("shows the latest of the log with the words of the log", () => {
    view(
      {},
      {
        events: [
          {
            id: "1",
            action: "locked",
            createdAt: new Date(at),
            actor: { id: "a", name: "Anna" },
            target: { id: "b", name: "Ben" },
            workspace: null,
            setting: null,
            details: null,
          } as NonNullable<StartLists["events"]>[number],
        ],
      },
    );
    expect(items("Zuletzt")[0]!.textContent).toContain(
      "Anna hat das Konto von Ben gesperrt",
    );
    expect(link(/gesperrt.*2026|hat das Konto/)).toBe("/admin/protokoll");
  });

  it("says so without workspaces", () => {
    view({}, { workspaces: [] });
    expect(screen.getByText("Noch keine Workspaces.")).toBeTruthy();
    expect(link(/^Alle 0$/)).toBe("/admin");
  });
});

describe("OverviewView with a newer version", () => {
  const release = (notes: string[]) => ({
    ...overview,
    release: { version: "1.3.0", notes, checkedAt: at },
  });
  const open = (notes: string[]) => {
    view(release(notes));
    fireEvent.click(
      screen.getByRole("button", { name: "1.3.0 ist verfügbar" }),
    );
    return screen.getByRole("dialog", { name: "Version 1.3.0" });
  };

  it("has no hint without one", () => {
    show();
    expect(screen.queryByRole("button", { name: /verfügbar/ })).toBeNull();
  });

  it("shows what is new as plain text and the next step", () => {
    const dialog = open(["<b>Neu</b> https://example.com"]);
    expect(within(dialog).getByRole("listitem").textContent).toBe(
      "<b>Neu</b> https://example.com",
    );
    expect(dialog.querySelector("b, a")).toBeNull();
    expect(dialog.textContent).toContain("Sichere die Instanz");
  });

  it("shows only the version and the next step without notes", () => {
    const dialog = open([]);
    expect(within(dialog).queryByRole("list")).toBeNull();
    expect(dialog.textContent).toContain("Nächster Schritt:");
  });
});

// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { InstanceOverview, Services } from "@/lib/instance-overview";
import {
  FILES_AT_PROVIDER_NOTE,
  REASONS,
  SERVICE_LABELS,
  STORAGE_NOTE,
} from "@/lib/instance-overview/reasons";
import { OverviewView } from "./overview-view";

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

const show = (changed: Partial<Services> = {}) =>
  render(
    <OverviewView
      overview={{ ...overview, services: { ...services, ...changed } }}
      timeZone="Europe/Berlin"
    />,
  );
const rows = () =>
  within(
    screen.getByRole("list", { name: "Zustand der Dienste" }),
  ).getAllByRole("listitem");
const row = (name: string) =>
  rows().find((item) =>
    within(item).getByRole("heading").textContent!.startsWith(name),
  )!;

describe("OverviewView", () => {
  it("shows every service in order when all is well", () => {
    const { container } = show();
    expect(
      rows().map((item) => within(item).getByRole("heading").textContent),
    ).toEqual(
      Object.values(SERVICE_LABELS).map((name) => `${name}: In Ordnung`),
    );
    expect(screen.getByText("Alles läuft")).toBeTruthy();
    expect(row("Datenbank").textContent).toContain("Antwortet in 3 ms");
    expect(container.textContent).toContain("1 gesperrt, 2 Gäste");
    expect(container.textContent).toContain(STORAGE_NOTE);
    expect(container.textContent).not.toContain(FILES_AT_PROVIDER_NOTE);
  });

  it("names each status and the next step, and counts only troubles", () => {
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
      backup: {
        ...fine,
        status: "external",
        reason: "backup_external",
        finishedAt: null,
        filesAtProvider: true,
      },
    });
    for (const [name, status] of [
      ["Dateispeicher", "Störung"],
      ["Virenprüfung", "Abgeschaltet"],
      ["Mailversand", "Warnung"],
      ["Lesen von Dateien", "Unbekannt"],
      ["Letzte Sicherung", "Extern"],
    ]) {
      expect(within(row(name!)).getByRole("heading").textContent).toBe(
        `${name}: ${status}`,
      );
    }
    expect(screen.getByText("2 Störungen")).toBeTruthy();
    expect(row("Dateispeicher").textContent).toContain(
      REASONS.storage_full.next,
    );
    expect(row("Mailversand").textContent).toContain("2 Nachrichten warten");
    expect(row("Letzte Sicherung").textContent).toContain(
      FILES_AT_PROVIDER_NOTE,
    );
    expect(
      within(row("Virenprüfung")).getByRole("link").getAttribute("href"),
    ).toBe("/admin/virenscan");
  });

  it("lists the storage, also of a workspace without a number", () => {
    const { container } = show();
    const table = within(
      screen.getByRole("table", { name: "Speicher je Workspace" }),
    );
    expect(table.getByText("Wird berechnet")).toBeTruthy();
    expect(table.queryByRole("link")).toBeNull();
    expect(container.textContent).toContain(STORAGE_NOTE);
  });
});

describe("OverviewView with a newer version", () => {
  const release = (notes: string[]) => ({
    ...overview,
    release: { version: "1.3.0", notes, checkedAt: at },
  });
  const open = (notes: string[]) => {
    render(<OverviewView overview={release(notes)} timeZone="Europe/Berlin" />);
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

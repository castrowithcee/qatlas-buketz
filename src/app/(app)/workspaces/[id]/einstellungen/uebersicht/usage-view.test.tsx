// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ExternalAccess } from "@/lib/workspaces/external-access";
import type { WorkspaceUsage } from "@/lib/workspaces/usage";
import { UsageView } from "./usage-view";

afterEach(cleanup);

const place = (n: number): WorkspaceUsage["storage"]["places"][number] => ({
  id: `p${n}`,
  kind: "project",
  name: `Ort ${n}`,
  bytes: 1024 * (100 - n),
});

const usage = (
  storage: Partial<WorkspaceUsage["storage"]> = {},
  activity: Partial<WorkspaceUsage["activity"]> = {},
): WorkspaceUsage => ({
  calculatedAt: "2026-03-02T10:00:00.000Z",
  counts: {
    members: 4,
    guests: 1,
    projects: 3,
    archivedProjects: 1,
    pages: 7,
  },
  storage: {
    totalBytes: 2048,
    places: [place(1)],
    hiddenPlacesBytes: 0,
    trashBytes: 0,
    otherBytes: 0,
    chatBytes: 0,
    personalBytes: null,
    limitBytes: null,
    ...storage,
  },
  activity: {
    calculatedAt: "2026-03-02T10:00:00.000Z",
    from: "2026-01-31",
    to: "2026-03-01",
    activeMembers: null,
    completedTasks: null,
    editedPages: null,
    agentShare: null,
    agents: null,
    ...activity,
  },
});

const external: ExternalAccess = {
  externalAccounts: 1,
  externalNames: ["Nadja Hein"],
  publicLinks: [{ id: "l", kind: "page", name: "Hilfe" }],
  openInvitations: 2,
  endsPublicLinks: true,
};

const show = (value: WorkspaceUsage | null, access = external) =>
  render(
    <UsageView
      workspaceId="w"
      usage={value}
      external={access}
      timeZone="Europe/Berlin"
    />,
  );
const row = (name: RegExp) => screen.getByRole("row", { name });

describe("UsageView", () => {
  it("says that the numbers are still to come", () => {
    show(null);
    expect(screen.getByText(/in wenigen Minuten/)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("names a limit beside what is stored, never what is left", () => {
    show(usage({ limitBytes: 4096 }));
    expect(screen.getByText("2 KB von 4 KB belegt")).toBeTruthy();
    cleanup();
    show(usage());
    expect(screen.getByText("2 KB belegt")).toBeTruthy();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("says the same of every suppressed number", () => {
    show(usage());
    for (const name of [
      /Aktive Mitglieder/,
      /Erledigte Aufgaben/,
      /Bearbeitete Seiten/,
      /Anteil der Agenten/,
    ]) {
      expect(row(name).textContent).toContain(
        "Zu wenige Personen für eine Angabe",
      );
    }
    expect(row(/Persönliche Bereiche/).textContent).toContain("Keine Angabe");
    expect(document.body.textContent).not.toMatch(/rund \d/);
  });

  it("marks rounded numbers as such", () => {
    show(
      usage(
        { personalBytes: 300 * 1024 * 1024 },
        { activeMembers: 10, agentShare: 0, agents: 5 },
      ),
    );
    expect(row(/Aktive Mitglieder/).textContent).toContain("rund 10");
    expect(row(/Anteil der Agenten/).textContent).toContain("rund 0 %");
    expect(row(/Persönliche Bereiche/).textContent).toContain("rund 300 MB");
    expect(screen.getByText("rund 5")).toBeTruthy();
  });

  it("names hidden places and the rest only when they hold something", () => {
    show(usage());
    expect(screen.queryByText(/ohne deinen Zugang/)).toBeNull();
    expect(screen.queryByText("Übriges")).toBeNull();
    expect(screen.queryByText("Chat")).toBeNull();
    cleanup();
    show(usage({ hiddenPlacesBytes: 1024, otherBytes: 10, chatBytes: 2048 }));
    expect(row(/Chat/).textContent).toContain("2 KB");
    expect(row(/ohne deinen Zugang/).textContent).toContain("1 KB");
    expect(row(/Übriges/).textContent).toContain("10 B");
  });

  it("links the largest places and folds the others away", () => {
    show(usage({ places: Array.from({ length: 12 }, (_, i) => place(i + 1)) }));
    const first = screen.getByRole("table", { name: "Speicher je Ort" });
    expect(within(first).getAllByRole("link")).toHaveLength(10);
    expect(
      within(first).getByRole("link", { name: "Ort 1" }).getAttribute("href"),
    ).toBe("/workspaces/w/projekte/p1");
    expect(screen.getByText("2 weitere Orte").closest("details")?.open).toBe(
      false,
    );
  });

  it("leads from access from outside to its lists", () => {
    show(null);
    const link = (name: RegExp) =>
      screen.getByRole("link", { name }).getAttribute("href");
    expect(link(/Externe mit Konto.*Nadja Hein.*1/)).toBe(
      "/workspaces/w/zugriffe?sicht=externe",
    );
    expect(link(/^Zugriffe$/)).toBe("/workspaces/w/zugriffe?sicht=externe");
    expect(link(/Offene Einladungen.*2/)).toBe("/workspaces/w/mitglieder");
    expect(link(/Öffentliche Links.*Hilfe.*1/)).toBe(
      "/workspaces/w/zugriffe?sicht=links",
    );
  });

  it("has no names, invitations and ways without the rights for them", () => {
    show(usage(), {
      ...external,
      externalNames: null,
      publicLinks: [],
      openInvitations: null,
      endsPublicLinks: false,
    });
    const section = screen
      .getByRole("heading", {
        name: "Zugriff von außen",
      })
      .closest("section")!;
    expect(within(section).queryByRole("link")).toBeNull();
    expect(section.textContent).not.toContain("Einladungen");
    expect(section.textContent).toContain("Externe mit Konto1");
    expect(section.textContent).toContain("Öffentliche LinksKeine0");
  });
});

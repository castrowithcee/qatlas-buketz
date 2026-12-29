// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AreaPage from "./page";
import BasePage from "./bases/[baseId]/page";
import EntryPage from "./eintraege/[entryId]/page";
import TablePage from "./tabellen/[tableId]/page";
import TaskPage from "./aufgaben/[taskId]/page";
import BoardPage from "./boards/[boardId]/page";
import FilePage from "./dateien/[fileId]/page";
import InspectionLayout from "./layout";
import ProjectPage from "./projekte/[projectId]/page";
import PagePage from "./seiten/[pageId]/page";

const here = "src/app/(app)/workspaces/[id]/einsicht/[inspectionId]";

const inspection = vi.hoisted(() => ({
  inspectionDenied: vi.fn(),
  listInspections: vi.fn(),
  listFormerMembersToInspect: vi.fn(async () => []),
  getInspectedArea: vi.fn(),
  getInspectedProject: vi.fn(),
  getInspectedPage: vi.fn(),
  getInspectedTask: vi.fn(),
  getInspectedBoard: vi.fn(),
  getInspectedFile: vi.fn(),
  getInspectedBase: vi.fn(),
  getInspectedTable: vi.fn(),
  getInspectedEntry: vi.fn(),
  listInspectedEntries: vi.fn(),
  listInspectedEntryComments: vi.fn(),
  listInspectedFiles: vi.fn(),
  listInspectedTasks: vi.fn(),
  listInspectedComments: vi.fn(),
}));
vi.mock("@/lib/inspection", () => inspection);
vi.mock("@/lib/auth/page", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/accounts/time-zone", () => ({
  getTimeZone: async () => "Europe/Berlin",
}));
vi.mock("@/lib/catalogs", () => ({ getWorkspaceCatalogs: async () => null }));
vi.mock("@/app/(app)/own-workspaces", () => ({
  currentActor: async () => ({ accountId: "o" }),
  ownWorkspace: async () => ({ id: "w", name: "Hof", canManageMembers: true }),
  workspaceProjects: async () => null,
  workspaceTeamspaces: async () => null,
  workspaceBases: async () => null,
}));
vi.mock("./actions", () => ({}));
vi.mock("@/app/_ui/inspection/actions", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw new Error("404");
  },
  redirect: (to: string) => {
    throw new Error(to);
  },
}));

const params = Promise.resolve({
  id: "w",
  inspectionId: "i",
  projectId: "p",
  pageId: "s",
  taskId: "t",
  boardId: "b",
  fileId: "f",
  baseId: "c",
  tableId: "d",
  entryId: "e",
});
const pages = {
  AreaPage,
  ProjectPage,
  PagePage,
  TaskPage,
  BoardPage,
  FilePage,
  BasePage,
  TablePage,
  EntryPage,
} as Record<string, (props: { params: typeof params }) => Promise<unknown>>;
const readers = Object.entries(inspection).filter(([name]) =>
  /Inspected/.test(name),
);
const open = {
  id: "i",
  own: true,
  state: "open",
  member: { id: "m", name: "Mia" },
  endsAt: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  inspection.inspectionDenied.mockResolvedValue(null);
  inspection.listInspections.mockResolvedValue([open]);
});
afterEach(cleanup);

describe("the pages of an inspected area", () => {
  it("are not found without the right, and ask for the second factor", async () => {
    for (const [denied, answer] of [
      ["not_found", "404"],
      ["forbidden", "404"],
      ["instance_admin", "404"],
      ["totp_required", "/konto/zwei-faktor"],
    ] as const) {
      inspection.inspectionDenied.mockResolvedValue(denied);
      for (const [name, page] of Object.entries(pages)) {
        await expect(page({ params }), `${name} ${denied}`).rejects.toThrow(
          answer,
        );
      }
      await expect(
        InspectionLayout({ params, children: null }),
      ).rejects.toThrow(answer);
    }
    for (const [, read] of readers) expect(read).not.toHaveBeenCalled();
  });

  it("read nothing and tell nothing once it is over, of somebody else or made up", async () => {
    for (const all of [
      [],
      [{ ...open, own: false }],
      [{ ...open, state: "requested" }],
    ]) {
      inspection.listInspections.mockResolvedValue(all);
      for (const page of Object.values(pages)) {
        const { container } = render((await page({ params })) as ReactElement);
        expect(container.textContent).toBe("");
        cleanup();
      }
      render(await InspectionLayout({ params, children: "Geheimtext" }));
      expect(
        screen.getByRole("heading", { name: "Dieser Bereich ist nicht offen" }),
      ).toBeTruthy();
      expect(document.body.textContent).not.toContain("Geheimtext");
      expect(document.body.textContent).not.toContain("Mia");
      cleanup();
    }
    for (const [, read] of readers) expect(read).not.toHaveBeenCalled();
  });

  it("say of what the area does not have only that", async () => {
    for (const [name, page] of Object.entries(pages)) {
      if (page === pages.AreaPage) continue;
      render((await page({ params })) as ReactElement);
      expect(
        screen.getByRole("heading", { name: "Nicht gefunden" }),
        name,
      ).toBeTruthy();
      cleanup();
    }
  });

  it("read one after the other, so that a page is noted once", async () => {
    let running = 0;
    const slowly = (value: unknown) => async () => {
      expect(++running).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return value;
    };
    const contents = { pages: [], boards: [] };
    inspection.getInspectedArea.mockImplementation(
      slowly({
        id: "a",
        member: open.member,
        projects: [],
        bases: [],
        ...contents,
      }),
    );
    inspection.getInspectedBase.mockImplementation(
      slowly({ base: { name: "Lesestoff" }, tables: [] }),
    );
    inspection.getInspectedTable.mockImplementation(
      slowly({ base: {}, table: { entryCount: 0 }, fields: [], options: {} }),
    );
    inspection.listInspectedEntries.mockImplementation(
      slowly({ items: [], people: {}, next: null }),
    );
    inspection.getInspectedEntry.mockImplementation(
      slowly({
        ...{ base: {}, table: {}, fields: [], options: {}, people: {} },
        entry: { name: null, values: {} },
        attachments: { files: [], hidden: 0, unavailable: 0 },
      }),
    );
    inspection.listInspectedEntryComments.mockImplementation(
      slowly({ status: "ok", items: [], next: null }),
    );
    inspection.getInspectedProject.mockImplementation(
      slowly({
        project: { name: "Haus", webLinks: [], customFields: {} },
        ...{ fields: [], people: [], ...contents },
      }),
    );
    inspection.listInspectedTasks.mockImplementation(
      slowly({ items: [], next: null }),
    );
    inspection.listInspectedFiles.mockImplementation(
      slowly({ items: [], next: null }),
    );
    for (const page of [AreaPage, ProjectPage, BasePage, TablePage, EntryPage])
      await page({ params });
    expect(inspection.listInspectedFiles).toHaveBeenCalledTimes(3);
    expect(inspection.listInspectedEntries).toHaveBeenCalledOnce();
    expect(inspection.listInspectedEntryComments).toHaveBeenCalledOnce();
  });
});

describe("nothing loads an inspected object ahead of time", () => {
  const sources = readdirSync(here, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file))
    .map((file) => [file, readFileSync(`${here}/${file}`, "utf8")] as const);

  it("by a link", () => {
    for (const [file, text] of sources) {
      for (const [link] of text.matchAll(/<Link\b[^>]*>/g)) {
        // They lead out of the area.
        if (/href=\{(home|copy)\.href\}/.test(link)) continue;
        expect(link, file).toContain("prefetch={false}");
      }
    }
  });

  it("for a title, or once more after an action", () => {
    for (const [file, text] of sources) {
      expect(text, file).not.toMatch(/generateMetadata/);
      expect(text, file).not.toMatch(/import .*refresh.* from "next\/cache"/);
    }
  });
});

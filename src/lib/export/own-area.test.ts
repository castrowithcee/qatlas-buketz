import { buffer } from "node:stream/consumers";
import { beforeEach, expect, it, vi } from "vitest";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import type { BaseExportContext, ListedBase } from "./base";

const id = (n: number) =>
  `0b0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const ACTOR = { accountId: id(1) };
const WORKSPACE = id(2);
const AREA = id(3);
const PROJECT = id(4);
const BASE = id(6);
const STATUS = { now: id(10), before: id(11), unused: id(12) };
const FIELD = { used: id(20), own: id(21), foreign: id(22) };
const LIST = { own: id(40), used: id(41), other: id(42) };

const steps: string[] = [];
const leave = vi.fn(async () => {
  steps.push("snapshot given up");
});
const openSnapshot = vi.fn(
  async (...args: [actor: unknown, limits: unknown]) => ({
    args,
    status: "open",
    snapshot: {
      run: (fn: () => unknown) => fn(),
      leave,
      keep: async () => {},
      close: async () => {},
    },
  }),
);
vi.mock("@/lib/db/snapshot", () => ({
  openSnapshot,
  outsideSnapshot: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/permissions", () => ({
  stillHolds: async () => true,
  readAllHeldPermissions: async () => ({
    "project.view": places.map((p) => p.id),
  }),
}));

const place = (n: string, kind: string, name: string, hasPages = true) => ({
  id: n,
  kind,
  name,
  hasPages,
});
const places = [
  place(AREA, "personal", "Persönlicher Bereich"),
  place(PROJECT, "project", "Haus/Bau"),
  place(id(5), "project", "haus-bau", false),
  place(BASE, "base", "Lese/Stoff", false),
];
vi.mock("@/lib/personal/export", () => ({
  getOwnAreaForExport: async () => ({
    head: {
      asOf: new Date(0),
      workspace: { id: WORKSPACE, name: "W" },
      exportedBy: { id: id(1), name: "Ada" },
    },
    places,
  }),
}));
vi.mock("@/lib/symbols/export", () => ({
  getSymbolForExport: async () => null,
}));

const page = <T>(...items: T[]) => ({ items, next: null });
/** What the lists were asked to be about. */
const scopes: unknown[] = [];
const scoped =
  <T>(...items: T[]) =>
  async (...args: unknown[]) => {
    scopes.push(args[3]);
    return page(...items);
  };
vi.mock("@/lib/catalogs", async () => ({
  ...(await vi.importActual<object>("@/lib/catalogs/rules")),
  listCatalogPage: async (_a: unknown, _w: unknown, catalog: string) =>
    page(
      ...(catalog === "statuses"
        ? [
            ...Object.values(STATUS).map((it) => ({
              id: it,
              listId: LIST.used,
            })),
            // Nothing names it, but it is in the list of an own project.
            { id: id(49), listId: LIST.own },
          ]
        : []),
    ),
}));
vi.mock("@/lib/catalogs/lists", () => ({
  listEntryLists: async (_a: unknown, _w: unknown, catalog: string) =>
    page(
      ...(catalog === "statuses"
        ? [
            { id: LIST.own, name: "Eigene", projectId: PROJECT },
            { id: LIST.used, name: "Genannt", projectId: null },
            { id: LIST.other, name: "Andere", projectId: null },
          ]
        : []),
    ),
}));
vi.mock("@/lib/fields", () => ({
  listFieldsPage: async () =>
    page(
      { id: FIELD.used, projectId: null },
      { id: FIELD.own, projectId: PROJECT },
      { id: FIELD.foreign, projectId: null },
    ),
  listOptionsPage: async () => page(),
  listProjectFieldsPage: async () => page(),
}));
vi.mock("@/lib/projects", () => ({
  listProjectsForExport: scoped({
    id: PROJECT,
    statusId: null,
    customFields: {},
  }),
}));
vi.mock("@/lib/bases", () => ({}));
vi.mock("@/lib/teamspaces", () => ({}));
vi.mock("@/lib/tasks", () => ({
  listSections: async () => page(),
  listTasksForExport: scoped({
    seesHistory: true,
    task: {
      id: id(30),
      status: STATUS.now,
      type: null,
      labels: [],
      customFields: { [FIELD.used]: "x" },
      projects: [{ id: PROJECT }],
    },
  }),
  listTaskReferencesForExport: async () =>
    page({ id: id(31), projects: [{ id: PROJECT }] }),
  listCommentsForExport: async () => page(),
  listVersionsForExport: async () => page(),
  listHistoryForExport: async (...args: unknown[]) => {
    scopes.push(args[3]);
    return page({
      owner: id(30),
      entry: { field: "status", oldValue: STATUS.before, newValue: STATUS.now },
    });
  },
}));
vi.mock("@/lib/pages", () => ({
  listPagesForExport: scoped(),
  listPageTypes: async () => page(),
}));
vi.mock("@/lib/boards", () => ({
  listBoardsForExport: scoped({
    seesHistory: false,
    board: {
      ...{ id: id(41), name: "Beet/Plan" },
      ...{ projectId: null, teamspaceId: null, personalId: AREA },
    },
  }),
  listBoardVersionsForExport: async () => ({ items: [], next: null }),
  readBoardForExport: async (
    _actor: unknown,
    _boardId: string,
    scope: string,
  ) => {
    steps.push("board");
    return { content: JSON.stringify({ scope }), contentUnreadable: false };
  },
}));
vi.mock("@/lib/files", () => ({
  listFileFoldersForExport: scoped(),
  listFilesForExport: scoped({
    seesVersions: false,
    file: {
      id: id(40),
      version: 1,
      projectId: null,
      teamspaceId: null,
      personalId: AREA,
    },
  }),
  openFileVersion: async () => {
    steps.push("file");
    return { status: "unavailable" };
  },
}));

const exportTasks = vi.fn(async () => ({
  fileName: "",
  chunks: (async function* () {
    yield "\ufeffä";
  })(),
}));
vi.mock("./tasks", () => ({ exportTasks }));
const exportPageArchive = vi.fn();
vi.mock("./page-archive", () => ({ exportPageArchive }));

/** The file of the base is also in the list of files. */
const baseFiles = vi.fn(async function* (
  ids: string[],
  { scope, onFile }: BaseExportContext,
  listed: ListedBase[],
) {
  for (const base of ids) {
    const path = "bases/Lese-Stoff.json";
    listed.push({ id: base, name: "Lese/Stoff", path });
    onFile!({ id: id(40), version: 1, path: `files/${id(40)}/Bild.png` });
    yield { name: path, data: Buffer.from(JSON.stringify({ base, scope })) };
    yield { name: "bases/Lese-Stoff/Bücher.csv", data: Buffer.from("x") };
  }
});
vi.mock("./base", () => ({ baseFiles }));

const chatScopes: unknown[] = [];
const listChatsForExport = async (
  _actor: unknown,
  _workspace: string,
  scope: string,
) => {
  chatScopes.push(scope);
  return [
    {
      ...{ id: id(50), kind: "direct", general: false, name: "Ben" },
      ...{ description: "", archived: false, place: null },
      person: { id: id(51), name: "Ben" },
    },
  ];
};
vi.mock("@/lib/chat", () => ({
  listChatsForExport,
  listChatMessagesForExport: async () => ({
    items: [
      {
        hasReplies: false,
        message: {
          ...{ id: id(52), author: { id: id(51), name: "Ben" }, body: "Hallo" },
          ...{ createdAt: "2026-01-01T10:15:30.123Z", editedAt: null },
          ...{ deletedAt: null, reactions: [], mentions: [], taskId: null },
          files: [],
        },
      },
    ],
    next: null,
  }),
  listChatRepliesForExport: async () => ({ items: [], next: null }),
}));

vi.mock("@/lib/templates/export", () => ({}));

const { exportOwnArea } = await import("./own-area");

async function read(): Promise<Map<string, string>> {
  const result = await exportOwnArea(ACTOR, WORKSPACE, {
    authenticated: async () => true,
    limit: { key: "one", places: 1 },
  });
  if (result.status !== "ok") throw new Error(result.status);
  const archive = Buffer.concat(await Array.fromAsync(result.chunks));
  const zip = await new Promise<ZipFile>((resolve, reject) =>
    fromBuffer(archive, { lazyEntries: true }, (error, found) =>
      error ? reject(error) : resolve(found),
    ),
  );
  const found = new Map<string, string>();
  return new Promise((resolve, reject) => {
    zip.on("error", reject);
    zip.on("end", () => resolve(found));
    zip.on("entry", (entry: Entry) =>
      zip.openReadStream(entry, async (error, stream) => {
        if (error) return reject(error);
        found.set(entry.fileName, (await buffer(stream)).toString());
        zip.readEntry();
      }),
    );
    zip.readEntry();
  });
}

beforeEach(() => {
  steps.length = 0;
  scopes.length = 0;
  exportPageArchive.mockReset();
  exportPageArchive.mockImplementation(async (_actor, { kind }) => {
    steps.push(`pages of ${kind}`);
    return {
      status: "ok",
      fileName: "",
      chunks: (async function* () {
        yield Buffer.from(kind);
      })(),
    };
  });
});

it("holds the tasks, the bases, the document, its files and the pages of every place that has some", async () => {
  const found = await read();
  expect([...found]).toMatchObject([
    ["tasks/Haus-Bau.csv", "\ufeffä"],
    // Another name also where the system ignores case.
    ["tasks/haus-bau (2).csv", "\ufeffä"],
    ["bases/Lese-Stoff.json", JSON.stringify({ base: BASE, scope: "own" })],
    ["bases/Lese-Stoff/Bücher.csv", "x"],
    ["export.json", expect.any(String)],
    [`boards/${id(41)}/Beet-Plan.excalidraw`, '{"scope":"own"}'],
    ["chat/Ben.md", "# Ben\n\n**Ben**, 2026-01-01 10:15 UTC\n\n> Hallo\n\n"],
    ["missing.json", expect.stringContaining(id(40))],
    ["pages/Persönlicher Bereich.zip", "personal"],
    ["pages/Haus-Bau.zip", "project"],
  ]);
  // Nothing keeps the state of the database open while contents are read.
  expect(steps).toEqual([
    // For the document, then as an entry of its own.
    "board",
    "board",
    "snapshot given up",
    // Once, although the base and the list name it.
    "file",
    "pages of personal",
    "pages of project",
  ]);
  expect(openSnapshot.mock.lastCall![1]).toEqual([{ key: "one", places: 1 }]);
});

it("is about the own area alone, and names what it needs of the workspace", async () => {
  const document = JSON.parse((await read()).get("export.json")!);
  expect(scopes).toEqual(Array(7).fill("own"));
  expect(document).toMatchObject({
    format: "qatlas-one-workspace",
    personalArea: { id: AREA },
    notIncluded: {
      ...{ projects: 0, teamspaces: 0, bases: 0 },
      ...{ chatChannels: 0, directMessages: false },
    },
    chatChannels: [],
    directMessages: [
      {
        ...{ id: id(50), person: { id: id(51), name: "Ben" } },
        path: "chat/Ben.md",
        messages: [{ body: "Hallo", replies: [] }],
      },
    ],
    bases: [{ id: BASE, name: "Lese/Stoff", path: "bases/Lese-Stoff.json" }],
    teamspaces: [],
    taskReferences: [{ id: id(31), projects: [{ id: PROJECT }] }],
  });
  expect(document.directMessages[0]).not.toHaveProperty("name");
  expect(new Set(chatScopes)).toEqual(new Set(["own"]));
  const ids = (list: { id: string }[]) => list.map((it) => it.id);
  // Also the status that only the history names, and the field that only the project has.
  expect(ids(document.catalogs.statuses)).toEqual([
    STATUS.now,
    STATUS.before,
    id(49),
  ]);
  expect(ids(document.entryLists.statuses)).toEqual([LIST.own, LIST.used]);
  expect(ids(document.fields)).toEqual([FIELD.used, FIELD.own]);
});

it("leaves the tasks of the team out of the CSV", async () => {
  await read();
  expect(exportTasks).toHaveBeenLastCalledWith(
    ACTOR,
    id(5),
    ";",
    new Set([id(31)]),
  );
});

it("ends instead of leaving out a place that is gone meanwhile", async () => {
  exportPageArchive.mockResolvedValueOnce({ status: "not_found" });
  await expect(read()).rejects.toThrow("gone");
});

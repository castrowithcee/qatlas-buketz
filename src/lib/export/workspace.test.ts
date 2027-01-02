import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import { z } from "zod";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import type { HeldPermissions } from "@/lib/permissions";
import type { BaseExportContext, ListedBase } from "./base";
import { StreamedList } from "./json";

const id = (n: number) =>
  `0b0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const ACTOR = { accountId: id(1) };
const WORKSPACE = id(2);
const person = { id: id(1), name: "Ada" };

const close = vi.fn(async () => {});
const leave = vi.fn(async () => {});
const keep = vi.fn(async () => {});
const openSnapshot = vi.fn();
vi.mock("@/lib/db/snapshot", () => ({
  openSnapshot,
  outsideSnapshot: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/log", async (original) => ({
  ...(await original<typeof import("@/lib/log")>()),
  log: vi.fn(),
}));

let lost: string[];
const stillHolds = vi.fn(
  async (_actor: unknown, _workspace: string, held: HeldPermissions) =>
    !Object.values(held)
      .flat()
      .some((place) => lost.includes(place)),
);
vi.mock("@/lib/permissions", () => ({
  stillHolds,
  readHeldPermissions: async () => ({ "project.view": [id(3), id(4), id(5)] }),
}));
const getWorkspaceExportHead = vi.fn();
vi.mock("@/lib/workspaces", () => ({ getWorkspaceExportHead }));

const symbol = {
  icon: "wine",
  color: "#8c2f3f",
  showsImage: true,
  image: { contentType: "image/png", content: Buffer.from("png") },
};
const getSymbolForExport = vi.fn(async (_actor: unknown, of: string) =>
  [id(2), id(3)].includes(of) ? symbol : null,
);
vi.mock("@/lib/symbols/export", () => ({ getSymbolForExport }));

const page = <T>(...items: T[]) => ({ items, next: null });

/** A message of the chat, told apart by its text. */
const said = (n: number, body: string | null, files: object[] = []) => ({
  id: id(n),
  author: person,
  body,
  createdAt: "2026-01-01T10:15:30.123Z",
  editedAt: null,
  deletedAt: body === null ? "2026-01-01T10:16:00.000Z" : null,
  reactions: body === null ? [] : [{ emoji: "👍", people: [person] }],
  mentions: [],
  taskId: null,
  files,
});
const inChat = (n: number, isInChat: boolean) => ({
  ...{ id: id(n), name: "Plan.PDF", contentType: "application/pdf", size: 6 },
  ...{ scanStatus: "clean", inChat: isInChat },
});
vi.mock("@/lib/chat", () => ({
  listChatsForExport: async () => [
    {
      ...{ id: id(80), kind: "place", general: false, name: "Bau/Plan" },
      ...{ description: "", archived: false },
      ...{ place: { id: id(4), kind: "project" }, person: null },
    },
  ],
  listChatMessagesForExport: async (
    _actor: unknown,
    _channel: string,
    { after }: { after: number | null },
  ) =>
    after === null
      ? {
          items: [
            { message: said(81, "Eins"), hasReplies: true },
            { message: said(82, null), hasReplies: true },
          ],
          next: 2,
        }
      : page({
          message: said(83, "Drei", [inChat(88, true), inChat(50, false)]),
          hasReplies: false,
        }),
  // Page by page across the threads.
  listChatRepliesForExport: async (
    _actor: unknown,
    messages: string[],
    { after }: { after: { thread: number } | null },
  ) => {
    if (messages.length === 0) return page();
    return after === null
      ? {
          items: [{ owner: messages[0], entry: said(84, "A") }],
          next: { thread: 1, position: 1 },
        }
      : page(
          { owner: messages[0], entry: said(85, "B") },
          { owner: messages[1], entry: said(86, "C") },
        );
  },
}));

/** What is hidden while the bases are read and after that, see ofTheTeam. */
const hidden: string[] = [];
vi.mock("@/lib/db", () => ({
  withActingAccount: (_actor: unknown, fn: (client: unknown) => unknown) =>
    fn({
      query: async (_text: string, [setting, value]: string[]) => {
        expect(setting).toBe("buketz.only_private_place");
        hidden.push(value!);
      },
    }),
}));
const oneBaseEach = async (
  _actor: unknown,
  _workspace: string,
  { archived }: { archived: boolean; personalAreaId?: string | null },
): Promise<{ items: { id: string }[]; next: null }> =>
  page({ id: archived ? id(71) : id(70) });
const listBasesPage = vi.fn(oneBaseEach);
vi.mock("@/lib/bases", () => ({ listBasesPage }));
const baseDocument = (base: string) => ({
  ...{
    format: "qatlas-one-base",
    formatVersion: 1,
    source: `qatlas-one:${base}`,
  },
  ...{ base: { name: "Lager" }, tables: new StreamedList(each()) },
});
async function* each<T>(...items: T[]) {
  yield* items;
}
const baseFile = (base: string) =>
  `files/${base === id(70) ? id(53) : id(51)}/Bild.png`;
vi.mock("./base", () => ({
  baseDocuments: async function* (ids: AsyncIterable<string>) {
    for await (const base of ids) {
      hidden.push(base);
      yield { id: base, name: "Lager", document: baseDocument(base) };
    }
  },
  baseFiles: async function* (
    ids: AsyncIterable<string>,
    { onFile }: BaseExportContext,
    listed: ListedBase[],
  ) {
    for await (const base of ids) {
      hidden.push(base);
      const path = `bases/${base}.json`;
      listed.push({ id: base, name: "Lager", path });
      // One of them is in the list of files as well.
      const [, file] = baseFile(base).split("/");
      onFile!({ id: file!, version: 2, path: baseFile(base) });
      yield { name: path, data: Buffer.from(base) };
    }
  },
}));
const entry = { id: id(9), name: "E", active: true, version: 4 };
vi.mock("@/lib/agents/export", () => ({
  listAgentsForExport: async () => [
    {
      id: id(7),
      name: "Martina",
      description: "",
      responsible: { id: id(1), name: "Mira" },
      places: [],
      offeredProjects: [],
    },
  ],
}));
vi.mock("@/lib/catalogs", async () => ({
  ...(await vi.importActual<object>("@/lib/catalogs/rules")),
  listCatalogPage: async (_a: unknown, _w: unknown, catalog: string) =>
    page({
      ...entry,
      ...(catalog === "statuses"
        ? { category: "open", isDefaultDone: false, color: "gray" }
        : /labels|project-/.test(catalog)
          ? { color: "red" }
          : {}),
      ...(/statuses|task-types/.test(catalog) &&
        !catalog.startsWith("project-") && { listId: id(10) }),
    }),
}));
vi.mock("@/lib/catalogs/lists", () => ({
  listEntryLists: async () =>
    page(
      { id: id(10), name: "Standard", projectId: null },
      { id: id(11), name: "Eigene", projectId: id(3) },
    ),
}));
vi.mock("@/lib/fields", () => ({
  listFieldsPage: async () =>
    page({
      id: id(6),
      projectId: null,
      name: "Wer",
      description: "Zu fragen",
      type: "person",
      archived: true,
      version: 2,
    }),
  listOptionsPage: async () => page({ ...entry, color: "red", icon: null }),
  listProjectFieldsPage: async (_actor: unknown, projectId: string) =>
    page(
      ...[person.id, id(77), null].map((defaultValue) => ({
        id: projectId,
        fieldId: id(6),
        name: "Wer",
        type: "person",
        archived: true,
        target: "task",
        required: false,
        alwaysShown: false,
        defaultValue,
        version: 1,
      })),
    ),
  listProjectFieldAccounts: async () => [person],
}));
const task = (n: number, projects: string[]) => ({
  id: id(n),
  shortId: `WEB-${n}`,
  title: `A${n}`,
  description: "",
  status: id(9),
  type: null,
  priority: "none",
  milestone: false,
  labels: [],
  planned: null,
  deadline: { date: "2026-01-31" },
  projects: projects.map((id) => ({ id, section: null, position: "1" })),
  hiddenProjects: 0,
  parent: null,
  hiddenParent: true,
  hiddenSubtasks: 0,
  blockedBy: [id(20)],
  blocks: [],
  hiddenDependencies: { blockedBy: 1, blocks: 0 },
  assignee: person,
  agent: { id: id(21), name: "Nachtlauf", account: person },
  customFields: { [id(6)]: person },
  hiddenCustomFields: 1,
  attachments: [id(30)],
  links: [
    { direction: "outgoing", origin: "manual", kind: "page", id: id(31) },
  ],
  hiddenLinks: 0,
  createdOn: "2026-01-01",
  updatedOn: "2026-01-01",
  createdAt: null,
  updatedAt: null,
  createdBy: null,
  createdByAgent: null,
});
const guest = {
  type: "guest",
  tokenName: null,
  account: null,
  guestName: "Anna",
};
const by = { type: "agent", tokenName: "Bot", account: person };
const at = "2026-01-01T00:00:00.000Z";
/** Two entries per page, so that pages end within an owner. */
const entriesOf =
  (entry: (n: number) => object) =>
  async (
    _actor: unknown,
    owners: string[],
    { after }: { after: { key: string[] } | null },
  ) => {
    asked.push(owners);
    const all = owners.flatMap((owner) =>
      [1, 2, 3].map((n) => ({ owner, entry: entry(n) })),
    );
    const start = Number(after?.key[0] ?? 0);
    const items = all.slice(start, start + 2);
    return {
      items,
      next: items.length === 2 ? { owner: "", key: [String(start + 2)] } : null,
    };
  };
let asked: string[][];
vi.mock("@/lib/tasks", () => ({
  listSections: async () => page({ id: id(7), name: "Los", version: 3 }),
  listTasksForExport: async (
    _a: unknown,
    _w: unknown,
    { after }: { after: string | null },
  ) =>
    after === null
      ? {
          items: [
            { task: task(20, [id(3), id(4)]), seesHistory: true },
            { task: task(21, [id(4)]), seesHistory: false },
            { task: task(22, [id(3)]), seesHistory: true },
          ],
          next: id(22),
        }
      : page({ task: task(23, [id(4)]), seesHistory: false }),
  listCommentsForExport: entriesOf((n) => ({
    id: id(n),
    author: by,
    body: n === 2 ? null : `K${n}`,
    createdAt: at,
    editedAt: null,
    deletedAt: n === 2 ? at : null,
  })),
  listHistoryForExport: entriesOf((n) => ({
    id: id(n),
    field: "assignee",
    oldValue: null,
    newValue: person,
    hidden: false,
    actor: by,
    createdAt: at,
    automation: null,
  })),
  listVersionsForExport: entriesOf((number) => ({
    number,
    title: "A",
    description: "",
    author: null,
    actors: [by],
    createdAt: null,
  })),
}));
const pageOf = (n: number, place: object) => ({
  id: id(n),
  projectId: null,
  teamspaceId: null,
  ...place,
  parentId: null,
  position: "1.5",
  title: `S${n}`,
  labels: [id(9)],
  type: id(9),
  customFields: { [id(6)]: person, [id(8)]: ["a"] },
  formerFields: [{ id: id(8), name: "Alt", type: "multi_select", options: [] }],
  protection: "none",
  links: [
    { direction: "incoming", origin: "description", kind: "task", id: id(20) },
  ],
  hiddenLinks: 1,
  createdOn: "2026-01-01",
  updatedOn: "2026-01-02",
  createdAt: null,
  updatedAt: at,
  createdBy: null,
  createdByAgent: null,
  updatedBy: person,
  updatedByAgent: true,
});
const blocksOf = (text: string) => ({
  content: JSON.stringify({
    formatVersion: 1,
    type: "doc",
    content: [{ text }],
  }),
  contentUnreadable: false,
});
vi.mock("@/lib/pages", () => ({
  listPageTypes: async () => page(entry),
  listPagesForExport: async () =>
    page(
      {
        page: {
          ...pageOf(40, { projectId: id(3) }),
          hiddenVersions: true,
          review: { days: 30, dueOn: "2027-01-31" },
        },
        seesHistory: true,
      },
      {
        page: { ...pageOf(41, { teamspaceId: id(5) }), hiddenVersions: null },
        seesHistory: false,
      },
    ),
  readPageForExport: async (_actor: unknown, pageId: string) =>
    blocksOf(`Stand ${pageId}`),
  listPageVersionsForExport: entriesOf((number) => ({
    number,
    title: "S",
    labels: [id(9)],
    type: id(9),
    customFields: { [id(6)]: person },
    reason: "automatic",
    name: null,
    format: 1,
    revision: number,
    actors: [by],
    createdAt: at,
  })),
  readPageVersionForExport: async (_a: unknown, _p: string, number: number) =>
    number === 2
      ? { content: null, contentUnreadable: true }
      : blocksOf(`Version ${number}`),
}));
const boardOf = (n: number, place: object) => {
  const { id, projectId, teamspaceId, title, links, hiddenLinks } = pageOf(
    n,
    place,
  );
  const { createdOn, updatedOn, createdAt, updatedAt } = pageOf(n, place);
  return {
    ...{ id, projectId, teamspaceId, name: title, links, hiddenLinks },
    ...{ createdOn, updatedOn, createdAt, updatedAt },
    ...{ createdBy: null, createdByAgent: null },
    ...{ updatedBy: person, updatedByAgent: true },
  };
};
const boardName = "S45";
const boardText = JSON.stringify({
  type: "excalidraw",
  version: 2,
  elements: [],
  appState: {},
  files: {},
});
vi.mock("@/lib/boards", () => ({
  listBoardsForExport: async () =>
    page(
      {
        board: { ...boardOf(45, { projectId: id(3) }), hiddenVersions: true },
        seesHistory: true,
      },
      {
        board: { ...boardOf(46, { projectId: id(4) }), hiddenVersions: null },
        seesHistory: false,
      },
    ),
  listBoardVersionsForExport: async (_actor: unknown, boardIds: string[]) => {
    expect(boardIds).toEqual([id(45)]);
    return page(
      ...[1, 2].map((number) => ({
        owner: id(45),
        entry: {
          ...{ number, boardName: "Skizze", reason: "automatic", name: null },
          ...{ revision: number, actors: [guest], createdAt: at },
        },
      })),
    );
  },
  readBoardVersionForExport: async (
    _actor: unknown,
    _boardId: string,
    number: number,
  ) =>
    number === 1
      ? { content: null, contentUnreadable: true }
      : { content: boardText, contentUnreadable: false },
  readBoardForExport: async (_actor: unknown, boardId: string) =>
    boardId === id(45)
      ? {
          content: boardText,
          contentUnreadable: false,
        }
      : { content: null, contentUnreadable: true },
}));
const content = {
  name: "Plan.PDF",
  contentType: "application/pdf",
  size: 6,
  sha256: "0".repeat(64),
  scanStatus: "clean",
};
const file = (n: number, place: object) => ({
  id: id(n),
  projectId: null,
  teamspaceId: null,
  baseId: null,
  folderId: null,
  ...place,
  ...content,
  version: 2,
  finding: null,
  updatedOn: "2026-01-01",
  createdAt: null,
  updatedAt: null,
  createdBy: null,
  createdByAgent: null,
  createdByGuest: null,
  updatedBy: null,
  updatedByAgent: null,
  updatedByGuest: null,
});
const openFileVersion = vi.fn();
vi.mock("@/lib/files", () => ({
  listFileFoldersForExport: async () =>
    page({
      id: id(60),
      projectId: id(4),
      teamspaceId: null,
      baseId: null,
      parentId: null,
      name: "Verträge",
    }),
  listFilesForExport: async (
    _a: unknown,
    _w: unknown,
    { after }: { after: string | null },
  ) =>
    after === null
      ? {
          items: [
            {
              file: file(50, { projectId: id(4), folderId: id(60) }),
              seesVersions: true,
            },
            { file: file(51, { teamspaceId: id(5) }), seesVersions: false },
          ],
          next: id(51),
        }
      : page({ file: file(52, { projectId: id(4) }), seesVersions: false }),
  listFileVersionsForExport: entriesOf((number) => ({
    ...content,
    number,
    createdBy: person,
    createdByAgent: false,
    createdByGuest: "Anna",
    createdAt: at,
  })),
  openFileVersion,
}));
const project = (n: number) => ({
  id: id(n),
  name: `P${n}`,
  archived: false,
  statusId: null,
  lead: person,
  startDate: null,
  targetDate: "2026-01-31",
  color: null,
  description: "",
  webLinks: [],
  responsibleGroup: null,
  sharing: null,
  historyAccess: null,
  code: "WEB",
  hidesShortIds: false,
  statusListId: id(10),
  typeListId: id(10),
  customFields: { [id(6)]: person, [id(8)]: ["a"] },
  instructions: "Kurz",
});
vi.mock("@/lib/projects", () => ({
  listPrivateProjectIds: async () => [],
  listProjectsForExport: async (
    _a: unknown,
    _w: unknown,
    { after }: { after: string | null },
  ) =>
    after === null
      ? { items: [project(3)], next: id(3) }
      : { items: [project(4)], next: null },
}));
vi.mock("@/lib/teamspaces", () => ({
  listTeamspacesPage: async (
    _a: unknown,
    _w: unknown,
    { archived }: { archived: boolean },
  ) =>
    archived
      ? page({
          id: id(5),
          workspaceId: WORKSPACE,
          name: "T",
          description: "",
          archived,
          responsibleGroup: null,
          version: 1,
          roleName: "Leser",
          canEdit: false,
        })
      : page(),
}));

const templatePart = {
  ...{ parentId: null, symbol: null, contentUnreadable: false },
};
vi.mock("@/lib/templates/export", () => ({
  listTemplatesForExport: async () => ({
    items: [
      {
        ...{ id: id(90), kind: "page", name: "Protokoll", description: "" },
        ...{ createdBy: person, createdByAgent: false },
        ...{ createdAt: at, savedAt: at, partsUnreadable: false },
        ...{ leavesOut: [], withEntries: false },
        ...{ place: null, base: null, apps: [], tasks: [] },
        parts: [
          {
            ...{ ...templatePart, id: id(91), kind: "page", title: "Seite" },
            ...{ labels: [id(9)], customFields: { [id(6)]: "a" } },
            ...blocksOf("Vorlage"),
          },
          {
            ...{ ...templatePart, id: id(92), kind: "board", title: "Board" },
            ...{ labels: null, customFields: null, content: boardText },
          },
        ],
        files: [
          {
            ...{ id: id(93), name: "Bild.png", contentType: "image/png" },
            ...{ size: 3, version: 2 },
          },
        ],
      },
    ],
    next: null,
  }),
}));

const { exportWorkspace } = await import("./workspace");
const authenticated = vi.fn(async () => true);
const start = () => exportWorkspace(ACTOR, WORKSPACE, { authenticated });

beforeEach(() => {
  lost = [];
  asked = [];
  hidden.length = 0;
  close.mockClear();
  stillHolds.mockClear();
  authenticated.mockResolvedValue(true);
  openSnapshot.mockReset();
  openSnapshot.mockResolvedValue({
    status: "open",
    snapshot: { run: (fn: () => unknown) => fn(), leave, keep, close },
  });
  getWorkspaceExportHead.mockReset();
  getWorkspaceExportHead.mockResolvedValue({
    asOf: new Date(),
    workspace: { id: WORKSPACE, name: "Büro/1", instructions: "Deutsch" },
    exportedBy: person,
    notIncluded: {
      ...{ projects: 1, teamspaces: 0, bases: 2 },
      ...{ chatChannels: 1, directMessages: true },
    },
  });
});

async function read() {
  const result = await start();
  if (result.status !== "ok") throw new Error(result.status);
  let text = "";
  for await (const chunk of result.chunks) text += chunk;
  return { text, fileName: result.fileName };
}

describe("the export of a workspace", () => {
  it("is the described document and nothing else", async () => {
    const { text, fileName } = await read();
    expect(fileName).toBe("Büro-1-Export.json");
    const strict = (schema: z.ZodType): z.ZodType =>
      schema instanceof z.ZodObject
        ? z.strictObject(
            Object.fromEntries(
              Object.entries(schema.shape).map(([key, value]) => [
                key,
                strict(value as z.ZodType),
              ]),
            ),
          )
        : schema instanceof z.ZodArray
          ? z.array(strict(schema.element as z.ZodType))
          : schema instanceof z.ZodOptional
            ? strict(schema.unwrap() as z.ZodType).optional()
            : schema instanceof z.ZodNullable
              ? strict(schema.unwrap() as z.ZodType).nullable()
              : schema;
    const document = strict(workspaceExportSchema).parse(
      JSON.parse(text),
    ) as z.infer<typeof workspaceExportSchema>;
    expect(Object.keys(document.catalogs)).toHaveLength(5);
    expect(document.projects.map(({ id }) => id)).toEqual([id(3), id(4)]);
    expect(document.bases).toMatchObject([
      {
        id: id(70),
        name: "Lager",
        document: { source: `qatlas-one:${id(70)}` },
      },
      { id: id(71), document: { base: { name: "Lager" }, tables: [] } },
    ]);
    expect(
      document.projects[0]!.fields.map(({ defaultValue }) => defaultValue),
    ).toEqual([person, null, null]);
    expect(document.teamspaces).toMatchObject([{ id: id(5), archived: true }]);
    const exported = {
      ...symbol,
      image: { contentType: "image/png", data: "cG5n" },
    };
    expect(document.workspace.symbol).toEqual(exported);
    expect(document.projects.map(({ symbol }) => symbol)).toEqual([
      exported,
      null,
    ]);
    expect(document.teamspaces[0]!.symbol).toBeNull();
    expect(document.templates).toMatchObject([
      {
        id: id(90),
        parts: [
          { id: id(91), content: { content: [{ text: "Vorlage" }] } },
          { id: id(92), content: { type: "excalidraw" } },
        ],
        files: [{ id: id(93), version: 2 }],
      },
    ]);
    expect(document.pages.map(({ symbol }) => symbol)).toEqual([null, null]);
    // Except for boards, where it names the format, and for files, where it names the content.
    expect(text.slice(0, text.indexOf('"boards":[{'))).not.toContain(
      '"version"',
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it("asks for the bases of the team alone, without what lies in personal areas", async () => {
    await read();
    expect(listBasesPage.mock.lastCall).toMatchObject([
      ...[ACTOR, WORKSPACE, { archived: true, personalAreaId: null }],
    ]);
    // Hidden as long as they are read, and not for the lists behind them.
    expect(hidden).toEqual([WORKSPACE, id(70), id(71), ""]);
  });

  it("gives every task its own entries, and null for a history that is not to be seen", async () => {
    const { tasks } = JSON.parse((await read()).text) as z.infer<
      typeof workspaceExportSchema
    >;
    expect(tasks.map(({ id }) => id)).toEqual([id(20), id(21), id(22), id(23)]);
    for (const { comments } of tasks) {
      expect(comments.map(({ body }) => body)).toEqual(["K1", null, "K3"]);
    }
    expect(tasks.map(({ history }) => history?.length)).toEqual([
      3,
      undefined,
      3,
      undefined,
    ]);
    expect(
      tasks.map(({ versions }) => versions?.map(({ number }) => number)),
    ).toEqual([[1, 2, 3], undefined, [1, 2, 3], undefined]);
    expect(tasks[1]).toMatchObject({ history: null, versions: null });
    // The history is not even asked for.
    expect(asked).toContainEqual([id(20), id(22)]);
  });

  it("gives every page and file its own versions, and null where they are not to be seen", async () => {
    const { pages, files } = JSON.parse((await read()).text) as z.infer<
      typeof workspaceExportSchema
    >;
    expect(pages).toMatchObject([
      {
        id: id(40),
        content: { content: [{ text: `Stand ${id(40)}` }] },
        contentUnreadable: false,
        versions: [
          { number: 1, content: { content: [{ text: "Version 1" }] } },
          { number: 2, content: null, contentUnreadable: true },
          { number: 3, content: { content: [{ text: "Version 3" }] } },
        ],
        hiddenVersions: true,
      },
      {
        id: id(41),
        content: { formatVersion: 1 },
        versions: null,
        hiddenVersions: null,
      },
    ]);
    expect(
      files.map(({ id, versions }) => [id, versions?.map((v) => v.number)]),
    ).toEqual([
      [id(50), [1, 2, 3]],
      [id(51), undefined],
      [id(52), undefined],
    ]);
    // The others are not even asked for.
    expect(asked).toContainEqual([id(40)]);
    expect(asked).toContainEqual([id(50)]);
  });

  it("never shows a board that cannot be read as an empty one", async () => {
    const { boards } = JSON.parse((await read()).text) as z.infer<
      typeof workspaceExportSchema
    >;
    expect(boards).toMatchObject([
      {
        id: id(45),
        content: { type: "excalidraw", elements: [] },
        contentUnreadable: false,
        symbol: null,
        versions: [
          { number: 1, content: null, contentUnreadable: true },
          { number: 2, content: { elements: [] }, contentUnreadable: false },
        ],
        hiddenVersions: true,
      },
      {
        id: id(46),
        content: null,
        contentUnreadable: true,
        versions: null,
        hiddenVersions: null,
      },
    ]);
  });

  it("asks for each place before its content", async () => {
    await read();
    const places = stillHolds.mock.calls.flatMap(([, , held]) =>
      // The rest are the looks at everything that the account held at the start.
      held["project.view"] && held["project.view"].length < 3
        ? [held["project.view"]]
        : [],
    );
    expect(places).toEqual([
      [id(3)],
      [id(4)],
      [id(5)],
      // Those of a page of tasks at once.
      [id(3), id(4)],
      [id(4)],
      // Pages and boards, then the folders and the files.
      [id(3), id(5)],
      [id(3), id(4)],
      [id(4)],
      [id(4), id(5)],
      [id(4)],
    ]);
  });

  it("holds the channels with every message and its thread", async () => {
    const { chatChannels } = JSON.parse((await read()).text);
    expect(chatChannels).toMatchObject([{ id: id(80), name: "Bau/Plan" }]);
    expect(chatChannels[0]).not.toHaveProperty("path");
    type Shown = { body: string | null; replies: { body: string }[] };
    expect(
      chatChannels[0].messages.map(({ body, replies }: Shown) => [
        body,
        ...replies.map((reply) => reply.body),
      ]),
    ).toEqual([["Eins", "A", "B"], [null, "C"], ["Drei"]]);
    expect(stillHolds.mock.calls.map(([, , held]) => held)).toContainEqual({
      chats: [id(80)],
    });
    lost = [id(80)];
    await expect(read()).rejects.toThrow("access_lost");
  });

  it("breaks off when a right or the credentials have ended", async () => {
    lost = [id(4)];
    await expect(read()).rejects.toThrow("access_lost");
    expect(close).toHaveBeenCalledOnce();

    lost = [];
    close.mockClear();
    authenticated.mockResolvedValue(false);
    await expect(read()).rejects.toThrow("access_lost");
    expect(close).toHaveBeenCalledOnce();
  });

  it("opens nothing for somebody who is no member", async () => {
    stillHolds.mockResolvedValueOnce(false);
    expect(await start()).toEqual({ status: "not_found" });
    expect(openSnapshot).not.toHaveBeenCalled();
  });

  it("tells whose export is in the way", async () => {
    openSnapshot.mockImplementationOnce(async (_actor, limits) => ({
      status: "busy",
      key: limits[0].key,
    }));
    expect(await start()).toEqual({ status: "busy", own: true });
    openSnapshot.mockResolvedValueOnce({ status: "busy", key: null });
    expect(await start()).toEqual({ status: "busy", own: false });
  });

  it("frees the snapshot when it cannot begin", async () => {
    getWorkspaceExportHead.mockResolvedValueOnce(null);
    expect(await start()).toEqual({ status: "not_found" });
    expect(close).toHaveBeenCalledOnce();
    getWorkspaceExportHead.mockRejectedValueOnce(new Error("broken"));
    await expect(start()).rejects.toThrow("broken");
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe("the archive of a workspace", () => {
  const LARGE = Buffer.alloc(300_000, "x");
  /** Opened and not yet closed. */
  let opened: Readable[];
  const holding = (...chunks: Buffer[]) => {
    const content = Readable.from(chunks, { highWaterMark: 1 });
    opened.push(content);
    return content;
  };
  const start = (signal?: AbortSignal) =>
    exportWorkspace(ACTOR, WORKSPACE, {
      authenticated,
      signal,
      withFiles: true,
    });
  async function chunksOf(signal?: AbortSignal) {
    const result = await start(signal);
    if (result.status !== "ok") throw new Error(result.status);
    return result;
  }
  /** What yauzl finds, by name and in the order of the archive. */
  async function unpacked(archive: Buffer): Promise<Map<string, string>> {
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
          let text = "";
          for await (const chunk of stream) text += chunk;
          found.set(entry.fileName, text);
          zip.readEntry();
        }),
      );
      zip.readEntry();
    });
  }

  beforeEach(() => {
    // The first test is about bases in an archive, the others count the files.
    listBasesPage.mockResolvedValue(page());
    opened = [];
    leave.mockClear();
    keep.mockClear();
    openFileVersion.mockReset();
    openFileVersion.mockImplementation(async () => ({
      status: "ok",
      name: "../Plan: neu.PDF",
      size: 6,
      content: holding(Buffer.from("abc"), Buffer.from("def")),
    }));
  });

  it("holds the same document, the content of every file and an empty list", async () => {
    listBasesPage.mockReset();
    listBasesPage.mockImplementation(oneBaseEach);
    const { text } = await read();
    const { chunks, fileName } = await chunksOf();
    expect(fileName).toBe("Büro-1-Export.zip");
    const found = await unpacked(Buffer.concat(await Array.fromAsync(chunks)));
    const name = "-Plan- neu.PDF";
    expect([...found.keys()]).toEqual([
      ...[`bases/${id(70)}.json`, `bases/${id(71)}.json`],
      "export.json",
      `boards/${id(45)}/${boardName}.excalidraw`,
      "chat/Bau-Plan.md",
      // Once each, where the document that named it first says.
      ...[baseFile(id(70)), baseFile(id(71))],
      `files/${id(50)}/${name}`,
      `files/${id(52)}/${name}`,
      // Of the template and of the chat.
      `files/${id(93)}/${name}`,
      `files/${id(88)}/${name}`,
      "missing.json",
    ]);
    const asOf = (json: string) => ({
      ...JSON.parse(json),
      ...{ asOf: null, bases: null, chatChannels: null },
    });
    expect(asOf(found.get("export.json")!)).toEqual(asOf(text));
    expect(JSON.parse(found.get("export.json")!).bases).toEqual(
      [id(70), id(71)].map((base) => ({
        ...{ id: base, name: "Lager", path: `bases/${base}.json` },
      })),
    );
    expect(hidden.slice(-4)).toEqual([WORKSPACE, id(70), id(71), ""]);
    expect(found.get(baseFile(id(71)))).toBe("abcdef");
    expect(found.get("missing.json")).toBe(
      JSON.stringify({
        files: [],
        boards: [{ id: id(46), reason: "unreadable" }],
      }),
    );
    expect(found.get(`boards/${id(45)}/${boardName}.excalidraw`)).toBe(
      boardText,
    );
    // The version that the document names, whatever is the current one by now.
    expect(openFileVersion.mock.calls).toEqual([
      ...[53, 51, 50, 52].map((n) => [ACTOR, id(n), 2]),
      [ACTOR, id(93), 2],
      [ACTOR, id(88), 1],
    ]);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("names what is missing and why", async () => {
    openFileVersion
      .mockResolvedValueOnce({ status: "blocked" })
      .mockResolvedValueOnce({ status: "unavailable" })
      .mockResolvedValueOnce({
        status: "ok",
        name: "a.txt",
        size: 6,
        content: holding(Buffer.from("abc")),
      });
    const { chunks } = await chunksOf();
    const found = await unpacked(Buffer.concat(await Array.fromAsync(chunks)));
    expect([...found.keys()]).toEqual([
      "export.json",
      expect.stringMatching(/^boards\//),
      "chat/Bau-Plan.md",
      `files/${id(52)}/a.txt`,
      expect.stringMatching(id(93)),
      expect.stringMatching(id(88)),
      "missing.json",
    ]);
    expect(JSON.parse(found.get("missing.json")!)).toEqual({
      files: [
        { id: id(50), version: 2, reason: "blocked" },
        { id: id(51), version: 2, reason: "unavailable" },
        { id: id(52), version: 2, reason: "incomplete" },
      ],
      boards: [{ id: id(46), reason: "unreadable" }],
    });
  });

  it("gives up the snapshot before the first file, but not its place", async () => {
    openFileVersion.mockImplementation(async () => {
      // The place for the snapshot goes to others, those of the account and for archives stay.
      expect(leave).toHaveBeenCalledExactlyOnceWith(["export"]);
      expect(close).not.toHaveBeenCalled();
      return { status: "unavailable" };
    });
    const { chunks } = await chunksOf();
    await Array.fromAsync(chunks);
    expect(openFileVersion).toHaveBeenCalledTimes(5);
    expect(close).toHaveBeenCalledOnce();
    const limits = () =>
      openSnapshot.mock.lastCall![1].map(({ key }: { key: string }) => key);
    expect(limits()).toEqual([
      `export:account:${ACTOR.accountId}`,
      "export",
      "archive",
    ]);
    await read();
    expect(limits()).toEqual([`export:account:${ACTOR.accountId}`, "export"]);
  });

  it("closes the file that it reads when the reader leaves, and opens no other", async () => {
    openFileVersion.mockImplementation(async () => ({
      status: "ok",
      name: "a",
      size: 10 * LARGE.length,
      content: holding(...Array<Buffer>(10).fill(LARGE)),
    }));
    const request = new AbortController();
    const { chunks } = await chunksOf(request.signal);
    while (opened.length === 0) await chunks.next();
    expect(opened[0]!.destroyed).toBe(false);
    request.abort();
    await expect(chunks.next()).rejects.toThrow("aborted");
    expect(opened).toHaveLength(1);
    expect(opened[0]!.destroyed).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });

  it("breaks off in the middle of a file when a right or its place is lost", async () => {
    openFileVersion.mockImplementation(async () => ({
      status: "ok",
      name: "a",
      size: 10 * LARGE.length,
      content: holding(...Array<Buffer>(10).fill(LARGE)),
    }));
    const now = vi.spyOn(performance, "now");
    let time = 0;
    now.mockImplementation(() => (time += 2_000));
    try {
      for (const lose of [
        () => (lost = [id(5)]),
        () => authenticated.mockResolvedValue(false),
        () => keep.mockRejectedValueOnce(new Error("places lost")),
      ]) {
        opened = [];
        lost = [];
        authenticated.mockResolvedValue(true);
        const { chunks } = await chunksOf();
        while (opened.length === 0) await chunks.next();
        lose();
        await expect(chunks.next()).rejects.toThrow(/access_lost|places lost/);
        expect(opened).toHaveLength(1);
        await vi.waitFor(() => expect(opened[0]!.destroyed).toBe(true));
      }
    } finally {
      now.mockRestore();
    }
  });
});

describe("the name of a file in the archive", () => {
  it("is safe and keeps the extension, however long the name is", async () => {
    const { nameInArchive } = await import("./names");
    expect(nameInArchive("Plan.tar.gz")).toBe("Plan.tar.gz");
    expect(nameInArchive("con.txt")).toBe("_con.txt");
    expect(nameInArchive(".env")).toBe("Datei.env");
    expect(nameInArchive("a. ")).toBe("a");
    expect(nameInArchive(`${"ü".repeat(250)}.pdf`)).toBe(
      `${"ü".repeat(50)}.pdf`,
    );
    for (const name of ["../../x", "a/b\\c", "C:\\x.exe", "a\u202excod.exe"]) {
      expect(nameInArchive(name)).not.toMatch(/[/\\:\p{Cf}]|\.\./u);
    }
  });
});

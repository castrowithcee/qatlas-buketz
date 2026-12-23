import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import type { HeldPermissions } from "@/lib/permissions";

const id = (n: number) =>
  `0b0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const ACTOR = { accountId: id(1) };
const WORKSPACE = id(2);
const person = { id: id(1), name: "Ada" };

const close = vi.fn(async () => {});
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

const page = <T>(...items: T[]) => ({ items, next: null });
const entry = { id: id(9), name: "E", active: true, version: 4 };
vi.mock("@/lib/catalogs", async () => ({
  ...(await vi.importActual<object>("@/lib/catalogs/rules")),
  listCatalogPage: async (_a: unknown, _w: unknown, catalog: string) =>
    page({
      ...entry,
      ...(catalog === "statuses"
        ? { category: "open", isDefaultDone: false }
        : /labels|project-/.test(catalog)
          ? { color: "red" }
          : {}),
    }),
}));
vi.mock("@/lib/fields", () => ({
  listFieldsPage: async () =>
    page({
      id: id(6),
      projectId: null,
      name: "Wer",
      type: "person",
      archived: true,
      version: 2,
    }),
  listOptionsPage: async () => page({ ...entry, color: "red" }),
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
        defaultValue,
        version: 1,
      })),
    ),
  listProjectFieldAccounts: async () => [person],
}));
const task = (n: number, projects: string[]) => ({
  id: id(n),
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
const by = { type: "agent", tokenName: "Bot", account: person };
const at = "2026-01-01T00:00:00.000Z";
/** Two entries per task and page, so that pages end within a task. */
const entriesOf =
  (entry: (n: number) => object) =>
  async (
    _actor: unknown,
    tasks: string[],
    { after }: { after: { key: string[] } | null },
  ) => {
    asked.push(tasks);
    const all = tasks.flatMap((task) =>
      [1, 2, 3].map((n) => ({ task, entry: entry(n) })),
    );
    const start = Number(after?.key[0] ?? 0);
    const items = all.slice(start, start + 2);
    return {
      items,
      next: items.length === 2 ? { task: "", key: [String(start + 2)] } : null,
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
  customFields: { [id(6)]: person, [id(8)]: ["a"] },
});
vi.mock("@/lib/projects", () => ({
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

const { exportWorkspace } = await import("./workspace");
const authenticated = vi.fn(async () => true);
const start = () => exportWorkspace(ACTOR, WORKSPACE, { authenticated });

beforeEach(() => {
  lost = [];
  asked = [];
  close.mockClear();
  stillHolds.mockClear();
  authenticated.mockResolvedValue(true);
  openSnapshot.mockReset();
  openSnapshot.mockResolvedValue({
    status: "open",
    snapshot: { run: (fn: () => unknown) => fn(), close },
  });
  getWorkspaceExportHead.mockReset();
  getWorkspaceExportHead.mockResolvedValue({
    asOf: new Date(),
    workspace: { id: WORKSPACE, name: "Büro/1" },
    exportedBy: person,
    notIncluded: { projects: 1, teamspaces: 0, bases: 2 },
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
          : schema instanceof z.ZodNullable
            ? strict(schema.unwrap() as z.ZodType).nullable()
            : schema;
    const document = strict(workspaceExportSchema).parse(
      JSON.parse(text),
    ) as z.infer<typeof workspaceExportSchema>;
    expect(Object.keys(document.catalogs)).toHaveLength(5);
    expect(document.projects.map(({ id }) => id)).toEqual([id(3), id(4)]);
    expect(
      document.projects[0]!.fields.map(({ defaultValue }) => defaultValue),
    ).toEqual([person, null, null]);
    expect(document.teamspaces).toMatchObject([{ id: id(5), archived: true }]);
    expect(text).not.toContain('"version"');
    expect(close).toHaveBeenCalledOnce();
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
    ]);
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

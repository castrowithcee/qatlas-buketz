import { buffer } from "node:stream/consumers";
import { Readable } from "node:stream";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { BaseField, ExportedEntry } from "@/lib/bases";
import { cutEntries, parsePart } from "@/lib/import/bases/cut";
import {
  baseFormatSchema,
  checkEntry,
  entrySchema,
  structureSchema,
} from "@/lib/import/bases/format";
import type { FileVersion } from "./archive";
import { blocks, jsonText } from "./json";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACTOR = { accountId: id(1) };
const [BASE, BOOKS, ELSEWHERE] = [id(2), id(3), id(4)] as const;
const [ADA, BEN] = [id(1), id(5)] as const;
const [OWN_FILE, OTHER_FILE, LOOSE_FILE] = [id(6), id(7), id(70)] as const;
const AT = "2031-02-03T04:05:06.000Z";

let fields: BaseField[] = [];
let entries: ExportedEntry[] = [];
const field = (
  n: number,
  type: BaseField["type"],
  more: Partial<BaseField> = {},
): BaseField => ({
  ...{ id: id(n), tableId: BOOKS, name: `Feld ${n}`, description: "", type },
  ...{
    format: null,
    link: null,
    lookup: null,
    formula: null,
    label: null,
    usable: null,
  },
  ...{ required: false, defaultValue: null, version: 1, conversion: null },
  ...more,
});
const entry = (
  n: number,
  more: Partial<ExportedEntry> = {},
): ExportedEntry => ({
  ...{ id: id(n), tableId: BOOKS, name: null, values: {}, version: 1 },
  ...{ createdAt: AT, createdBy: ADA, updatedAt: AT, updatedBy: null },
  description: "",
  attachments: { files: [], hidden: 0, unavailable: 0 },
  ...more,
});
const file = (n: string, name: string) => ({
  ...{ id: n, name, contentType: "text/plain", size: 3, version: 1 },
  scanStatus: "clean" as const,
});

const page = <T>(...items: T[]) => ({ items, next: null });
/** Pages of one, so that the way from page to page counts. */
const onePerPage = <T>(items: T[], after: number | null) => {
  const at = after ?? 0;
  return {
    items: items.slice(at, at + 1),
    next: at + 1 < items.length ? at + 1 : null,
  };
};
type After = { after: number | null };
vi.stubEnv("PUBLIC_URL", "https://qatlas-one.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
afterAll(() => vi.unstubAllEnvs());
vi.mock("@/lib/bases/formula-live", () => ({ startReading: () => ({}) }));
vi.mock("@/lib/workflows/operations", () => ({
  listStoredWorkflows: async () => null,
}));
vi.mock("@/lib/automations", () => ({
  listBaseAutomations: async () => ({ status: "forbidden" }),
}));
vi.mock("@/lib/webhooks", () => ({
  listBaseWebhooks: async () => ({ status: "forbidden" }),
}));
vi.mock("@/lib/apps", () => ({ listBaseApps: async () => page() }));
vi.mock("@/lib/symbols/export", () => ({
  getSymbolForExport: async () => null,
}));
/** The bases that are there, by their id. */
const names: Record<string, string> = {};
vi.mock("@/lib/bases", () => ({
  getBaseExportHead: async (_actor: unknown, base: string) =>
    names[base]
      ? {
          asOf: new Date(AT),
          workspaceId: id(99),
          base: { id: base, name: names[base], description: "" },
          exportedBy: { id: ADA, name: "Ada" },
          seesHistory: true,
        }
      : null,
  countBaseTrash: async () => null,
  listBaseTables: async () =>
    page({ id: BOOKS, baseId: BASE, name: "Bücher", description: "Alle" }),
  listBaseFields: async () => page(...fields),
  listBaseFieldOptions: async (
    ...[, , , fieldId]: [unknown, unknown, unknown, string]
  ) =>
    page(
      fieldId === id(9)
        ? { id: id(91), name: "Stamm", color: "red", active: true }
        : { id: id(90), name: "Roman", color: "blue", active: false },
    ),
  listBaseEntriesForExport: async (
    ...[, , , { after }]: [unknown, unknown, unknown, After]
  ) => onePerPage(entries, after),
  listBaseEntryIdsForExport: async (
    ...[, , , { after }]: [unknown, unknown, unknown, After]
  ) =>
    onePerPage(
      entries.map((one) => one.id),
      after,
    ),
  listBaseCommentsForExport: async (_actor: unknown, [on]: string[]) =>
    page(
      ...(on === id(20)
        ? [
            {
              owner: on,
              entry: {
                ...{ id: id(80), entry: on, body: "Gut", createdAt: AT },
                ...{ editedAt: null, deletedAt: null },
                author: {
                  ...{ type: "agent", tokenName: "Helfer" },
                  account: { id: BEN, name: "Ben" },
                },
              },
            },
          ]
        : []),
    ),
  listBaseViews: async () => page(),
  nameTablesForExport: async () => ({
    tables: new Map([
      [
        ELSEWHERE,
        { id: ELSEWHERE, name: "Kunden", base: { id: id(8), name: "Verkauf" } },
      ],
      [
        BOOKS,
        { id: BOOKS, name: "Bücher", base: { id: BASE, name: "Lesestoff" } },
      ],
    ]),
    fields: new Map([[id(9), { id: id(9), name: "Kontakt" }]]),
  }),
  getAccountNames: async (_actor: unknown, ids: string[]) =>
    new Map(ids.filter((one) => one === ADA).map((one) => [one, "Ada"])),
  findSeenTargets: async () => new Set(),
}));
/** The files and folders of the base itself. */
let ofBase: { id: string; name: string; folderId: string | null }[] = [];
let folders: { id: string; name: string; parentId: string | null }[] = [];
vi.mock("@/lib/files", () => ({
  listFilesForExport: async () => page(...ofBase.map((file) => ({ file }))),
  listFileFoldersForExport: async () => page(...folders),
  getFilesForArchive: async (_a: unknown, ids: string[], scope?: string) =>
    [
      { id: OWN_FILE, name: "Um/schlag.txt" },
      { id: OTHER_FILE, name: "x.txt" },
      { id: LOOSE_FILE, name: "lose.txt" },
    ].flatMap((one) =>
      ids.includes(one.id) && (scope !== "own" || one.id === OWN_FILE)
        ? {
            ...{ ...one, size: 3, contentType: "text/plain", version: 1 },
            sha256: "0".repeat(64),
          }
        : [],
    ),
}));

const { baseDocument, baseFiles, readBaseHead, readSingleTable } =
  await import("./base");
const enterPlaces = vi.fn(async () => {});
const onFile = vi.fn<(file: FileVersion) => void>();
const CONTEXT = { actor: ACTOR, enterPlaces, onFile };
async function written(scope?: "own"): Promise<Buffer> {
  const head = (await readBaseHead(ACTOR, BASE))!;
  return buffer(
    Readable.from(blocks(jsonText(baseDocument(head, { ...CONTEXT, scope })))),
  );
}
const read = async () => JSON.parse((await written()).toString());

beforeEach(() => {
  fields = [field(10, "text")];
  entries = [];
  ofBase = [];
  folders = [];
  for (const base of Object.keys(names)) delete names[base];
  names[BASE] = "Lesestoff";
  onFile.mockClear();
});

it("is null for a base that is not there", async () => {
  expect(await readBaseHead(ACTOR, id(99))).toBeNull();
  await expect(baseFiles([id(99)], CONTEXT, []).next()).rejects.toThrow(
    "base cannot be read",
  );
});

it("writes what the import reads, with what only an export has", async () => {
  fields = [
    field(10, "text", { required: true, description: "Kurz" }),
    field(11, "single_select", { defaultValue: id(90) }),
    field(12, "link", {
      link: {
        ...{ kind: "entry", multiple: false },
        target: { baseId: BASE, tableId: BOOKS, fieldId: null },
      },
    }),
    field(13, "file"),
    field(14, "person"),
  ];
  entries = [
    entry(20, {
      values: {
        [id(10)]: "Eins",
        [id(11)]: id(90),
        [id(12)]: [id(21)],
        [id(13)]: [OWN_FILE, OTHER_FILE],
        [id(14)]: BEN,
      },
      links: { [id(12)]: { targets: [], hidden: 0 } } as never,
      files: {
        [id(13)]: {
          files: [file(OWN_FILE, "Um/schlag.txt"), file(OTHER_FILE, "x.txt")],
          ...{ hidden: 1, unavailable: 0 },
        },
      },
      description: "**Text**",
      attachments: {
        files: [file(OWN_FILE, "Um/schlag.txt")],
        ...{ hidden: 2, unavailable: 0 },
      },
    }),
    entry(21),
  ];
  const bytes = await written("own");
  const document = JSON.parse(bytes.toString());
  expect(baseFormatSchema.safeParse(document).error).toBeUndefined();
  expect(document).toMatchObject({
    format: "qatlas-one-base",
    exportedAt: AT,
    source: `qatlas-one:${BASE}`,
    tables: [
      {
        fields: [
          { required: true, description: "Kurz" },
          {
            defaultValue: id(90),
            options: [{ id: id(90), name: "Roman", active: false }],
          },
          { link: { multiple: false, table: BOOKS, otherSide: null } },
          { type: "file" },
          { type: "person" },
        ],
      },
    ],
    // Whoever wrote something is named, also when the account is gone.
    persons: [
      { id: BEN, name: "Gelöschtes Konto" },
      { id: ADA, name: "Ada" },
    ],
    // The contents of files elsewhere are not in the archive of the own area.
    files: [
      {
        id: OWN_FILE,
        path: `files/${OWN_FILE}/Um-schlag.txt`,
        sha256: "0".repeat(64),
      },
      {
        ...{ id: OTHER_FILE, name: "x.txt", size: 3, path: null },
        contentType: "text/plain",
      },
    ],
  });
  expect(onFile.mock.calls).toEqual([
    [{ id: OWN_FILE, version: 1, path: `files/${OWN_FILE}/Um-schlag.txt` }],
  ]);
  expect(document.tables[0].comments).toEqual([
    {
      ...{ id: id(80), entry: id(20), body: "Gut", createdAt: AT },
      ...{ editedAt: null, deletedAt: null },
      author: {
        ...{ type: "agent", tokenName: "Helfer" },
        account: { id: BEN, name: "Ben" },
      },
    },
  ]);
  expect(document.tables[0].entries).toEqual([
    {
      id: id(20),
      description: "**Text**",
      values: {
        [id(10)]: "Eins",
        [id(11)]: id(90),
        [id(12)]: [id(21)],
        [id(13)]: [OWN_FILE, OTHER_FILE],
        [id(14)]: BEN,
      },
      hidden: { [id(13)]: 1 },
      ...{ createdAt: AT, createdBy: ADA, updatedAt: AT, updatedBy: null },
      attachments: { files: [OWN_FILE], hidden: 2, unavailable: 0 },
    },
    {
      ...{ id: id(21), description: "" },
      values: {
        ...{ [id(10)]: null, [id(11)]: null, [id(12)]: [] },
        ...{ [id(13)]: [], [id(14)]: null },
      },
      ...{ createdAt: AT, createdBy: ADA, updatedAt: AT, updatedBy: null },
    },
  ]);

  const cut = cutEntries(bytes);
  const [table] = structureSchema.parse(parsePart(cut.rest)).tables;
  const known = new Map(table!.fields.map((one) => [one.id, one]));
  expect(cut.entries).toHaveLength(2);
  for (const { start, end } of cut.entries) {
    const parsed = entrySchema.parse(parsePart(bytes.subarray(start, end)));
    expect(checkEntry(known, parsed)).toBeNull();
  }
});

it("has the files of the base that no entry names, and their folders", async () => {
  const [outer, inner] = [id(60), id(61)];
  folders = [
    { id: outer, name: "Ablage", parentId: null },
    { id: inner, name: "Belege", parentId: outer },
  ];
  ofBase = [
    { id: LOOSE_FILE, name: "lose.txt", folderId: inner },
    { id: OWN_FILE, name: "Um/schlag.txt", folderId: null },
  ];
  entries = [
    entry(20, {
      attachments: {
        files: [file(OWN_FILE, "Um/schlag.txt")],
        ...{ hidden: 0, unavailable: 0 },
      },
    }),
  ];
  const document = await read();
  expect(baseFormatSchema.safeParse(document).error).toBeUndefined();
  expect(document.folders).toEqual(folders);
  expect(document.files).toMatchObject([
    { id: OWN_FILE, folderId: null, path: `files/${OWN_FILE}/Um-schlag.txt` },
    {
      ...{ id: LOOSE_FILE, folderId: inner },
      path: `files/${LOOSE_FILE}/lose.txt`,
    },
  ]);
});

it("tells how far the conversion of a field is", async () => {
  const conversion = {
    ...{ from: "text" as const, status: "running" as const },
    ...{ total: 3, done: 1 },
  };
  fields = [field(10, "number", { conversion })];
  const document = await read();
  expect(baseFormatSchema.safeParse(document).error).toBeUndefined();
  expect(document.tables[0].fields[0]).toMatchObject({ conversion });
});

it("tells what lies in another base by its name, and of what is hidden the number", async () => {
  const target = { baseId: id(8), tableId: ELSEWHERE };
  fields = [
    field(10, "text"),
    field(11, "link", {
      link: {
        ...{ kind: "entry", multiple: true },
        target: { ...target, fieldId: id(9) },
      },
    }),
    // The account does not see where this one leads to.
    field(12, "link", {
      link: { kind: "entry", multiple: true, target: null },
    }),
    ...(
      [
        [13, "person"],
        [14, "single_select"],
      ] as const
    ).map(([n, type]) =>
      field(n, "lookup", {
        lookup: {
          ...{ linkFieldId: id(11), aggregation: "list" },
          target: { ...target, fieldId: id(9), type },
        },
      }),
    ),
    // Its link is in the trash.
    field(15, "lookup", {
      lookup: { linkFieldId: id(98), aggregation: null, target: null },
    }),
  ];
  entries = [
    entry(20, {
      values: {
        [id(11)]: [id(30), id(31)],
        [id(13)]: [ADA],
        [id(14)]: [id(91)],
      },
      links: {
        [id(11)]: {
          targets: [
            { id: id(30), name: "Kunde A" },
            { id: id(31), name: null },
          ],
          hidden: 1,
        },
        [id(12)]: { targets: [], hidden: 3 },
      } as never,
      lookups: { [id(13)]: { hidden: 1, more: 7 } },
    }),
  ];
  const document = await read();
  expect(baseFormatSchema.safeParse(document).error).toBeUndefined();
  const [table] = document.tables;
  const outside = {
    base: { id: id(8), name: "Verkauf" },
    table: { id: ELSEWHERE, name: "Kunden" },
    field: { id: id(9), name: "Kontakt" },
  };
  expect(table.fields).toMatchObject([
    {},
    { link: { outside } },
    { link: { kind: "entry", multiple: true } },
    { lookup: { link: id(11), field: null, type: "person", outside } },
    { lookup: { type: "single_select" } },
    { type: "text", sourceType: "lookup" },
  ]);
  expect(table.fields[2].link).not.toHaveProperty("outside");
  expect(table.fields[5]).not.toHaveProperty("lookup");
  expect(table.entries[0]).toMatchObject({
    values: {
      [id(10)]: null,
      [id(11)]: [
        { id: id(30), name: "Kunde A" },
        { id: id(31), name: null },
      ],
      [id(13)]: [{ id: ADA, name: "Ada" }],
      [id(14)]: [{ id: id(91), name: "Stamm" }],
    },
    hidden: { [id(11)]: 1, [id(12)]: 3, [id(13)]: 1 },
    more: { [id(13)]: 7 },
  });
  expect(table.entries[0].values).not.toHaveProperty(id(12));
});

it("writes a formula as it is stored and the type of its results", async () => {
  const formula = (n: number, result: object, stored: string | null = "1") =>
    field(n, "formula", {
      formula: { text: "Preis", stored, result: result as never, kept: true },
    });
  fields = [
    field(10, "text"),
    formula(11, { kind: "number", format: { kind: "percent" } }, "{#a} / 2"),
    formula(12, { kind: "boolean" }),
    formula(13, { kind: "date", time: false }),
    formula(14, { kind: "text" }, null),
  ];
  entries = [
    entry(20, {
      values: { [id(11)]: 0.5 },
      formulas: {
        [id(12)]: { status: "unavailable" },
        [id(13)]: { status: "error", code: "limit", message: "Zu lang" },
        [id(14)]: { status: "unavailable" },
      },
    }),
    entry(21, {
      values: { [id(11)]: 1, [id(13)]: "2026-01-02", [id(14)]: "x" },
      formulas: { [id(12)]: { status: "not_calculated" } },
    }),
  ];
  const document = await read();
  expect(baseFormatSchema.safeParse(document).error).toBeUndefined();
  const [table] = document.tables;
  expect(table.fields).toMatchObject([
    {},
    { type: "number", formula: "{#a} / 2", format: { kind: "percent" } },
    { type: "checkbox" },
    { type: "date" },
    { type: "text", sourceType: "formula", formula: null },
  ]);
  // An error or something hidden is no empty value.
  expect(table.entries[0].values).toEqual({ [id(10)]: null, [id(11)]: 0.5 });
  expect(table.entries[1].values).not.toHaveProperty(id(12));
  expect(table.entries[1].formulas).toEqual({
    [id(12)]: { status: "not_calculated" },
  });
});

it("gives every base of an archive a file and a folder of its own", async () => {
  const [other, tricky] = [id(100), id(101)];
  Object.assign(names, {
    [BASE]: "Lesestoff",
    [other]: "lesestoff",
    // Its folder would have the name of the file of the first one.
    [tricky]: "Lesestoff.json",
  });
  entries = [entry(20, { values: { [id(10)]: "Eins" } })];
  const listed: unknown[] = [];
  const found = new Map<string, string>();
  for await (const entry of baseFiles(
    [BASE, other, tricky],
    CONTEXT,
    listed as never,
  )) {
    if (!("content" in entry)) throw new Error(entry.name);
    found.set(
      entry.name,
      (await buffer(Readable.from(entry.content))).toString(),
    );
  }
  expect([...found.keys()]).toEqual([
    ...["bases/Lesestoff.json", "bases/Lesestoff/Bücher.csv"],
    ...["bases/lesestoff (2).json", "bases/lesestoff (2)/Bücher.csv"],
    "bases/Lesestoff.json.json",
    "bases/Lesestoff.json (2)/Bücher.csv",
  ]);
  expect(listed).toEqual([
    { id: BASE, name: "Lesestoff", path: "bases/Lesestoff.json" },
    { id: other, name: "lesestoff", path: "bases/lesestoff (2).json" },
    { id: tricky, name: "Lesestoff.json", path: "bases/Lesestoff.json.json" },
  ]);
  expect(enterPlaces).toHaveBeenCalledWith([tricky]);
  expect(found.get("bases/Lesestoff/Bücher.csv")).toContain(
    `"${id(20)}";"Eins"`,
  );
});

it("tells of a table by itself everything by its name, and texts as they are", async () => {
  const link = {
    ...{ kind: "entry" as const, multiple: true },
    target: { baseId: BASE, tableId: BOOKS, fieldId: null },
  };
  fields = [
    field(10, "text"),
    field(11, "link", { link }),
    field(12, "person"),
  ];
  const description = `:ref[Geheim]{task="${id(50)}"}`;
  entries = [
    entry(20, {
      values: { [id(11)]: [id(21)], [id(12)]: BEN },
      links: {
        [id(11)]: { targets: [{ id: id(21), name: "Zwei" }], hidden: 0 },
      },
      description,
    }),
  ];
  const table = await readSingleTable(ACTOR, { id: BOOKS, baseId: BASE });
  expect(table.fields.map(({ source }) => source)).toMatchObject([
    {},
    { link: { table: null, outside: { base: { id: BASE } } } },
    {},
  ]);
  const [only] = await Array.fromAsync(table.entries);
  expect(only).toMatchObject({
    entry: { description },
    source: {
      description,
      values: { [id(11)]: [{ id: id(21), name: "Zwei" }] },
    },
  });
  expect(table.people).toEqual(new Map([[BEN, "Gelöschtes Konto"]]));
});

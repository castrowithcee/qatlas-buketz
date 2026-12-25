import { buffer } from "node:stream/consumers";
import { Readable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import type { BaseField, ExportedBaseEntry } from "@/lib/bases";
import { cutEntries, parsePart } from "@/lib/import/bases/cut";
import {
  baseFormatSchema,
  checkEntry,
  entrySchema,
  structureSchema,
} from "@/lib/import/bases/format";
import { blocks, jsonText } from "./json";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACTOR = { accountId: id(1) };
const [BASE, BOOKS, ELSEWHERE] = [id(2), id(3), id(4)] as const;
const [ADA, BEN] = [id(1), id(5)] as const;
const [OWN_FILE, OTHER_FILE] = [id(6), id(7)] as const;
const AT = "2031-02-03T04:05:06.000Z";

let fields: BaseField[] = [];
let entries: ExportedBaseEntry[] = [];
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
  more: Partial<ExportedBaseEntry> = {},
): ExportedBaseEntry => ({
  ...{ id: id(n), tableId: BOOKS, name: null, values: {}, version: 1 },
  ...{ createdAt: AT, createdBy: ADA, updatedAt: AT, updatedBy: null },
  notCalculated: [],
  attachments: { files: [], hidden: 0, unavailable: 0 },
  hasComments: false,
  ...more,
});
const file = (n: string, name: string) => ({
  ...{ id: n, name, contentType: "text/plain", size: 3, version: 1 },
  scanStatus: "clean" as const,
});

const page = <T>(...items: T[]) => ({ items, next: null });
vi.mock("@/lib/bases/formula-live", () => ({ startReading: () => ({}) }));
vi.mock("@/lib/bases", () => ({
  getBase: async (_actor: unknown, base: string) =>
    base === BASE ? { id: BASE, name: "Lesestoff", description: "" } : null,
  listBaseTables: async () =>
    page({ id: BOOKS, baseId: BASE, name: "Bücher", description: "Alle" }),
  listBaseFields: async () => page(...fields),
  listBaseFieldOptions: async () =>
    page({ id: id(90), name: "Roman", color: "blue", active: false }),
  // Pages of one, so that the way from page to page counts.
  listBaseEntriesForExport: async (
    _actor: unknown,
    _table: unknown,
    { after }: { after: number | null },
  ) => {
    const at = after ?? 0;
    return {
      items: entries.slice(at, at + 1),
      next: at + 1 < entries.length ? at + 1 : null,
    };
  },
  listBaseCommentsForExport: async () =>
    page({
      ...{ id: id(80), body: "Gut", createdAt: AT, editedAt: null },
      author: {
        type: "agent",
        tokenName: "Helfer",
        account: { id: BEN, name: "Ben" },
      },
    }),
  getBaseTargetNames: async () => ({
    tables: new Map([
      [ELSEWHERE, { name: "Kunden", baseId: id(8), baseName: "Verkauf" }],
    ]),
    fields: new Map([[id(9), "Kontakt"]]),
    options: new Map([[id(91), "Stamm"]]),
  }),
  getAccountNames: async (_actor: unknown, ids: string[]) =>
    new Map(ids.filter((one) => one === ADA).map((one) => [one, "Ada"])),
}));
vi.mock("@/lib/files", () => ({
  getFilesForArchive: async (_a: unknown, ids: string[], scope: string) =>
    scope === "own" && ids.includes(OWN_FILE)
      ? [{ id: OWN_FILE, name: "Um/schlag.txt", sha256: "0".repeat(64) }]
      : [],
}));

const { readBaseDocument } = await import("./base");
async function written(): Promise<Buffer> {
  const document = await readBaseDocument(ACTOR, BASE, new Date(AT));
  return buffer(Readable.from(blocks(jsonText(document))));
}
const read = async () => JSON.parse((await written()).toString());

beforeEach(() => {
  fields = [field(10, "text")];
  entries = [];
});

it("is null for a base that is not there", async () => {
  expect(await readBaseDocument(ACTOR, id(99), new Date(AT))).toBeNull();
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
      hasComments: true,
    }),
    entry(21),
  ];
  const bytes = await written();
  const document = JSON.parse(bytes.toString());
  expect(baseFormatSchema.safeParse(document).error).toBeUndefined();
  expect(document).toMatchObject({
    format: "buketz-base",
    exportedAt: AT,
    source: `buketz:${BASE}`,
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
    files: [
      {
        id: OWN_FILE,
        path: `files/${OWN_FILE}/Um-schlag.txt`,
        sha256: "0".repeat(64),
      },
      { id: OTHER_FILE, path: null },
    ],
  });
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
      attachments: [OWN_FILE],
      hiddenAttachments: 2,
      comments: [
        {
          ...{ id: id(80), author: BEN, agent: "Helfer", body: "Gut" },
          ...{ createdAt: AT, editedAt: null },
        },
      ],
    },
    {
      id: id(21),
      values: Object.fromEntries(fields.map((one) => [one.id, null])),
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
      [id(13)]: ["Ada"],
      [id(14)]: ["Stamm"],
    },
    hidden: { [id(11)]: 1, [id(12)]: 3, [id(13)]: 1 },
    more: { [id(13)]: 7 },
  });
  expect(table.entries[0].values).not.toHaveProperty(id(12));
});

it("writes a formula with its text and the type of its results", async () => {
  const formula = (n: number, result: object, text: string | null = "1") =>
    field(n, "formula", {
      formula: { text, stored: text, result: result as never, kept: true },
    });
  fields = [
    field(10, "text"),
    formula(11, { kind: "number", format: { kind: "percent" } }, "{A} / 2"),
    formula(12, { kind: "boolean" }),
    formula(13, { kind: "date", time: false }),
    formula(14, { kind: "text" }, null),
  ];
  entries = [
    entry(20, { values: { [id(11)]: 0.5 } }),
    entry(21, { notCalculated: [id(12)] }),
  ];
  const document = await read();
  expect(baseFormatSchema.safeParse(document).error).toBeUndefined();
  const [table] = document.tables;
  expect(table.fields).toMatchObject([
    {},
    { type: "number", formula: "{A} / 2", format: { kind: "percent" } },
    { type: "checkbox" },
    { type: "date" },
    { type: "text", sourceType: "formula" },
  ]);
  expect(table.fields[4]).not.toHaveProperty("formula");
  // An error or something hidden is no empty value.
  expect(table.entries[0].values).toEqual({ [id(10)]: null, [id(11)]: 0.5 });
  expect(table.entries[0]).not.toHaveProperty("notCalculated");
  expect(table.entries[1]).toMatchObject({
    values: { [id(10)]: null },
    notCalculated: [id(12)],
  });
});

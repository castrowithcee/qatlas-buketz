import { describe, expect, it } from "vitest";
import {
  compareEntry,
  valueContext,
  type CurrentEntry,
  type LinkedEntry,
} from "./compare";
import type { ComparedBaseItem } from "./comparison";
import { countBaseEntry, nothingCounted, reconcileBaseEntry } from "./count";
import type { ResolvedFile } from "./files";
import {
  archivedEntrySchema,
  entrySchema,
  type BaseStructure,
  type SourceField,
  type SourceTable,
} from "./format";
import {
  originKey,
  resolveBaseMapping,
  type BaseTargets,
  type TargetField,
} from "./mapping";
import {
  changedEntry,
  fieldMoves,
  linkLists,
  newEntry,
  problem,
  toObject,
} from "./plan";
import { lateSettings } from "./structure";

const instance = new URL("https://qatlas-one.test");

const target = (
  id: string,
  type: TargetField["type"],
  more: Partial<TargetField> = {},
): TargetField => ({
  id: `f-${id}`,
  name: id,
  type,
  required: false,
  hasDefault: false,
  link: null,
  options: [],
  ...more,
});
const toDevices = (id: string, multiple: boolean, otherSideId?: string) =>
  target(id, "link", {
    link: { multiple, tableId: "t", otherSideId: otherSideId ?? null },
  });
const link = (multiple: boolean): Partial<SourceField> => ({
  link: { kind: "entry", multiple, table: "T" },
});

const FIELDS: SourceField[] = [
  { id: "name", name: "name", type: "text" },
  {
    id: "state",
    name: "state",
    type: "single_select",
    options: [
      { id: "1", name: "Gut" },
      { id: "2", name: "Alt", active: false },
    ],
    defaultValue: "1",
    required: true,
  },
  { id: "parts", name: "parts", type: "link", ...link(true) },
  { id: "owner", name: "owner", type: "link", ...link(false) },
  { id: "sum", name: "sum", type: "number", formula: "a + b" },
];
const TARGETS: TargetField[] = [
  target("name", "text"),
  target("state", "single_select", {
    options: [
      { id: "o1", name: "Gut", active: true },
      { id: "o2", name: "Alt", active: true },
    ],
  }),
  toDevices("parts", true),
  toDevices("owner", false),
  target("sum", "text"),
];

function setup(fields: TargetField[] = TARGETS) {
  const table: SourceTable = {
    id: "T",
    name: "T",
    fields: FIELDS,
    entryCount: 1,
  };
  const structure: BaseStructure = {
    base: { name: "B" },
    persons: [],
    files: [],
    ignored: [],
    notTaken: [],
    tables: [table],
  };
  const to: BaseTargets = {
    tables: [{ id: "t", name: "T", fields }],
    persons: [],
    origins: new Map(),
  };
  const plan = resolveBaseMapping(structure, [], to);
  return { structure, to, plan, table: plan.tables.get("T")! };
}

/** An uploaded entry with these values beside the one in the base. */
function compared(
  values: Record<string, unknown>,
  {
    current,
    linked = {},
    fields,
  }: {
    current?: CurrentEntry["values"];
    linked?: Record<string, LinkedEntry[]>;
    fields?: TargetField[];
  } = {},
) {
  const { structure, plan, table } = setup(fields);
  const data = entrySchema.parse({ id: "1", values });
  const entry = current
    ? { id: "e1", description: "", version: 3, values: current }
    : null;
  const links = new Map(Object.entries(linked));
  const item: ComparedBaseItem = {
    number: 1,
    table: "T",
    data,
    version: entry?.version ?? null,
    current: entry,
    linked: links,
    ...compareEntry(table, data, entry, links, {
      ...valueContext(plan, structure),
      instance,
    }),
  };
  return { item, table, plan };
}
const to = (originId: string, entryId: string | null = `e-${originId}`) => ({
  originId,
  entryId,
  state: "ok" as const,
});

describe("the order of added fields", () => {
  it("is that of the source behind what stands in front", () => {
    // The first one names the entries, the others were added in another order.
    expect(fieldMoves(["n", "b", "c", "a"], ["a", "b", "c"])).toEqual([
      { id: "a", after: "n" },
    ]);
    expect(
      fieldMoves(["old", "older", "x", "z", "y"], ["x", "y", "z"]),
    ).toEqual([{ id: "y", after: "x" }]);
  });

  it("needs no move when it is right already", () => {
    expect(fieldMoves(["n", "a", "b"], ["a", "b"])).toEqual([]);
    expect(fieldMoves(["n"], [])).toEqual([]);
    // The one in front stays there, wherever the source has it.
    expect(fieldMoves(["n", "a"], ["a", "n"])).toEqual([]);
  });
});

describe("a new entry", () => {
  it("gets its values, no default and its links later", () => {
    const { item, table } = compared(
      { name: "Bohrer", state: null, parts: ["2"], sum: 3 },
      {
        linked: { parts: [to("2")] },
        fields: TARGETS.map((field) =>
          field.id === "f-state" ? { ...field, hasDefault: true } : field,
        ),
      },
    );
    expect(newEntry(table, item)).toEqual({
      values: { "f-name": "Bohrer", "f-state": null, "f-sum": "3" },
      description: undefined,
      hasAttachments: false,
      hasLinks: true,
      problems: [],
    });
  });

  it("tells what has no place in the base", () => {
    const { item, table } = compared(
      { name: "Bohrer", state: "2", owner: ["2"], sum: 3 },
      {
        linked: { owner: [to("2")] },
        fields: [
          target("name", "text"),
          target("state", "single_select", {
            options: [{ id: "o1", name: "Gut", active: true }],
          }),
        ],
      },
    );
    expect(newEntry(table, item)).toEqual({
      values: { "f-name": "Bohrer" },
      description: undefined,
      hasAttachments: false,
      hasLinks: false,
      problems: [
        problem("not_created", "state"),
        problem("not_created", "owner"),
        problem("not_created", "sum"),
      ],
    });
  });
});

describe("the links of an entry", () => {
  it("of a new one join those that others added", () => {
    const { item, table } = compared(
      { parts: ["2", "3", "4"], owner: ["2"] },
      {
        current: { "f-parts": ["x", "e-3"], "f-owner": ["x"] },
        linked: {
          parts: [to("2"), to("3"), to("4", null)],
          owner: [to("2")],
        },
      },
    );
    const { lists, problems } = linkLists(table, item, false);
    expect(Object.fromEntries(lists)).toEqual({
      "f-parts": ["e-2", "e-3", "x"],
    });
    expect(problems).toEqual([
      problem("missing_link", "parts", { references: ["4"] }),
      problem("conflict", "owner"),
    ]);
  });

  it("are not written when they are right already", () => {
    const { item, table } = compared(
      { parts: ["2", "3"] },
      {
        current: { "f-parts": ["e-2", "e-3"] },
        linked: { parts: [to("2"), to("3")] },
      },
    );
    expect(linkLists(table, item, false).lists.size).toBe(0);
  });

  it("of an overwritten one first lose what the source does not have", () => {
    const { item, table } = compared(
      { name: "Neu", parts: ["2", "3"], owner: [] },
      {
        current: {
          "f-name": "Alt",
          "f-parts": ["x", "e-2"],
          "f-owner": ["y"],
        },
        linked: { parts: [to("2"), to("3")] },
      },
    );
    expect(changedEntry(table, item)).toEqual({
      values: { "f-name": "Neu", "f-parts": ["e-2"], "f-owner": [] },
      description: undefined,
      hasAttachments: false,
      hasLinks: true,
      problems: [],
    });
    expect(Object.fromEntries(linkLists(table, item, true).lists)).toEqual({
      "f-parts": ["e-2", "e-3"],
      "f-owner": [],
    });
  });
});

describe("what an execution goes by", () => {
  it("stays as the preview had it when names change", () => {
    const { structure, to: targets, plan } = setup();
    const frozen = plan.entries.map(toObject);
    const renamed: BaseTargets = {
      ...targets,
      tables: [
        { id: "other", name: "T", fields: [] },
        {
          ...targets.tables[0]!,
          name: "Umbenannt",
          fields: TARGETS.map((field) => ({
            ...field,
            name: `${field.name} neu`,
            // Taken out of use, but still what the preview found.
            options: field.options.map((o) => ({ ...o, active: false })),
          })),
        },
      ],
      origins: new Map([[originKey("table", null, null, "T"), "other"]]),
    };
    expect(
      resolveBaseMapping(structure, frozen, renamed).entries.map(toObject),
    ).toEqual(frozen);
  });

  it("leaves settings that would hold up entries for the end", () => {
    const { structure, plan, table } = setup();
    const context = valueContext(plan, structure);
    const state = table.fields.get("state")!;
    expect(lateSettings(state, null, context)).toEqual({
      required: true,
      defaultValue: "o1",
    });
    expect(lateSettings(state, "2", context)).toEqual({ active: false });
    expect(lateSettings(state, "1", context)).toEqual({});
    expect(lateSettings(table.fields.get("parts")!, null, context)).toEqual({});
    const without = setup([target("name", "text")]);
    expect(
      lateSettings(
        without.table.fields.get("state")!,
        null,
        valueContext(without.plan, structure),
      ).defaultValue,
    ).toBeNull();
  });
});

describe("the reconciliation", () => {
  const count = (
    values: Record<string, unknown>,
    more: Parameters<typeof compared>[1],
  ) => {
    const { item, plan, table } = compared(values, more);
    const total = nothingCounted(plan);
    const result = reconcileBaseEntry(item);
    countBaseEntry(total, table, item, result);
    return { result, total };
  };
  const linked = { parts: [to("2")] };

  it("is the same on both sides once everything has arrived", () => {
    const { result, total } = count(
      { name: "Bohrer", state: null, parts: ["2"], sum: 3 },
      {
        // The source says nothing about owner.
        current: {
          "f-name": "Bohrer",
          "f-parts": ["e-2"],
          "f-sum": "3",
          "f-owner": ["x"],
        },
        linked,
      },
    );
    expect(result.outcome).toBe("complete");
    expect(total).toMatchObject({
      entries: { source: 1, base: 1, different: 0, missing: 0 },
      values: { source: 2, base: 2 },
      links: { source: 1, base: 1 },
    });
    expect(
      total.tables[0]!.fields.map(({ source, base }) => [source, base]),
    ).toEqual([
      [1, 1],
      [0, 0],
      [1, 1],
      [0, 0],
      [1, 1],
    ]);
  });

  it("tells what is missing and what differs", () => {
    expect(count({ name: "Bohrer", parts: ["2"] }, { linked })).toMatchObject({
      result: { outcome: "missing", entryId: null },
      total: {
        entries: { source: 1, base: 0, missing: 1 },
        values: { source: 1, base: 0 },
        links: { source: 1, base: 0 },
      },
    });
    const lost = count(
      { name: "Bohrer", state: "weg" },
      { current: { "f-name": "Bohrer" } },
    );
    expect(lost.result).toMatchObject({
      outcome: "different",
      changes: [],
      exceptions: [{ reason: "unknown_option" }],
    });
    expect(lost.total).toMatchObject({
      values: { source: 2, base: 1 },
      exceptions: 1,
    });
  });
});

describe("the files of an entry", () => {
  const table: SourceTable = {
    ...{ id: "T", name: "T", entryCount: 1 },
    fields: [{ id: "pics", name: "pics", type: "file" }],
  };
  const structure: BaseStructure = {
    ...{ base: { name: "B" }, persons: [], files: [], folders: [] },
    ...{ ignored: [], notTaken: [], tables: [table] },
  };
  const plan = resolveBaseMapping(structure, [], {
    tables: [{ id: "t", name: "T", fields: [target("pics", "file")] }],
    ...{ persons: [], origins: new Map() },
  });
  const files = new Map<string, ResolvedFile>([
    ["1", { state: "same", name: "1", fileId: "f1" }],
    ["2", { state: "new", name: "2", fileId: null }],
    ["3", { state: "different", name: "3", fileId: "f3" }],
  ]);
  const item = (
    pics: string[],
    attached: string[],
    current: Pick<CurrentEntry, "values" | "attachments"> | null,
  ): ComparedBaseItem => {
    const data = archivedEntrySchema.parse({
      ...{ id: "1", values: { pics } },
      attachments: { files: attached, hidden: 0, unavailable: 0 },
    });
    const entry = current && {
      id: "e",
      description: "",
      version: 1,
      ...current,
    };
    const linked = new Map<string, LinkedEntry[]>();
    return {
      ...{ number: 1, table: "T", data, version: 1, current: entry, linked },
      ...compareEntry(
        plan.tables.get("T")!,
        data,
        entry,
        linked,
        { ...valueContext(plan, structure), instance },
        files,
      ),
    };
  };
  const at = plan.tables.get("T")!;

  it("that could not be created are told and the others come", () => {
    expect(newEntry(at, item(["1", "2"], ["2"], null))).toMatchObject({
      values: { "f-pics": ["f1"] },
      hasAttachments: true,
      problems: [problem("missing_file", "pics", { references: ["2"] })],
    });
  });

  it("keep their list when only the content of one changes", () => {
    const own = item(["1", "3"], [], {
      ...{ values: { "f-pics": ["f1", "f3"] }, attachments: [] },
    });
    expect(own.outcome).toBe("different");
    expect(changedEntry(at, own)).toMatchObject({
      ...{ values: { "f-pics": ["f1", "f3"] }, problems: [] },
      hasAttachments: false,
    });
  });

  it("count at every place that names them", () => {
    const own = item(["1", "3"], ["1", "2"], {
      ...{ values: { "f-pics": ["f1"] }, attachments: ["f1"] },
    });
    const total = nothingCounted(plan);
    countBaseEntry(total, at, own, reconcileBaseEntry(own));
    expect(total).toMatchObject({
      files: { source: 4, base: 2 },
      values: { source: 0, base: 0 },
      tables: [{ fields: [{ source: 2, base: 1 }] }],
    });
  });
});

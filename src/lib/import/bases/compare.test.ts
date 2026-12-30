import { describe, expect, it } from "vitest";
import type { BaseFieldType } from "@/lib/fields/value";
import {
  compareEntry,
  countExceptions,
  valueContext,
  type CurrentEntry,
  type LinkedEntry,
} from "./compare";
import type { ResolvedFile } from "./files";
import {
  archivedEntrySchema,
  entrySchema,
  type SourceField,
  type SourceTable,
  type SourceValue,
} from "./format";
import {
  resolveBaseMapping,
  type BaseDecision,
  type TargetField,
} from "./mapping";

const instance = new URL("https://qatlas-one.test");

const files = [
  { id: "d1", name: "Bild.jpg", address: "https://quelle.test/1" },
  { id: "d2", name: "Plan.pdf" },
];
const persons = [
  { id: "p1", name: "Erika" },
  { id: "p2", name: "Fremd" },
];
const target = (
  id: string,
  type: BaseFieldType,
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

/** Compares an entry with values of these fields; without fields of the base its table is new. */
function compare(
  fields: Omit<SourceField, "name">[],
  data: Record<string, unknown>,
  {
    to,
    current,
    links = {},
    decisions = [],
    resolved,
  }: {
    /** Of an archive. */
    resolved?: Record<string, Omit<ResolvedFile, "name">>;
    to?: TargetField[];
    current?: Partial<CurrentEntry>;
    links?: Record<string, LinkedEntry[]>;
    decisions?: BaseDecision[];
  } = {},
) {
  const table: SourceTable = {
    id: "T",
    name: "T",
    fields: fields.map((field) => ({ ...field, name: field.id })),
    entryCount: 1,
  };
  const structure = {
    ...{ tables: [table], persons, files },
    ...(resolved && { folders: [] }),
  };
  const plan = resolveBaseMapping(structure, decisions, {
    tables: to ? [{ id: "t", name: "T", fields: to }] : [],
    persons: [{ id: "u1", name: "Erika" }],
    origins: new Map(),
  });
  const compared = compareEntry(
    plan.tables.get("T")!,
    archivedEntrySchema.parse({ id: "1", ...data }),
    current
      ? { id: "e", description: "", version: 1, values: {}, ...current }
      : null,
    new Map(Object.entries(links)),
    { ...valueContext(plan, structure), instance },
    new Map(
      Object.entries(resolved ?? {}).map(([id, file]) => [
        id,
        { ...file, name: `${id}.txt` },
      ]),
    ),
  );
  return { ...compared, values: Object.fromEntries(compared.values) };
}
/** What one value becomes in a new field, and why something of it does not come. */
const one = (
  field: Partial<SourceField> & { type: string },
  raw: SourceValue,
) => {
  const { values, exceptions } = compare([{ id: "x", ...field }], {
    values: { x: raw },
  });
  return [values.x, ...exceptions.map(({ reason }) => reason)];
};

describe("a value", () => {
  const options = [
    { id: "o1", name: "Rot" },
    { id: "o2", name: "Blau" },
  ];
  it.each<[Partial<SourceField> & { type: string }, SourceValue, unknown[]]>([
    [{ type: "text" }, "  a ", ["  a "]],
    [{ type: "text" }, 1.5, ["1,5"]],
    [{ type: "number" }, 0, [0]],
    [{ type: "number" }, "viel", [undefined, "invalid_value"]],
    [{ type: "date" }, "2026-02-30", [undefined, "invalid_value"]],
    [{ type: "checkbox" }, false, [false]],
    [{ type: "url" }, "javascript:x", [undefined, "invalid_value"]],
    [{ type: "text" }, " ", [null]],
    [{ type: "single_select", options }, "o1", [{ originId: "o1" }]],
    [
      { type: "single_select", options },
      ["o1", "o2"],
      [undefined, "invalid_value"],
    ],
    [
      { type: "multi_select", options },
      ["o2", "x", "o2"],
      [[{ originId: "o2" }], "unknown_option"],
    ],
    [{ type: "multi_select", options }, ["x"], [undefined, "unknown_option"]],
    [{ type: "person" }, "p1", ["u1"]],
    [{ type: "person" }, "p2", [undefined, "not_mapped"]],
    [{ type: "person" }, "p3", [undefined, "unknown_person"]],
    [{ type: "number", formula: "1/2" }, 0.5, ["0,5"]],
    [{ type: "rating" }, 4, ["4"]],
    [
      { type: "file" },
      ["d1", "d2", "d3"],
      ["Bild.jpg (https://quelle.test/1)\nPlan.pdf\nd3", "unknown_file"],
    ],
    [
      { type: "link", link: { kind: "task", multiple: true } },
      [{ id: "1", name: "Streichen" }, { name: "Bauen" }],
      ["Streichen, Bauen", "outside_link"],
    ],
    [{ type: "created_at" }, "2026-03-01T23:30:00.000Z", ["2026-03-01"]],
    [{ type: "created_by" }, "p2", ["Fremd"]],
  ])("%j %j comes as %j", (field, raw, expected) => {
    expect(one(field, raw)).toEqual(expected);
  });

  it("does not hold up the others and is told with field and reason", () => {
    const { values, exceptions, outcome } = compare(
      [
        { id: "a", type: "text" },
        { id: "n", type: "number" },
      ],
      { values: { a: "A", n: "x".repeat(500) } },
    );
    expect(outcome).toBe("new");
    expect(values).toEqual({ a: "A" });
    expect(exceptions).toEqual([
      {
        field: "n",
        reason: "invalid_value",
        message: "Expected a number.",
        value: "x".repeat(200),
      },
    ]);
  });

  it("of a field that fills itself comes from the entry when it names none", () => {
    const { values } = compare(
      [
        { id: "am", type: "created_at" },
        { id: "von", type: "updated_by" },
      ],
      { createdAt: "2026-03-01T10:00:00+01:00", updatedBy: "p1" },
    );
    expect(values).toEqual({ am: "2026-03-01", von: "Erika" });
  });
});

describe("the comparison", () => {
  const fields = [
    { id: "a", type: "text" },
    { id: "n", type: "number" },
    {
      id: "m",
      type: "multi_select",
      options: [
        { id: "1", name: "Rot" },
        { id: "2", name: "Blau" },
        { id: "3", name: "Alt" },
      ],
    },
  ];
  const to = [
    target("a", "text", { required: true }),
    target("n", "number"),
    target("m", "multi_select", {
      options: [
        { id: "rot", name: "Rot", active: true },
        { id: "blau", name: "Blau", active: true },
      ],
    }),
  ];

  it("finds nothing where only what the source does not name is different", () => {
    expect(
      compare(
        fields,
        { values: { a: "A", m: ["2", "1"] } },
        {
          to,
          current: {
            values: { "f-a": "A", "f-n": 5, "f-m": ["rot", "blau"] },
            description: "Text",
          },
        },
      ),
    ).toMatchObject({ outcome: "same", changes: [], entryId: "e" });
  });

  it("tells what differs, an empty value included", () => {
    const { outcome, changes } = compare(
      fields,
      { description: "Neu", values: { a: "B", n: null, m: ["1", "3"] } },
      { to, current: { values: { "f-a": "A", "f-n": 0, "f-m": ["rot"] } } },
    );
    expect(outcome).toBe("different");
    expect(changes).toEqual([
      { field: "a", fieldId: "f-a", oldValue: "A", newValue: "B" },
      { field: "n", fieldId: "f-n", oldValue: 0, newValue: null },
      {
        field: "m",
        fieldId: "f-m",
        oldValue: ["rot"],
        newValue: ["rot", { originId: "3" }],
      },
      { field: null, fieldId: null, oldValue: "", newValue: "Neu" },
    ]);
  });

  it("refuses a new entry without a required value, and never empties one", () => {
    expect(compare(fields, { values: { n: 1 } }, { to })).toMatchObject({
      outcome: "invalid",
      exceptions: [{ field: "a", reason: "required" }],
    });
    expect(
      compare(
        fields,
        { values: { a: null } },
        { to, current: { values: { "f-a": "A" } } },
      ),
    ).toMatchObject({
      outcome: "same",
      exceptions: [{ field: "a", reason: "required" }],
    });
  });

  it("keeps an inactive option where it is and gives it to nobody else", () => {
    const inactive = [
      target("m", "multi_select", {
        options: [{ id: "rot", name: "Rot", active: false }],
      }),
    ];
    const plan = resolveBaseMapping(
      {
        tables: [
          {
            id: "T",
            name: "T",
            entryCount: 1,
            fields: [{ ...fields[2]!, name: "m" }],
          },
        ],
        persons: [],
      },
      [],
      {
        tables: [{ id: "t", name: "T", fields: inactive }],
        persons: [],
        origins: new Map([['["option","T","m","1"]', "rot"]]),
      },
    );
    const run = (values: CurrentEntry["values"]) =>
      compareEntry(
        plan.tables.get("T")!,
        entrySchema.parse({ id: "1", values: { m: ["1"] } }),
        { id: "e", description: "", version: 1, values },
        new Map(),
        { ...valueContext(plan, { persons: [], files: [] }), instance },
      );
    expect(run({ "f-m": ["rot"] })).toMatchObject({
      outcome: "same",
      exceptions: [],
    });
    expect(run({})).toMatchObject({
      outcome: "same",
      exceptions: [{ reason: "inactive_option", value: "Rot" }],
    });
  });
});

describe("links", () => {
  const field = (multiple: boolean) => ({
    id: "l",
    type: "link",
    link: { kind: "entry" as const, multiple, table: "T" },
  });
  const linked = (
    originId: string,
    entryId: string | null = null,
    state: LinkedEntry["state"] = "ok",
  ) => ({ originId, entryId, state });

  it("name entries that are there and those that come with the import", () => {
    const { values, exceptions } = compare(
      [field(true)],
      { values: { l: ["1", "2", "3", "4"] }, hidden: { l: 2 } },
      {
        links: {
          l: [
            linked("1", "e1"),
            linked("2"),
            linked("3", null, "missing"),
            linked("4", null, "taken"),
          ],
        },
      },
    );
    expect(values).toEqual({ l: ["e1", { originId: "2" }] });
    expect(exceptions.map(({ reason, value }) => [reason, value])).toEqual([
      ["hidden", 2],
      ["missing_link", "3"],
      ["link_taken", "4"],
    ]);
  });

  it("are the same in another order, and an empty list removes them", () => {
    const to = [
      target("l", "link", {
        link: { multiple: true, tableId: "t", otherSideId: null },
      }),
    ];
    const current = { values: { "f-l": ["e1", "e2"] } };
    expect(
      compare(
        [field(true)],
        { values: { l: ["2", "1"] } },
        {
          to,
          current,
          links: { l: [linked("2", "e2"), linked("1", "e1")] },
        },
      ).outcome,
    ).toBe("same");
    expect(
      compare([field(true)], { values: { l: [] } }, { to, current }).changes,
    ).toEqual([
      { field: "l", fieldId: "f-l", oldValue: ["e1", "e2"], newValue: [] },
    ]);
    // None of them is there, which says nothing about those of the base.
    expect(
      compare(
        [field(true)],
        { values: { l: ["9"] } },
        {
          to,
          current,
          links: { l: [linked("9", null, "missing")] },
        },
      ),
    ).toMatchObject({ outcome: "same", exceptions: [{ value: "9" }] });
  });

  it("are refused when the field takes one", () => {
    expect(
      compare(
        [field(false)],
        { values: { l: ["1", "2"] } },
        {
          links: { l: [linked("1", "e1"), linked("2")] },
        },
      ),
    ).toMatchObject({
      values: {},
      exceptions: [{ reason: "too_many_links", value: 2 }],
    });
  });
});

describe("files of an archive", () => {
  const field = { id: "x", type: "file" };
  const to = [target("x", "file")];
  const resolved = {
    new: { state: "new", fileId: null },
    same: { state: "same", fileId: "s" },
    different: { state: "different", fileId: "d" },
    gone: { state: "missing_file", fileId: null },
    kept: { state: "damaged_file", fileId: "k" },
    away: { state: "unavailable_file", fileId: null },
  } as const;
  const values = (x: SourceValue, more: object = {}) => ({
    values: { x },
    ...more,
  });
  const summary = ({
    values: { x },
    changes,
    exceptions,
  }: ReturnType<typeof compare>) => ({
    x,
    changes: changes.map(({ oldValue, newValue }) => [oldValue, newValue]),
    exceptions: exceptions.map(({ reason, value }) => [reason, value]),
  });

  it("come to a new entry, without those whose content does not", () => {
    expect(
      summary(
        compare([field], values(["new", "same", "same", "gone", "zz"]), {
          resolved,
        }),
      ),
    ).toEqual({
      x: [{ originId: "new" }, "s"],
      changes: [],
      exceptions: [
        ["missing_file", "gone.txt"],
        ["unknown_file", "zz"],
      ],
    });
    expect(
      summary(compare([field], values(["gone"]), { resolved })).x,
    ).toBeUndefined();
  });

  it("tell of another content without changing the list", () => {
    expect(
      summary(
        compare([field], values(["same", "different"]), {
          ...{ resolved, to },
          current: { values: { "f-x": ["s", "d"] } },
        }),
      ),
    ).toEqual({
      x: ["s", "d"],
      changes: [
        [
          ["s", "d"],
          ["s", { originId: "different" }],
        ],
      ],
      exceptions: [],
    });
  });

  it.each([
    ["missing", values(["same", "gone"]), ["missing_file"]],
    ["not seen here", values(["same", "away"]), ["unavailable_file"]],
    ["hidden", values(["same"], { hidden: { x: 1 } }), ["hidden"]],
    ["in the trash there", values(["same"], { unavailable: { x: 1 } }), []],
  ])("never take away what is there for one that is %s", (_, data, reasons) => {
    const { x, changes, exceptions } = summary(
      compare([field], data, {
        ...{ resolved, to },
        current: { values: { "f-x": ["other", "s"] } },
      }),
    );
    expect(x).toEqual(["s", "other"]);
    // The order alone makes no difference.
    expect(changes).toEqual([]);
    expect(exceptions.map(([reason]) => reason)).toEqual(reasons);
  });

  it("keep one whose content is damaged now, and lose one that the source dropped", () => {
    expect(
      summary(
        compare([field], values(["kept"]), {
          ...{ resolved, to },
          current: { values: { "f-x": ["k", "other"] } },
        }),
      ),
    ).toEqual({
      x: ["k"],
      changes: [[["k", "other"], ["k"]]],
      exceptions: [["damaged_file", "kept.txt"]],
    });
  });

  it("are too many for one entry all together", () => {
    const ids = Array.from({ length: 101 }, (_, i) => `n${i}`);
    const many = Object.fromEntries(ids.map((id) => [id, resolved.new]));
    expect(summary(compare([field], values(ids), { resolved: many }))).toEqual({
      x: undefined,
      changes: [],
      exceptions: [["too_many_files", 101]],
    });
  });

  it("are attached to the entry itself, which stands beside its description", () => {
    const attachments = {
      ...{ files: ["same", "new"], hidden: 2, unavailable: 0 },
    };
    const compared = compare(
      [field],
      { values: {}, description: "neu", attachments },
      { resolved, to, current: { attachments: ["other"] } },
    );
    expect(compared.attachments).toEqual(["s", { originId: "new" }, "other"]);
    expect(compared.changes).toMatchObject([
      { field: null, oldValue: "", newValue: "neu" },
      { field: null, oldValue: ["other"], newValue: compared.attachments },
    ]);
    expect(compared.exceptions).toMatchObject([
      { field: null, reason: "hidden", value: 2 },
    ]);
  });
});

describe("an entry with very many exceptions", () => {
  it("lists a hundred and counts the rest", () => {
    const options = [{ id: "o1", name: "Rot" }];
    const { exceptions } = compare(
      [{ id: "x", type: "multi_select", options }],
      { values: { x: Array.from({ length: 250 }, (_, n) => `un-${n}`) } },
    );
    expect(exceptions).toHaveLength(101);
    expect(exceptions.at(-1)).toMatchObject({
      reason: "more_exceptions",
      value: 150,
    });
    expect(countExceptions(exceptions)).toBe(250);
  });
});

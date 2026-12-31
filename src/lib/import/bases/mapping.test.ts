import { describe, expect, it } from "vitest";
import type { BaseFieldType } from "@/lib/fields/value";
import type { SourceField, SourceTable } from "./format";
import {
  changeBaseDecisions,
  newTexts,
  originKey,
  resolveBaseMapping,
  suggestedType,
  type BaseDecision,
  type BasePlan,
  type BaseTargets,
  type TargetField,
  type TargetTable,
} from "./mapping";

const field = (
  id: string,
  type = "text",
  more: Partial<SourceField> = {},
): SourceField => ({ id, name: id, type, ...more });
const link = (id: string, table: string, otherSide?: string, multiple = true) =>
  field(id, "link", {
    link: { kind: "entry", multiple, table, otherSide },
  });
const table = (id: string, fields: SourceField[]): SourceTable => ({
  id,
  name: id,
  fields,
  entryCount: 0,
});
const target = (
  id: string,
  type: BaseFieldType = "text",
  more: Partial<TargetField> = {},
): TargetField => ({
  id,
  name: id,
  type,
  required: false,
  hasDefault: false,
  link: null,
  options: [],
  ...more,
});
const linkTarget = (id: string, tableId: string, otherSideId?: string) =>
  target(id, "link", {
    link: { multiple: true, tableId, otherSideId: otherSideId ?? null },
  });
const targets = (
  tables: TargetTable[] = [],
  origins: [string, string][] = [],
  persons: BaseTargets["persons"] = [],
): BaseTargets => ({ tables, persons, origins: new Map(origins) });
const decide = (
  kind: BaseDecision["kind"],
  source: string,
  more: Partial<BaseDecision>,
): BaseDecision => ({
  kind,
  table: null,
  field: null,
  source,
  action: more.target ? "existing" : "skip",
  target: null,
  type: null,
  ...more,
});
const resolve = (
  tables: SourceTable[],
  to: BaseTargets,
  decisions: BaseDecision[] = [],
  persons: { id: string; name: string }[] = [],
) => resolveBaseMapping({ tables, persons }, decisions, to);
const shown = ({ entries }: BasePlan) =>
  entries.map(({ source, action, target: to, because }) =>
    [source, action, to, because].filter((part) => part !== null).join(" "),
  );

describe("tables and fields", () => {
  const source = [table("Kunden", [field("Name"), field("Alter", "number")])];

  it("become new in an empty base", () => {
    const plan = resolve(source, targets());
    expect(shown(plan)).toEqual([
      "Kunden new none",
      "Name new none",
      "Alter new none",
    ]);
    expect(plan.entries.map(({ type }) => type)).toEqual([
      null,
      "text",
      "number",
    ]);
    expect(plan.tables.get("Kunden")!.nameField).toBe("Name");
  });

  it("go by origin before the same name, and one target takes one source", () => {
    const to = targets(
      [
        { id: "t1", name: "Kunden", fields: [] },
        {
          id: "t2",
          name: "Umbenannt",
          fields: [target("Name"), target("f2"), target("Alter", "number")],
        },
      ],
      [
        [originKey("table", null, null, "Kunden"), "t2"],
        [originKey("field", "Kunden", null, "Name"), "f2"],
        // Gone since then.
        [originKey("field", "Kunden", null, "Alter"), "f9"],
      ],
    );
    expect(shown(resolve([...source, table("KUNDEN", [])], to))).toEqual([
      "Kunden existing t2 origin",
      "Name existing f2 origin",
      "Alter existing Alter name",
      "KUNDEN existing t1 name",
    ]);
  });

  it("never go into a field with files, as only their names come", () => {
    const to = targets([
      {
        id: "t",
        name: "Kunden",
        fields: [target("Name"), target("Bild", "file")],
      },
    ]);
    const files = [table("Kunden", [field("Name"), field("Bild", "file")])];
    const into = decide("field", "Bild", { table: "Kunden", target: "Bild" });
    for (const decisions of [[], [into]]) {
      expect(resolve(files, to, decisions).entries[2]).toMatchObject({
        action: "new",
        type: "text",
        notices: ["files"],
      });
    }
  });

  it("take files from an archive, and keep doing so when the names come alone", () => {
    const own = [table("Kunden", [field("Name"), field("Bild", "file")])];
    const plan = (to: BaseTargets, folders?: []) =>
      resolveBaseMapping({ tables: own, persons: [], folders }, [], to)
        .entries[2];
    const there: TargetTable = {
      id: "t",
      name: "Kunden",
      fields: [target("Name"), target("Bild", "file")],
    };
    expect(plan(targets(), [])).toMatchObject({
      ...{ action: "new", type: "file", notices: [] },
    });
    expect(plan(targets([there]), [])).toMatchObject({
      ...{ action: "existing", target: "Bild" },
    });
    const origins: [string, string][] = [
      [originKey("table", null, null, "Kunden"), "t"],
      [originKey("field", "Kunden", null, "Bild"), "Bild"],
    ];
    expect(plan(targets([there], origins))).toMatchObject({
      ...{ action: "existing", target: "Bild", notices: [] },
    });
  });

  it("take no field of the same name with another type", () => {
    const to = targets([
      { id: "t", name: "Kunden", fields: [target("Name"), target("Alter")] },
    ]);
    expect(shown(resolve(source, to))[2]).toBe("Alter new none");
    // Somebody may want it as text all the same.
    expect(
      shown(
        resolve(source, to, [
          decide("field", "Alter", { table: "Kunden", target: "Alter" }),
        ]),
      )[2],
    ).toBe("Alter existing Alter decision");
  });

  it("leave out everything in a table that is left out, and what leads there", () => {
    const plan = resolve(
      [
        table("A", [field("Name"), link("zu B", "B"), link("zu A", "A")]),
        table("B", [field("Name"), link("zu A", "A")]),
      ],
      targets(),
      [decide("table", "B", { action: "skip" })],
    );
    expect(shown(plan)).toEqual([
      "A new none",
      "Name new none",
      "zu B skip none",
      "zu A new none",
      "B skip decision",
      "Name skip none",
      "zu A skip none",
    ]);
    expect(plan.entries[2]!.notices).toEqual(["target_left_out"]);
  });
});

describe("links", () => {
  const both = [
    table("A", [field("Name"), link("bs", "B", "as")]),
    table("B", [field("Name"), link("as", "A", "bs")]),
  ];

  it("lead to the same table as in the source, or become new", () => {
    const fields = [target("Name"), linkTarget("bs", "x")];
    const to = targets([
      { id: "a", name: "A", fields },
      { id: "b", name: "B", fields: [target("Name")] },
    ]);
    expect(shown(resolve(both, to))[2]).toBe("bs new none");
    fields[1] = linkTarget("bs", "b");
    expect(shown(resolve(both, to))[2]).toBe("bs existing bs name");
  });

  it("find the field of the other side", () => {
    const to = targets([
      {
        id: "a",
        name: "A",
        fields: [target("Name"), linkTarget("bs", "b", "x")],
      },
      {
        id: "b",
        name: "B",
        fields: [target("Name"), linkTarget("x", "a", "bs")],
      },
    ]);
    const plan = resolve(both, to);
    expect(shown(plan).slice(2)).toEqual([
      "bs existing bs name",
      "B existing b name",
      "Name existing Name name",
      "as existing x other_side",
    ]);
    expect(plan.entries.flatMap(({ notices }) => notices)).toEqual([]);
  });

  it("tell when only one of the two sides is there", () => {
    const to = targets([
      { id: "a", name: "A", fields: [target("Name"), linkTarget("bs", "b")] },
      { id: "b", name: "B", fields: [target("Name")] },
    ]);
    const plan = resolve(both, to);
    expect(shown(plan)[5]).toBe("as new none");
    expect(plan.entries[2]!.notices).toEqual(["other_side_apart"]);
    expect(plan.entries[5]!.notices).toEqual(["other_side_apart"]);
  });

  it("out of the file become text", () => {
    const plan = resolve(
      [
        table("A", [
          field("Name"),
          field("Aufgabe", "link", { link: { kind: "task", multiple: true } }),
        ]),
      ],
      targets([
        {
          id: "a",
          name: "A",
          fields: [
            target("Aufgabe", "link", {
              link: { multiple: true, tableId: null, otherSideId: null },
            }),
          ],
        },
      ]),
    );
    expect(plan.entries[2]).toMatchObject({
      action: "new",
      type: "text",
      notices: ["outside_link"],
    });
  });
});

describe("types that Qatlas One does not have or fills itself", () => {
  it.each([
    [field("x", "number", { formula: "1+1" }), "text"],
    [field("x", "rating"), "text"],
    [field("x", "file"), "text"],
    [field("x", "button"), "button"],
    [field("x", "number", { formula: "1+1", ownFormula: true }), "formula"],
    [field("x", "created_at"), "date"],
    [field("x", "updated_by"), "text"],
    [field("x", "multi_select"), "multi_select"],
  ])("%j becomes %s", (source, type) => {
    expect(suggestedType(source)).toBe(type);
  });

  it("are told, with the formula in the description", () => {
    const plan = resolve(
      [
        table("A", [
          field("Summe", "number", {
            formula: "{a}+{b}",
            description: "Netto",
          }),
          field("Sterne", "rating", { sourceType: "rate" }),
          field("Am", "created_at"),
          field("Bild", "file"),
        ]),
      ],
      targets(),
    );
    expect(plan.entries.slice(1).map(({ notices }) => notices)).toEqual([
      ["formula"],
      ["unknown_type"],
      ["computed_type"],
      ["files"],
    ]);
    const fields = plan.tables.get("A")!.fields;
    expect(newTexts(fields.get("Summe")!.source).description).toBe(
      "Netto\n\nFormel in der Quelle: {a}+{b}",
    );
    expect(newTexts(fields.get("Sterne")!.source).description).toBe(
      "Typ in der Quelle: rate",
    );
  });

  it("have their names and descriptions cut where they are too long", () => {
    const { name, description, isShortened } = newTexts(
      field("x", "text", {
        name: `A\t${"b".repeat(150)}`,
        description: "c".repeat(3000),
      }),
    );
    expect([name.length, description.length, isShortened]).toEqual([
      100,
      2000,
      true,
    ]);
    expect(name.startsWith("A bb")).toBe(true);
    expect(newTexts(field("x")).isShortened).toBe(false);
  });

  it("read through a link as a lookup, as text when that does not come", () => {
    const lookup = (id: string, aggregation: "sum" | "count", read?: string) =>
      field(id, "lookup", { lookup: { link: "bs", aggregation, field: read } });
    const source = [
      table("A", [
        field("Name"),
        link("bs", "B"),
        lookup("Summe", "sum", "Tage"),
        lookup("Falsch", "sum", "Name"),
        lookup("Anzahl", "count"),
      ]),
      table("B", [field("Name"), field("Tage", "number")]),
    ];
    const types = (decisions: BaseDecision[] = []) => {
      const { fields } = resolve(source, targets(), decisions).tables.get("A")!;
      return ["Summe", "Falsch", "Anzahl"].map((id) => fields.get(id)!.type);
    };
    expect(types()).toEqual(["lookup", "text", "lookup"]);
    expect(
      types([decide("field", "Tage", { table: "B", action: "skip" })]),
    ).toEqual(["text", "text", "lookup"]);
    expect(
      types([decide("field", "bs", { table: "A", action: "skip" })]),
    ).toEqual(["text", "text", "text"]);
  });

  it("need a field in front that can name an entry", () => {
    const first = (fields: SourceField[]) => {
      const plan = resolve([table("A", fields)], targets());
      return [plan.tables.get("A")!.nameField, plan.entries[0]!.notices];
    };
    expect(first([field("Ja", "checkbox"), field("Nr", "number")])).toEqual([
      "Nr",
      [],
    ]);
    expect(first([field("Ja", "checkbox")])).toEqual([
      null,
      ["name_field_added"],
    ]);
  });
});

describe("options and persons", () => {
  const options = [
    { id: "1", name: "Gut" },
    { id: "2", name: "Alt" },
    { id: "3", name: "Neu" },
  ];
  const source = [
    table("A", [field("Name"), field("Zustand", "single_select", { options })]),
  ];
  const to = targets(
    [
      {
        id: "a",
        name: "A",
        fields: [
          target("Zustand", "multi_select", {
            options: [
              { id: "gut", name: "gut", active: true },
              { id: "alt", name: "Veraltet", active: false },
              { id: "neu", name: "Neu", active: false },
            ],
          }),
        ],
      },
    ],
    [[originKey("option", "A", "Zustand", "2"), "alt"]],
    [
      { id: "u1", name: "Erika" },
      { id: "u2", name: "Max" },
      { id: "u3", name: "Max" },
    ],
  );

  it("go by origin, also to an inactive one, and by the name of an active one", () => {
    const decision = decide("field", "Zustand", {
      table: "A",
      target: "Zustand",
    });
    expect(shown(resolve(source, to, [decision])).slice(3)).toEqual([
      "1 existing gut name",
      "2 existing alt origin",
      "3 new none",
    ]);
  });

  it("have persons only where one account has the name", () => {
    const persons = [
      { id: "p1", name: "erika" },
      { id: "p2", name: "Max" },
    ];
    expect(shown(resolve([], to, [], persons))).toEqual([
      "p1 existing u1 name",
      "p2 skip none",
    ]);
    expect(
      shown(
        resolve([], to, [decide("person", "p2", { target: "u3" })], persons),
      )[1],
    ).toBe("p2 existing u3 decision");
  });
});

describe("a change of the decisions", () => {
  const source = {
    persons: [{ id: "p", name: "P" }],
    tables: [
      table("A", [
        field("Name"),
        field("Zahl", "number"),
        field("Wahl", "single_select", { options: [{ id: "o", name: "O" }] }),
      ]),
      table("B", [field("Name")]),
    ],
  };
  const to = targets([
    {
      id: "a",
      name: "A",
      fields: [target("Name"), target("Zahl", "number"), target("Tag", "date")],
    },
    { id: "b", name: "B", fields: [] },
  ]);
  const change = (entries: BaseDecision[], current: BaseDecision[] = []) =>
    changeBaseDecisions(source, current, entries, to);

  it("keeps what is not named, and the last one of two that want the same", () => {
    const first = change([decide("table", "A", { target: "b" })]);
    expect(first).toMatchObject({ status: "ok" });
    const second = change(
      [decide("table", "B", { target: "b" })],
      first.status === "ok" ? first.decisions : [],
    );
    expect(second).toEqual({
      status: "ok",
      decisions: [decide("table", "B", { target: "b" })],
    });
  });

  it.each<[string, BaseDecision[], string]>([
    [
      "an unknown table",
      [decide("table", "X", { action: "skip" })],
      "entries.0.source",
    ],
    [
      "an option of a field without options",
      [decide("option", "o", { table: "A", field: "Zahl" })],
      "entries.0.source",
    ],
    [
      "an unknown target",
      [decide("table", "A", { target: "x" })],
      "entries.0.target",
    ],
    [
      "two sources for one target",
      [
        decide("table", "A", { target: "b" }),
        decide("table", "B", { target: "b" }),
      ],
      "entries.1.target",
    ],
    [
      "a target of another table",
      [
        decide("table", "A", { target: "b" }),
        decide("field", "Zahl", { table: "A", target: "Zahl" }),
      ],
      "entries.1.target",
    ],
    [
      "a field that cannot hold the values",
      [decide("field", "Zahl", { table: "A", target: "Tag" })],
      "entries.0.target",
    ],
    [
      "a type that cannot hold them",
      [decide("field", "Zahl", { table: "A", action: "new", type: "date" })],
      "entries.0.type",
    ],
    [
      "a type that fills itself",
      [
        decide("field", "Zahl", {
          table: "A",
          action: "new",
          type: "created_at",
        }),
      ],
      "entries.0.type",
    ],
    [
      "a new person",
      [decide("person", "p", { action: "new" })],
      "entries.0.action",
    ],
    [
      "existing without a target",
      [decide("table", "A", { action: "existing" })],
      "entries.0.target",
    ],
    [
      "the same twice",
      [
        decide("table", "A", { action: "skip" }),
        decide("table", "A", { action: "new" }),
      ],
      "entries.1.source",
    ],
  ])("refuses %s and repeats nothing of it", (_, entries, at) => {
    const refused = change(entries);
    expect(refused).toMatchObject({ status: "invalid", field: at });
    expect(JSON.stringify(refused)).not.toContain("Zahl");
  });
});

import { describe, expect, it } from "vitest";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { fieldOf } from "./test-table";
import {
  cardImageOf,
  chartDataQuery,
  dataQuery,
  entriesQuery,
  entryDisplay,
  imageFieldOf,
  missingNotes,
  onlyWithoutAccount,
  pagePresentation,
  readAddress,
  shownDisplay,
  summaryQuery,
  toDisplay,
  withLanes,
} from "./view-options";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [A, B, C, VIEW] = [id(1), id(2), id(3), id(9)] as const;
const read = (query: string) => readAddress(new URLSearchParams(query));
const NONE = baseViewOptionsSchema.parse({});

describe("the address of the entries", () => {
  it("asks for entries without an account beside the options, where no view keeps it", () => {
    const query = `?gruppe=${A}`;
    expect(onlyWithoutAccount(query, false)).toBe(query);
    const asked = read(onlyWithoutAccount(query, true));
    expect(asked).toEqual({ ...read(query), withoutAccount: true });
    expect(entriesQuery(toDisplay(asked))).toBe(query);
    expect(read(onlyWithoutAccount("", true)).withoutAccount).toBe(true);
    expect(read("ohne-konto=x")).not.toHaveProperty("withoutAccount");
  });

  it("holds every option and gives back the same ones", () => {
    const asked = {
      options: baseViewOptionsSchema.parse({
        filter: {
          match: "any",
          conditions: [
            { fieldId: A, comparison: "contains", values: ["a&b, „c“"] },
            {
              match: "all",
              conditions: [
                { fieldId: B, comparison: "lte", values: [11] },
                { fieldId: C, comparison: "ne", values: [null] },
              ],
            },
            { fieldId: C, comparison: "eq", values: ["ich", false, null] },
          ],
        },
        sort: [
          { fieldId: B, descending: true },
          { fieldId: A, descending: false },
        ],
        group: { fieldId: C, interval: "month", descending: true },
        fields: [C, B],
        widths: { [B]: 120, [A]: 300 },
        summaries: { [B]: "sum", [A]: "count" },
        imageField: C,
        cardSize: "small",
      }),
      presentation: "gallery" as const,
      view: VIEW,
    };
    const query = entriesQuery(toDisplay(asked));
    expect(read(query)).toEqual(asked);
    // Written the same again, or a view would always look changed.
    expect(entriesQuery(toDisplay(read(query)))).toBe(query);
  });

  it("holds a chart, also beside another presentation", () => {
    const options = {
      ...NONE,
      group: { fieldId: A, interval: "month" as const },
      chart: {
        kind: "line" as const,
        value: { summary: "average" as const, fieldId: B },
        secondGroup: { fieldId: C, interval: "year" as const },
      },
    };
    for (const presentation of ["chart", "gallery"] as const) {
      const query = entriesQuery(toDisplay({ options, presentation }));
      expect(read(query)).toEqual({ options, presentation });
    }
    const usual = entriesQuery(
      toDisplay({
        options: {
          ...NONE,
          chart: { kind: "column", value: { summary: "count" } },
        },
        presentation: "chart",
      }),
    );
    expect(usual).toBe("?darstellung=diagramm");
    expect(read(usual).options.chart).toBeUndefined();
    // What is not valid is left out.
    expect(
      read(`diagramm=torte&wert=${A}:kleinster&zweite-gruppe=x`).options.chart,
    ).toBeUndefined();
    expect(read("diagramm=ring").options.chart).toEqual({
      kind: "ring",
      value: { summary: "count" },
    });
    // The entries of a table do not depend on it, the numbers do.
    const display = toDisplay({ options, presentation: "table" });
    expect(dataQuery(display)).toBe(
      dataQuery({ ...display, chart: undefined }),
    );
    expect(read(chartDataQuery(display))).toEqual({
      options,
      presentation: "chart",
    });
  });

  it("is empty for all entries, and names a table only beside a view", () => {
    expect(entriesQuery(toDisplay({ options: NONE }))).toBe("");
    const presentation = "table" as const;
    expect(entriesQuery(toDisplay({ options: NONE, presentation }))).toBe("");
    expect(
      entriesQuery(toDisplay({ options: NONE, presentation, view: VIEW })),
    ).toBe(`?darstellung=tabelle&ansicht=${VIEW}`);
  });

  it("tells a table with the name alone from one with all fields", () => {
    expect(read("felder=").options.fields).toEqual([]);
    expect(read("felder=quatsch").options.fields).toBeNull();
    expect(entriesQuery(toDisplay(read("felder=")))).toBe("?felder=");
    const fields = [A, B].map((id) => fieldOf("text", { id }));
    expect(shownDisplay(read(`felder=${B}`), fields).fields).toBeNull();
  });

  it("leaves out what is not valid, and keeps the rest", () => {
    const filter = JSON.stringify([
      "all",
      [A, "eq", "x"],
      [A, "quatsch", "x"],
      ["keine-id", "eq", "x"],
      [B, "gt"],
      ["any", [B, "gt", 1], [B, "gt", null]],
      ["any", ["all", [B, "gt", 1]]],
      7,
    ]);
    expect(
      read(
        new URLSearchParams([
          ["filter", filter],
          ["sortierung", `${A}:ab`],
          ["sortierung", A],
          ["sortierung", "name"],
          ["gruppe", `${B}:quartal`],
          ["breite", `${A}:5`],
          ["breite", `${B}:200`],
          ["summen", `${A}:quatsch`],
          ["bild", "quatsch"],
          ["karten", "riesig"],
          ["darstellung", "kalender"],
          ["ansicht", "stand"],
          ["seiten", "3"],
        ]).toString(),
      ),
    ).toEqual({
      options: {
        ...NONE,
        filter: {
          match: "all",
          conditions: [
            { fieldId: A, comparison: "eq", values: ["x"] },
            {
              match: "any",
              conditions: [{ fieldId: B, comparison: "gt", values: [1] }],
            },
          ],
        },
        sort: [{ fieldId: A, descending: true }],
        group: { fieldId: B },
        widths: { [B]: 200 },
      },
    });
    for (const broken of ["{", "[]", "null", '"all"', "[[[]]]"]) {
      expect(read(`filter=${encodeURIComponent(broken)}`).options).toEqual(
        NONE,
      );
    }
    const many = Array.from({ length: 80 }, (_, n) => [A, "eq", `${n}`]);
    expect(
      read(`filter=${encodeURIComponent(JSON.stringify(["any", ...many]))}`)
        .options.filter.conditions,
    ).toHaveLength(50);
  });

  it("loads entries anew only for what decides about them", () => {
    const options = {
      ...NONE,
      sort: [{ fieldId: B, descending: false }],
      fields: [B],
      widths: { [B]: 200 },
      summaries: { [B]: "sum" as const },
      imageField: C,
      cardSize: "large" as const,
    };
    const display = toDisplay({ options, presentation: "list", view: VIEW });
    expect(dataQuery(display)).toBe(`?sortierung=${B}`);
    expect(summaryQuery(display)).toBe(
      `?sortierung=${B}&summen=${encodeURIComponent(`${B}:summe`)}`,
    );
  });
});

describe("what a table offers", () => {
  const former = { id: "f", name: "Früher", member: false };
  const people = [{ id: "p", name: "Anna", member: true }, former];
  const hidden = fieldOf("lookup", { id: "hidden", lookup: null });
  const list = fieldOf("lookup", {
    id: "list",
    lookup: { aggregation: "list", fieldId: "x", type: "single_select" },
    reads: {
      type: "single_select",
      format: null,
      options: [{ id: "o", name: "Weiß", color: "gray", active: true }],
    },
  });
  const choices = entryDisplay(
    [
      fieldOf("text", { id: "name" }),
      fieldOf("number"),
      fieldOf("date"),
      fieldOf("long_text"),
      fieldOf("person"),
      fieldOf("link"),
      fieldOf("file"),
      fieldOf("url"),
      fieldOf("formula"),
      fieldOf("formula", {
        id: "kept",
        result: { kind: "date", time: true },
        reads: { type: "created_at", format: null, options: [] },
      }),
      list,
      hidden,
    ],
    people,
    "b",
  );
  const comparisons = (field: string) =>
    choices.conditions!.find(({ id }) => id === field)!.comparisons;

  it("compares each type by what fits", () => {
    expect(comparisons("name")).toEqual([
      "contains",
      "eq",
      "ne",
      "empty",
      "filled",
    ]);
    expect(comparisons("number")[0]).toBe("eq");
    expect(comparisons("date")).toContain("gte");
    expect(comparisons("person")).toEqual(["eq", "ne", "empty", "filled"]);
    expect(comparisons("url")).toEqual(["contains", "empty", "filled"]);
    // The formula is hidden as well.
    for (const field of ["link", "file", "hidden", "formula"]) {
      expect(comparisons(field), field).toEqual(["empty", "filled"]);
    }
    expect(comparisons("kept")).toEqual(
      expect.arrayContaining(["eq", "lt", "gte", "empty"]),
    );
    const options = (field: string) =>
      choices.conditions!.find(({ id }) => id === field)!.options;
    expect(options("list")).toEqual([
      { value: "o", name: "Weiß", color: "gray" },
    ]);
    expect(options("person").map(({ name }) => name)).toEqual([
      "Ich",
      "Anna",
      "Früher",
    ]);
    // All others are searched among those who see the base, which does not find who has left it.
    expect(
      choices.conditions!.flatMap(({ id, people }) =>
        people ? [[id, people]] : [],
      ),
    ).toEqual([
      [
        "person",
        {
          scope: { kind: "viewers", at: { placeIds: ["b"] } },
          outside: [former],
        },
      ],
    ]);
  });

  it("sorts and groups by what has an order and a value of its own", () => {
    const ids = (list: { id: string }[]) => list.map(({ id }) => id);
    expect(ids(choices.sorts)).not.toContain("list");
    expect(ids(choices.sorts)).not.toContain("file");
    expect(ids(choices.groups)).not.toContain("file");
    expect(ids(choices.sorts)).toContain("long_text");
    expect(ids(choices.groups)).not.toContain("long_text");
    expect(ids(choices.groups)).not.toContain("list");
    expect(choices.periods).toEqual(["date", "kept"]);
    expect(choices.summaries!.file).toEqual(["count"]);
    expect(choices.summaries!.kept).toEqual(["count", "min", "max"]);
    expect(choices.summaries!.number).toContain("average");
    expect(choices.summaries!.date).toEqual(["count", "min", "max"]);
    expect(choices.summaries!.name).toEqual(["count"]);
  });
});

describe("a gallery", () => {
  const fields = [
    fieldOf("text", { id: "name" }),
    fieldOf("checkbox"),
    fieldOf("file", { id: "plan" }),
    fieldOf("number"),
    fieldOf("file", { id: "photo" }),
    fieldOf("button"),
    fieldOf("date"),
    fieldOf("url"),
  ];
  const offered = (imageField?: string) =>
    entryDisplay(fields, [], "b", { presentation: "gallery", imageField });
  const ids = (list: { id: string }[]) => list.map(({ id }) => id);

  it("shows two values of its own, and offers every field but the image", () => {
    expect(ids(offered().images!)).toEqual(["plan", "photo"]);
    expect(ids(offered().columns)).not.toContain("plan");
    expect(ids(offered("photo").columns)).toEqual([
      "checkbox",
      "plan",
      "number",
      "date",
      "url",
    ]);
    expect(offered().defaultColumns).toEqual(["number", "date"]);
    const shown = (fields_: string[], presentation: "gallery" | "table") =>
      shownDisplay(
        { options: { ...NONE, fields: fields_ }, presentation },
        fields,
      ).fields;
    expect(shown(["number", "date"], "gallery")).toBeNull();
    expect(shown(["number", "date"], "table")).toEqual(["number", "date"]);
  });

  it("takes the first field with files unless another one is chosen", () => {
    expect(imageFieldOf(fields)?.id).toBe("plan");
    expect(imageFieldOf(fields, "photo")?.id).toBe("photo");
    expect(imageFieldOf(fields, "number")?.id).toBe("plan");
    expect(imageFieldOf(fields.slice(0, 2), "photo")).toBeUndefined();
  });

  it("is what the page can show, and else a table", () => {
    expect(pagePresentation("gallery")).toBe("gallery");
    expect(pagePresentation("calendar")).toBe("table");
    expect(pagePresentation()).toBe("table");
  });
});

describe("a board", () => {
  const fields = [
    fieldOf("text", { id: "name" }),
    fieldOf("date"),
    fieldOf("single_select", { id: "kind" }),
    fieldOf("number"),
    fieldOf("person"),
    fieldOf("file", { id: "photo" }),
  ];
  const ids = (list: { id: string }[]) => list.map(({ id }) => id);
  const by = (fieldId: string) => ({ ...NONE, group: { fieldId } });

  it("has its columns from a field for them, else from the first one", () => {
    expect(withLanes(by("person"), fields, "board")).toEqual(by("person"));
    expect(withLanes(by("date"), fields, "board")).toEqual(by("kind"));
    expect(withLanes(NONE, fields, "board")).toEqual(by("kind"));
    expect(withLanes(by("date"), fields, "list")).toEqual(by("date"));
    const without = fields.slice(0, 2);
    expect(withLanes(by("date"), without, "board")).toEqual(NONE);
  });

  it("shows two values besides that of the column, and an image only when chosen", () => {
    const offered = (imageField?: string) =>
      entryDisplay(fields, [], "b", {
        presentation: "board",
        group: "kind",
        imageField,
      });
    expect(ids(offered().lanes)).toEqual(["kind", "person"]);
    expect(ids(offered().columns)).toEqual([
      "date",
      "number",
      "person",
      "photo",
    ]);
    expect(offered().defaultColumns).toEqual(["date", "number"]);
    expect(ids(offered("photo").columns)).not.toContain("photo");
    const imageOf = (imageField?: string) =>
      cardImageOf(fields, { presentation: "board", imageField })?.id;
    expect(imageOf()).toBeUndefined();
    expect(imageOf("number")).toBeUndefined();
    expect(imageOf("photo")).toBe("photo");
  });
});

it("names what a view lacks without its id", () => {
  const notes = missingNotes(
    [
      { key: "filter", fieldId: "gone" },
      { key: "filter", fieldId: "number", value: "x" },
      { key: "sort", fieldId: "gone" },
      { key: "summaries", fieldId: "gone", value: "sum" },
      { key: "imageField", fieldId: "gone" },
      { key: "chartValue", fieldId: "gone", value: "sum" },
      { key: "secondGroup", fieldId: "gone" },
    ],
    [fieldOf("number", { name: "Preis" })],
  );
  expect(notes).toEqual([
    "ein Filter nach einem Feld, das es hier nicht mehr gibt",
    "ein Wert im Filter „Preis“",
    "die Sortierung",
    "Teile der Zusammenfassung",
    "das Bildfeld",
    "das Feld für den Wert des Diagramms",
    "die zweite Gruppe des Diagramms",
  ]);
  const group = [{ key: "group" as const, fieldId: "gone" }];
  expect(missingNotes(group, [], "table")).toEqual(["die Gruppierung"]);
  expect(missingNotes(group, [], "board")).toEqual([
    "das Feld für die Spalten",
  ]);
});

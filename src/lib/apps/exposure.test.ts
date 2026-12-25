import { describe, expect, it } from "vitest";
import type { EntryField } from "@/lib/bases/entry";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import {
  addedBy,
  expand,
  readableNames,
  readersOf,
  readsOf,
  tellAdded,
  toPublication,
  type EntryWindow,
  type Exposure,
  type Origin,
  type Publication,
  type ReaderGrant,
  type Use,
} from "./exposure";
import { copyViews, type AppSource, type AppView } from "./format";

const window = (more: Partial<EntryWindow> = {}): EntryWindow => ({
  tableId: "orders",
  own: null,
  filters: [],
  lists: true,
  ...more,
});
const use = (fieldId: string, more: Partial<Use> = {}): Use => ({
  fieldId,
  way: "value",
  through: null,
  write: false,
  window: window(),
  ...more,
});
const exposure = (uses: Use[], ...windows: EntryWindow[]): Exposure => ({
  uses,
  windows: windows.map((one) => ({ ...one, pageId: "page", blockId: null })),
});
const added = (before: EntryWindow[], next: EntryWindow) =>
  addedBy(exposure([], next), exposure([], ...before)).windows.map(
    ({ reason }) => reason,
  );

describe("what a publication adds", () => {
  it("tells where more entries are read", () => {
    const filtered = window({ filters: ["a"] });
    const own = window({ own: "who" });
    expect(added([], window())).toEqual(["table"]);
    expect(added([window({ tableId: "other" })], window())).toEqual(["table"]);
    expect(added([window()], filtered)).toEqual([]);
    expect(added([window()], own)).toEqual([]);
    expect(added([filtered], window({ filters: ["a", "b"] }))).toEqual([]);
    expect(added([filtered], window())).toEqual(["filter"]);
    expect(added([filtered], window({ filters: ["b"] }))).toEqual(["filter"]);
    expect(added([own], window())).toEqual(["own"]);
    expect(added([own], window({ own: "contact" }))).toEqual(["own"]);
    expect(added([window({ lists: false })], window())).toEqual(["list"]);
    expect(added([window()], window({ lists: false }))).toEqual([]);
  });

  it("tells a field again for more entries, another way or to change it", () => {
    const narrow = window({ filters: ["a"] });
    const before = exposure([use("amount", { window: narrow })]);
    const isNew = (next: Use) => addedBy(exposure([next]), before).uses.length;
    expect(isNew(use("amount", { window: narrow }))).toBe(0);
    expect(isNew(use("amount"))).toBe(1);
    expect(isNew(use("amount", { window: narrow, write: true }))).toBe(1);
    expect(isNew(use("amount", { window: narrow, way: "name" }))).toBe(0);
    expect(isNew(use("amount", { window: narrow, way: "form" }))).toBe(1);
    expect(
      isNew(
        use("amount", {
          window: narrow,
          through: { kind: "lookup", fieldId: "from" },
        }),
      ),
    ).toBe(1);
  });

  it("follows what values come from, also in a circle", () => {
    const origins = new Map([
      ["total", { formulaUses: ["price", "from"] }],
      ["from", { lookupOf: "contact" }],
      [
        "customer",
        { link: { tableId: "c", sameBase: true, firstFieldId: "new" } },
      ],
      [
        "shop",
        { link: { tableId: "s", sameBase: false, firstFieldId: "title" } },
      ],
      ["price", { formulaUses: ["total"] }],
      ["contact", {}],
    ]);
    const { uses } = expand(
      exposure([use("total"), use("customer"), use("shop")]),
      origins,
      { c: "name" },
    );
    expect(
      uses.map(({ fieldId, through }) => [fieldId, through?.kind ?? null]),
    ).toEqual([
      ["total", null],
      ["price", "formula"],
      ["total", "formula"],
      ["from", "formula"],
      ["contact", "lookup"],
      ["customer", null],
      ["name", "link"],
      ["shop", null],
      ["title", "link"],
    ]);
  });
});

// Ways that once stayed untold, from the documents to what is told of them.
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ORDERS, NAME, AMOUNT, WHO, CUSTOMER, FORMULA, LOOKUP, URL_FIELD] = [
  1, 10, 11, 12, 13, 14, 15, 16,
].map(uuid) as [string, string, string, string, string, string, string, string];
const [CUSTOMER_NAME, CONTACT, CITY, CITY_NAME, A, B] = [
  20, 21, 30, 31, 90, 91,
].map(uuid) as [string, string, string, string, string, string];
/** The grant of somebody else. */
const C = uuid(92);
const field = (id: string, type: string, more = {}) =>
  ({ id, type, ...more }) as unknown as EntryField;
const fields = [
  field(NAME, "text"),
  field(AMOUNT, "number"),
  field(WHO, "person"),
  field(CUSTOMER, "link"),
  field(FORMULA, "formula", { result: { kind: "number" }, kept: true }),
  field(LOOKUP, "lookup", {
    lookup: { aggregation: "list", fieldId: CONTACT, type: "text" },
  }),
  field(URL_FIELD, "url"),
];
let count = 0;
const blockId = () => `b${String(++count).padStart(11, "0")}`;
const block = (more: object) => ({
  ...{ id: blockId(), x: 0, y: count, w: 12, h: 1 },
  ...more,
});
const page = (kind: "free" | "list", blocks: object[], more = {}) => ({
  ...{ id: blockId(), name: "S", kind, blocks },
  ...(kind === "list" && { tableId: ORDERS }),
  ...more,
});
const view = (presentation: string, options: object) =>
  ({
    ...{ tableId: ORDERS, name: "v", presentation },
    options: baseViewOptionsSchema.parse(options),
  }) as AppView;
const shows = (id: string, more = {}) =>
  block({ type: "view", viewId: id, ...more });
const one = (fieldId: string, more = {}) =>
  block({ type: "field", fieldId, ...more });

function publication(
  side: "before" | "after",
  pages: object[],
  views: Record<string, AppView> = {},
  links: ReadonlyMap<string, string> = new Map(),
): Publication {
  const app = { version: 1, pages } as unknown as Publication["app"];
  const source = {
    tables: new Map([
      [
        ORDERS,
        {
          fields,
          optionIds: new Map(),
          gone: new Set<string>(),
          choosable: new Map(),
          demanded: new Set<string>(),
        },
      ],
    ]),
    links,
    rules: new Map(),
    entries: new Map(),
    grants: new Set([A, B]),
  };
  const copies = copyViews(app, new Map(Object.entries(views)), source.tables);
  return toPublication(
    {
      app,
      views: copies,
      names: { [ORDERS]: NAME, customers: CUSTOMER_NAME },
      source: {
        ...source,
        views: new Map(Object.entries(copies)),
      } as unknown as AppSource,
    },
    side,
  );
}
const origins = new Map<string, Origin>([
  [FORMULA, { formulaUses: [CUSTOMER, LOOKUP] }],
  [LOOKUP, { lookupOf: CONTACT }],
  [
    CUSTOMER,
    {
      link: {
        tableId: "customers",
        sameBase: true,
        firstFieldId: CUSTOMER_NAME,
      },
    },
  ],
]);
const exposed = (of: Publication, grantIds: string[] = [], from = origins) =>
  expand(
    readsOf(
      of,
      ({ visibleTo }) =>
        visibleTo === undefined ||
        visibleTo.some((id) => grantIds.includes(id)),
    ),
    from,
    of.names,
  );
const empty = publication("before", []);
const fieldsOf = (uses: Use[]) => uses.map(({ fieldId }) => fieldId);
const newFields = (before: Publication, after: Publication) =>
  fieldsOf(addedBy(exposed(after), exposed(before)).uses);
const grant = (
  id: string,
  level: ReaderGrant["level"],
  accounts: string[],
  kind: ReaderGrant["kind"] = "account",
) => ({ id, level, accounts, kind });
const told = (
  after: Publication,
  grants: ReaderGrant[],
  seeing: string[] = [],
) =>
  tellAdded(
    (ids) => addedBy(exposed(after, ids), exposed(empty, ids)),
    readersOf(grants, new Set(seeing), new Set()),
    new Set([A, B, C]),
  );

describe("a form", () => {
  const form = (...ids: string[]) => {
    const fields = ids.map((fieldId) => ({ fieldId }));
    return page("free", [block({ type: "form", tableId: ORDERS, fields })]);
  };
  const links = new Map([[CUSTOMER, "customers"]]);
  const after = publication("after", [form(NAME, CUSTOMER)], {}, links);

  it("lets read the names of all entries that a link in it can be set to", () => {
    const { uses, windows } = addedBy(exposed(after), exposed(empty));
    expect(uses.filter(({ way }) => way !== "form")).toEqual([
      expect.objectContaining({
        ...{ fieldId: CUSTOMER_NAME, way: "name", write: false },
        window: expect.objectContaining({ tableId: "customers", own: null }),
      }),
    ]);
    expect(windows).toEqual([
      expect.objectContaining({ tableId: "customers", reason: "table" }),
    ]);
  });

  it("offered none before its version named the entries of the other table", () => {
    const former = publication("before", [form(NAME, CUSTOMER)], {}, links);
    const names = { [ORDERS]: NAME };
    expect(newFields({ ...former, names }, after)).toEqual([CUSTOMER_NAME]);
    expect(newFields(former, after)).toEqual([]);
  });

  it("reads nothing through a link that it cannot ask for", () => {
    const elsewhere = publication("after", [form(NAME, CUSTOMER)]);
    expect(newFields(empty, elsewhere)).not.toContain(CUSTOMER_NAME);
    expect(newFields(empty, elsewhere)).not.toContain(CUSTOMER);
  });
});

describe("what once stayed untold", () => {
  it("tells what only several grants of one account reach", () => {
    const after = publication("after", [
      page("list", [one(AMOUNT, { visibleTo: [B] })], { visibleTo: [A] }),
    ]);
    const grants = [grant(A, "view", ["p"]), grant(B, "view", ["p"], "group")];
    expect(told(after, grants).visible).toContainEqual({
      item: expect.objectContaining({ fieldId: AMOUNT }),
      grantIds: [A, B],
    });
    expect(
      fieldsOf(
        told(after, [grants[0]!, grant(B, "view", ["q"], "group")]).visible.map(
          ({ item }) => item,
        ),
      ),
    ).not.toContain(AMOUNT);

    // Somebody else who gets it with one grant does not stand for them.
    const twice = publication("after", [
      page("list", [one(AMOUNT, { visibleTo: [B] })], { visibleTo: [A] }),
      page("list", [one(AMOUNT)], { visibleTo: [C] }),
    ]);
    const [amount] = told(twice, [
      ...grants,
      grant(C, "view", ["r"]),
    ]).visible.filter(({ item }) => item.fieldId === AMOUNT);
    expect([...amount!.grantIds].sort()).toEqual([A, B, C].sort());

    // Seen by the one grant, changed by the level of the other.
    const editable = publication("after", [
      page("list", [one(AMOUNT, { editable: true, visibleTo: [A] })]),
    ]);
    expect(
      told(editable, [grants[0]!, grant(B, "edit", ["p"], "group")]).writable,
    ).toEqual([
      {
        item: expect.objectContaining({ fieldId: AMOUNT }),
        grantIds: [A, B],
      },
    ]);
  });

  it("tells a source that is shown itself after a formula read it", () => {
    const first = page("list", [one(FORMULA)]);
    const after = publication("after", [
      {
        ...first,
        blocks: [
          ...first.blocks,
          one(LOOKUP),
          block({ type: "linked", fieldId: CUSTOMER }),
        ],
      },
    ]);
    expect(newFields(publication("before", [first]), after)).toEqual(
      expect.arrayContaining([CONTACT, CUSTOMER_NAME]),
    );
  });

  it("does not count a chart that not every reader gets", () => {
    const by = view("chart", {
      group: { fieldId: CUSTOMER },
      chart: { kind: "column", value: { summary: "sum", fieldId: AMOUNT } },
    });
    const total = view("chart", {
      chart: { kind: "number", value: { summary: "sum", fieldId: AMOUNT } },
    });
    const first = shows(uuid(40));
    const views = { [uuid(40)]: by, [uuid(41)]: total };
    const before = publication("before", [page("free", [first])], views);
    const after = publication(
      "after",
      [page("free", [first, shows(uuid(41))])],
      views,
    );
    // Listed or drawn alike, the total alone was part of it for those who get it.
    expect(
      newFields({ ...before, unsure: new Set([CUSTOMER]) }, after),
    ).toContain(AMOUNT);
  });

  it("does not put totals together", () => {
    const chart = (value: object, group?: object, filter?: object) =>
      view("chart", {
        ...(group && { group }),
        ...(filter && { filter }),
        chart: { kind: group ? "column" : "number", value },
      });
    const sum = { summary: "sum", fieldId: AMOUNT };
    const views = {
      [uuid(41)]: chart(sum),
      [uuid(42)]: chart({ summary: "count" }, { fieldId: WHO }),
      [uuid(43)]: chart(sum, { fieldId: WHO }),
      [uuid(44)]: chart(sum, undefined, {
        match: "all",
        conditions: [{ fieldId: AMOUNT, comparison: "gt", values: [1] }],
      }),
    };
    const two = [shows(uuid(41)), shows(uuid(42))];
    const added = (id: string) =>
      newFields(
        publication("before", [page("free", two)], views),
        publication("after", [page("free", [...two, shows(id)])], views),
      );
    expect(added(uuid(43))).toEqual(expect.arrayContaining([AMOUNT, WHO]));
    // Fewer entries say more about each.
    expect(added(uuid(44))).toEqual([AMOUNT]);
    expect(added(uuid(41))).toEqual([]);
  });

  it("keeps a block whose filter the database does not mind", () => {
    const views = {
      [uuid(45)]: view("table", {
        fields: [AMOUNT],
        filter: {
          match: "all",
          conditions: [
            { fieldId: URL_FIELD, comparison: "ne", values: ["intern"] },
          ],
        },
      }),
    };
    const pages = [page("free", [shows(uuid(45))])];
    const before = publication("before", pages, views);
    const after = publication("after", pages, views);
    expect(before.gaps).toMatchObject([{ part: "filter" }]);
    expect(after.gaps).toEqual([]);
    expect(newFields(empty, after)).toContain(AMOUNT);
  });

  it("tells the names behind a formula that the publication does not fix", () => {
    const deep = new Map<string, Origin>([
      [LOOKUP, { lookupOf: CONTACT }],
      [CONTACT, { formulaUses: [CITY] }],
      [
        CITY,
        {
          link: {
            tableId: "cities",
            sameBase: true,
            firstFieldId: CITY_NAME,
          },
        },
      ],
    ]);
    const after = publication("after", [page("list", [one(LOOKUP)])]);
    expect(fieldsOf(exposed(after, [], deep).uses)).toContain(CITY_NAME);
    // Shown itself, the link names them by what the publication says alone.
    const linked = publication("after", [
      page("list", [block({ type: "linked", fieldId: CUSTOMER })]),
    ]);
    expect(
      fieldsOf(exposed({ ...linked, names: { [ORDERS]: NAME } }).uses),
    ).not.toContain(CUSTOMER_NAME);
  });

  it("lets who only sees the base be told what it newly changes", () => {
    const after = publication("after", [
      page("list", [one(AMOUNT, { editable: true, visibleTo: [A] })]),
    ]);
    const found = told(after, [grant(A, "edit", ["viewer"])], ["viewer"]);
    expect(found.visible.filter(({ grantIds }) => grantIds !== "all")).toEqual(
      [],
    );
    expect(found.writable).toEqual([
      { item: expect.objectContaining({ fieldId: AMOUNT }), grantIds: [A] },
    ]);
  });

  it("counts a former name only while it still reads as one", () => {
    const types = new Map([
      [NAME, "text"],
      [AMOUNT, "multi_select"],
    ]);
    expect(
      readableNames({ a: NAME, b: AMOUNT }, (id) => types.get(id)),
    ).toEqual({ a: NAME });
  });
});

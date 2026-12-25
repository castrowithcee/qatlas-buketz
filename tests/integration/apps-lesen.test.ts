import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { appEntryEndpoints } from "@/lib/api/endpoints/app-entries";
import {
  createBaseApp,
  endAppAccess,
  getAppEntry,
  giveAppAccess,
  listAppEntries,
  openApp,
  publishBaseApp,
  saveBaseAppDraft,
  summarizeAppView,
  type AppEntriesQuery,
  type AppEntryCursor,
  type AppLevel,
  type AppPlace,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseField,
  changeBaseView,
  createBase,
  createBaseFieldOption,
  createBaseView,
  deleteBaseEntry,
  deleteBaseField,
  getBaseField,
  restoreBaseField,
} from "@/lib/bases";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import { createBlockId } from "@/lib/pages/format/ids";
import { got, type Table } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  newOwnBase,
  newTable,
} from "./bases-persoenlich-daten";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";

// What an app shows of the entries of its base to whoever uses it. The operations run against the runtime role through
// psql-db.ts. The guest is the contact of one hotel and the friend that of the other, neither is in the base. The
// colleague has access to the app and no entry, the owner manages the base, the admin sees it, the member has nothing.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
const guest = actor("guest");
const friend = actor("friend");
const NOT_FOUND = { status: "not_found" };
const HOTEL = "Hotel Seeblick";
const RIVAL = `Hotel Bergblick ${run}`;
/** In the hidden field of every entry, with something of its own behind it. */
const SECRET = `geheim${run}`;

let base: string;
let orders: Table;
let customers: Table;
let elsewhere: Table;
const field = {} as Record<
  | "amount"
  | "secret"
  | "state"
  | "due"
  | "double"
  | "year"
  | "file"
  | "customer"
  | "who"
  | "from"
  | "supplier"
  | "price"
  | "contact"
  | "remark"
  | "cost",
  string
>;
const option = {} as Record<"open" | "done" | "lost", string>;
const view = {} as Record<
  "all" | "open" | "board" | "chart" | "files" | "year",
  string
>;
const customer = {} as Record<"own" | "rival", string>;
/** Two of the hotel, two of its rival. */
const order = {} as Record<"o1" | "o2" | "r1" | "r2", string>;
let app: string;
let version = 1;
const access = {} as Record<
  "guest" | "friend" | "colleague",
  { id: string; version: number }
>;

const block = {
  own: createBlockId(),
  all: createBlockId(),
  board: createBlockId(),
  chart: createBlockId(),
  files: createBlockId(),
  year: createBlockId(),
  hidden: createBlockId(),
};
const page = {
  orders: createBlockId(),
  mine: createBlockId(),
  customers: createBlockId(),
  hidden: createBlockId(),
  views: createBlockId(),
};
const frame = (y: number, id = createBlockId()) => ({
  ...{ id, x: 0, y, w: 12, h: 1 },
});
const where = (
  fieldId: string,
  comparison: string,
  ...values: unknown[]
): BaseFilter =>
  ({
    match: "all",
    conditions: [{ fieldId, comparison, values }],
  }) as BaseFilter;
/** Of the page with the orders, what is told of the one that is chosen. */
const DETAILS = [
  "state",
  "due",
  "double",
  "from",
  "price",
  "who",
  "year",
  "file",
] as const;

function portal(details: readonly (keyof typeof field)[] = DETAILS) {
  const shown = (viewId: string, y: number, id: string, more = {}) => ({
    ...frame(y, id),
    type: "view",
    viewId,
    ...more,
  });
  const own = [field.customer, field.contact];
  const list = (id: string, tableId: string, more: object) => ({
    ...{ id, name: id, kind: "list", tableId, blocks: [], ...more },
  });
  return {
    version: 1,
    pages: [
      list(page.orders, orders.id, {
        own,
        subtitleFieldId: field.amount,
        blocks: [
          ...details.map((name, y) => ({
            ...frame(y),
            type: "field",
            fieldId: field[name],
          })),
          { ...frame(20), type: "linked", fieldId: field.customer },
          { ...frame(21), type: "linked", fieldId: field.supplier },
          {
            ...frame(22),
            ...{ type: "field", fieldId: field.secret, visibleTo: [] },
          },
        ],
      }),
      list(page.mine, orders.id, { own: [field.who] }),
      list(page.customers, customers.id, {}),
      list(page.hidden, orders.id, { visibleTo: [] }),
      {
        ...{ id: page.views, name: "Ansichten", kind: "free" },
        blocks: [
          shown(view.open, 0, block.own, {
            own,
            filter: {
              match: "any",
              conditions: [
                { fieldId: field.amount, comparison: "gte", values: [20] },
                { fieldId: field.secret, comparison: "eq", values: [null] },
              ],
            },
          }),
          shown(view.all, 1, block.all),
          shown(view.board, 2, block.board, { own }),
          shown(view.chart, 3, block.chart),
          shown(view.files, 4, block.files),
          shown(view.year, 5, block.year),
          shown(view.all, 6, block.hidden, { visibleTo: [] }),
        ],
      },
    ],
  } as unknown as AppDocument;
}

const at = (pageId: string, blockId: string | null = null): AppPlace => ({
  appId: app,
  pageId,
  blockId,
});
const list = (
  who: Actor,
  place: AppPlace,
  query: AppEntriesQuery & { limit?: number; after?: AppEntryCursor } = {},
) => listAppEntries(who, place, { limit: 50, after: null, ...query });
/** The names of the entries, or what else the answer is. */
async function names(...asked: Parameters<typeof list>) {
  const page = await list(...asked);
  return page.status === "ok" ? page.items.map(({ name }) => name) : page;
}
const summary = (who: Actor, blockId: string, query: AppEntriesQuery = {}) =>
  summarizeAppView(who, { ...at(page.views), blockId }, query);
const give = async (n: Name, level: AppLevel = "view") =>
  got(
    await giveAppAccess(owner, base, app, {
      holder: { accountId: ids[n] },
      level,
    }),
    "granted",
  ).grant;
async function publish(document: AppDocument) {
  got(await saveBaseAppDraft(owner, base, app, { version, document }), "saved");
  got(
    await publishBaseApp(owner, base, app, { version: version + 1 }),
    "published",
  );
  version += 1;
}
/** What happens while the field is in the trash. */
async function without(
  table: Table,
  id: string,
  look: () => Promise<void>,
): Promise<void> {
  const known = (await getBaseField(owner, table.base, table.id, id))!;
  const gone = got(
    await deleteBaseField(owner, table.base, table.id, id, known.version),
    "deleted",
  ).field;
  try {
    await look();
  } finally {
    got(
      await restoreBaseField(owner, table.base, table.id, id, gone.version),
      "restored",
    );
  }
}
/** All that an answer says, but for what every answer has of its own. */
async function said(response: Response): Promise<string> {
  const head = [...response.headers].filter(
    ([name]) => !/^(date|ratelimit|x-ratelimit)/i.test(name),
  );
  return JSON.stringify([response.status, head, await response.text()]);
}

beforeAll(async () => {
  setUp();
  base = got(await createBase(owner, ws.own, { name: "Vertrieb" }), "created")
    .base.id;
  const other = got(
    await createBase(owner, ws.own, { name: `Einkauf ${SECRET}` }),
    "created",
  ).base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")}),
  ('${other}', '${ws.own}', 'base', '${ids.friend}', ${role("project_viewer")});`);
  customers = await newTable(owner, base, "Kunden");
  orders = await newTable(owner, base, "Bestellungen");
  elsewhere = await newTable(owner, other, "Lieferanten");
  const add = async (
    table: Table,
    key: keyof typeof field,
    input: Omit<Parameters<typeof addField>[2], "name">,
  ) => {
    field[key] = (
      await addField(owner, table, { name: `Feld ${key}`, ...input })
    ).id;
  };
  await add(customers, "contact", { type: "person" });
  await add(customers, "remark", { type: "text" });
  await add(elsewhere, "cost", { type: "number" });
  await add(orders, "amount", { type: "number" });
  await add(orders, "secret", { type: "text" });
  await add(orders, "state", { type: "single_select" });
  await add(orders, "due", { type: "date" });
  await add(orders, "who", { type: "person" });
  await add(orders, "file", { type: "file" });
  await add(orders, "double", {
    type: "formula",
    formula: { stored: `{#${field.amount}} * 2` },
  });
  await add(orders, "year", {
    type: "formula",
    formula: { stored: "YEAR(TODAY())" },
  });
  await add(orders, "customer", {
    type: "link",
    link: { kind: "entry", tableId: customers.id, multiple: false },
  });
  await add(orders, "from", {
    type: "lookup",
    lookup: {
      linkFieldId: field.customer,
      aggregation: "list",
      fieldId: field.contact,
    },
  });
  await add(orders, "supplier", {
    type: "link",
    link: { kind: "entry", tableId: elsewhere.id, multiple: true },
  });
  await add(orders, "price", {
    type: "lookup",
    lookup: {
      linkFieldId: field.supplier,
      aggregation: "sum",
      fieldId: field.cost,
    },
  });
  for (const name of ["open", "done", "lost"] as const) {
    option[name] = got(
      await createBaseFieldOption(owner, base, orders.id, field.state, {
        name: `Stand ${name}`,
        color: "red",
      }),
      "created",
    ).option.id;
  }

  const supplier = await addEntry(owner, elsewhere, {
    [elsewhere.name]: "Großhandel",
    [field.cost]: 7,
  });
  const addCustomer = (name: string, contact: string) =>
    addEntry(owner, customers, {
      [customers.name]: name,
      [field.contact]: contact,
      [field.remark]: `${SECRET} ${name.length}`,
    });
  customer.own = await addCustomer(HOTEL, ids.guest);
  customer.rival = await addCustomer(RIVAL, ids.friend);
  const addOrder = (name: string, amount: number, of: string, more = {}) =>
    addEntry(owner, orders, {
      [orders.name]: name,
      [field.amount]: amount,
      [field.secret]: `${SECRET} ${1000 - amount}`,
      [field.customer]: [of],
      [field.supplier]: [supplier],
      [field.state]: option.open,
      ...more,
    });
  order.r1 = await addOrder("Fremd 1", 15, customer.rival, {
    [field.who]: ids.guest,
  });
  order.o1 = await addOrder("Eigen 1", 10, customer.own, {
    [field.due]: "2026-02-01",
    [field.who]: ids.friend,
  });
  order.r2 = await addOrder("Fremd 2", 200, customer.rival, {
    [field.state]: option.done,
  });
  order.o2 = await addOrder("Eigen 2", 20, customer.own);

  const addView = async (
    key: keyof typeof view,
    presentation: "table" | "board" | "chart",
    options: object,
  ) => {
    const made = got(
      await createBaseView(owner, base, orders.id, {
        name: key,
        presentation,
        options: { fields: [field.amount], ...options },
      } as Parameters<typeof createBaseView>[3]),
      "created",
    ).view;
    view[key] = got(
      await changeBaseView(owner, base, orders.id, made.id, {
        version: made.version,
        shared: true,
      }),
      "changed",
    ).view.id;
  };
  await addView("all", "table", {
    fields: [field.amount, field.customer, field.supplier, field.state],
    sort: [
      { fieldId: field.secret, descending: false },
      { fieldId: field.customer, descending: true },
    ],
    group: { fieldId: field.customer },
    summaries: { [field.amount]: "sum", [field.secret]: "count" },
  });
  await addView("open", "table", {
    filter: where(field.state, "eq", option.open),
    group: { fieldId: field.secret },
  });
  await addView("board", "board", {
    group: { fieldId: field.state },
    summaries: { [field.amount]: "average" },
  });
  await addView("chart", "chart", { group: { fieldId: field.state } });
  await addView("files", "table", { filter: where(field.file, "eq", null) });
  await addView("year", "table", { filter: where(field.year, "gte", 1) });

  app = got(
    await createBaseApp(owner, base, { name: "Portal", document: portal() }),
    "created",
  ).app.id;
  got(await publishBaseApp(owner, base, app, { version }), "published");
  access.guest = await give("guest");
  access.friend = await give("friend", "edit");
  access.colleague = await give("colleague");
}, 120_000);
afterAll(tearDown);

describe("the own entries", () => {
  it("are all that anybody gets, through a link and directly", async () => {
    expect(await names(guest, at(page.orders))).toEqual(["Eigen 1", "Eigen 2"]);
    expect(await names(friend, at(page.orders))).toEqual([
      "Fremd 1",
      "Fremd 2",
    ]);
    expect(await names(guest, at(page.mine))).toEqual(["Fremd 1"]);
    expect(await names(friend, at(page.mine))).toEqual(["Eigen 1"]);
    // Nor is there more for whoever sees or manages the base.
    for (const n of ["colleague", "admin", "owner"] as const) {
      expect(await names(actor(n), at(page.orders)), n).toEqual([]);
      expect(await names(actor(n), at(page.mine)), n).toEqual([]);
      expect(await names(actor(n), at(page.views, block.own)), n).toEqual([]);
      expect(await summary(actor(n), block.board), n).toMatchObject({
        count: 0,
        summary: { [field.amount]: null },
      });
    }
    for (const n of ["member", "outsider"] as const) {
      for (const place of [
        at(page.orders),
        at(page.customers),
        at(page.views, block.all),
      ]) {
        expect(await list(actor(n), place), n).toEqual(NOT_FOUND);
      }
      expect(await summary(actor(n), block.all), n).toEqual(NOT_FOUND);
      expect(
        await getAppEntry(actor(n), at(page.customers), customer.own),
        n,
      ).toBeNull();
    }
  });

  it("are reached by their id alone, all others are like none", async () => {
    const deleted = await addEntry(owner, orders, {
      [orders.name]: "Gelöscht",
      [field.customer]: [customer.own],
    });
    got(await deleteBaseEntry(owner, base, orders.id, deleted, 1), "deleted");
    const own = (await getAppEntry(guest, at(page.orders), order.o1))!;
    expect(own.name).toBe("Eigen 1");
    const others = [
      ...[order.r1, order.r2, deleted, customer.own],
      ...[randomUUID(), order.o1.replace(/^./, "0")],
    ].filter((id) => id !== order.o1);
    for (const id of others) {
      expect(await getAppEntry(guest, at(page.orders), id), id).toBeNull();
    }
    // Read there, and not here.
    expect(await getAppEntry(guest, at(page.mine), order.o1)).toBeNull();
    expect(await getAppEntry(guest, at(page.mine), order.r1)).toEqual({
      ...{ id: order.r1, name: "Fremd 1", values: {} },
    });

    const path = (id: string) =>
      `/apps/${app}/pages/${page.orders}/entries/${id}`;
    const answers = await Promise.all(
      others.map(async (id) => said(await call("guest", "GET", path(id)))),
    );
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toContain("404");
    expect(await ok(call("guest", "GET", path(order.o1)))).toEqual(own);
  });

  it("follow whoever is the contact, at once", async () => {
    const change = (to: string) =>
      admin(
        `UPDATE app.base_entry SET doc = jsonb_set(doc, '{${field.contact}}', '"${to}"') WHERE id = '${customer.own}';`,
      );
    change(ids.colleague);
    try {
      expect(await names(guest, at(page.orders))).toEqual([]);
      expect(await getAppEntry(guest, at(page.orders), order.o1)).toBeNull();
      expect(await names(actor("colleague"), at(page.orders))).toEqual([
        "Eigen 1",
        "Eigen 2",
      ]);
    } finally {
      change(ids.guest);
    }
    expect(await names(guest, at(page.orders))).toHaveLength(2);
  });
});

describe("the values", () => {
  it("are those of the visible blocks, with names in place of ids", async () => {
    const entry = await getAppEntry(guest, at(page.orders), order.o1);
    expect(entry).toEqual({
      id: order.o1,
      name: "Eigen 1",
      values: {
        [field.amount]: 10,
        [field.state]: { id: option.open, name: "Stand open", color: "red" },
        [field.due]: "2026-02-01",
        [field.double]: 20,
        [field.who]: { id: ids.friend, name: "Konto friend" },
        [field.from]: [{ id: ids.guest, name: "Konto guest" }],
        [field.customer]: [HOTEL],
      },
    });
    const listed = got(await list(guest, at(page.orders)), "ok").items[0];
    expect(listed).toEqual({
      ...{ id: order.o1, name: "Eigen 1" },
      values: { [field.amount]: 10 },
    });
  });

  it("from another base are for those who see that", async () => {
    const theirs = (await getAppEntry(friend, at(page.orders), order.r1))!;
    expect(theirs.values).toMatchObject({
      [field.supplier]: ["Großhandel"],
      [field.price]: 7,
    });
    const asked = [
      { filter: where(field.supplier, "ne", null) },
      { sort: [{ fieldId: field.supplier, descending: false }] },
    ];
    for (const query of asked) {
      expect(
        await names(friend, at(page.views, block.all), query),
      ).toHaveLength(4);
      expect(
        await names(guest, at(page.views, block.all), query),
      ).toMatchObject({ status: "invalid" });
    }
    const all = got(await list(guest, at(page.views, block.all)), "ok");
    expect(JSON.stringify(all)).not.toContain(field.supplier);
    expect(JSON.stringify(all)).not.toContain("Großhandel");
  });

  it("have the name that was published, whatever stands in front since", async () => {
    const front = async (table: Table, id: string, after: string | null) => {
      const { version } = (await getBaseField(owner, base, table.id, id))!;
      got(
        await changeBaseField(owner, base, table.id, id, { version, after }),
        "changed",
      );
    };
    const look = async () => [
      await list(guest, at(page.orders)),
      await getAppEntry(guest, at(page.orders), order.o1),
      await list(guest, at(page.customers)),
      await list(guest, at(page.views, block.all)),
      await summary(guest, block.all),
      await names(guest, at(page.views, block.all), {
        sort: [{ fieldId: field.customer, descending: false }],
      }),
    ];
    const before = await look();
    expect(JSON.stringify(before)).not.toContain(SECRET);
    await front(orders, field.secret, null);
    await front(customers, field.remark, null);
    try {
      expect(await look()).toEqual(before);
    } finally {
      await front(orders, field.secret, field.amount);
      await front(customers, field.remark, field.contact);
    }
  });

  it("of a field that a new version leaves out are gone with it", async () => {
    const read = async () =>
      (await getAppEntry(guest, at(page.orders), order.o1))!.values;
    const inOrder = { sort: [{ fieldId: field.amount, descending: true }] };
    expect(await read()).toHaveProperty(field.due);
    await publish(portal(["state"]));
    try {
      expect(Object.keys(await read()).sort()).toEqual(
        [field.amount, field.state, field.customer].sort(),
      );
    } finally {
      await publish(portal());
    }
    expect(await read()).toHaveProperty(field.due);
    expect(await names(guest, at(page.orders), inOrder)).toEqual([
      "Eigen 2",
      "Eigen 1",
    ]);
  });
});

describe("what the app holds back", () => {
  it("is refused in every part of a call like what does not exist", async () => {
    const refusals = async (id: string) => {
      const filter = where(id, "eq", `${SECRET} 990`);
      const answers: unknown[] = [];
      for (const place of [
        at(page.orders),
        at(page.views, block.own),
        at(page.views, block.all),
      ]) {
        answers.push(
          await list(guest, place, { filter }),
          await list(guest, place, {
            filter: { match: "any", conditions: [filter] } as BaseFilter,
          }),
          await list(guest, place, {
            sort: [{ fieldId: id, descending: false }],
          }),
        );
      }
      answers.push(await summary(guest, block.all, { filter }));
      for (const query of [
        `filter=${encodeURIComponent(JSON.stringify({ [id]: { contains: "x" } }))}`,
        `sort=values.${id}`,
      ]) {
        const response = await call(
          "guest",
          "GET",
          `/apps/${app}/pages/${page.views}/blocks/${block.all}/entries?${query}`,
        );
        expect(response.status).toBe(400);
        answers.push(await said(response));
      }
      return JSON.stringify(answers).replaceAll(id, "?");
    };
    const invented = await refusals(randomUUID());
    expect(invented).toContain("Not a field that is shown here.");
    // Hidden, only in the way to the own ones, only for others, of another table, a button, and calculated when read.
    for (const key of ["secret", "contact", "cost", "year", "file"] as const) {
      expect(await refusals(field[key]), key).toBe(invented);
    }
    // The name goes by "name" where nothing shows the field.
    const byName = [{ fieldId: orders.name, descending: true }];
    expect(await names(guest, at(page.orders), { sort: byName })).toMatchObject(
      { status: "invalid" },
    );
    expect(
      await names(guest, at(page.orders), {
        sort: [{ fieldId: "name", descending: true }],
      }),
    ).toEqual(["Eigen 2", "Eigen 1"]);
  });

  it("is found by no word, order, sum or group", async () => {
    for (const q of [SECRET, `${SECRET} 990`, "Kunden", "geheim"]) {
      expect(await names(guest, at(page.orders), { q })).toEqual([]);
      expect(await names(guest, at(page.views, block.all), { q })).toEqual([]);
      expect(await summary(guest, block.all, { q })).toMatchObject({
        count: 0,
        groups: [],
      });
    }
    expect(await names(guest, at(page.orders), { q: "eIGEN 2" })).toEqual([
      "Eigen 2",
    ]);
    // Without the order by the hidden field, which would be Fremd 2 in front.
    expect(await names(guest, at(page.views, block.all))).toEqual([
      ...["Eigen 1", "Eigen 2", "Fremd 1", "Fremd 2"],
    ]);
    const all = got(await summary(guest, block.all), "ok");
    expect(all).toEqual({
      status: "ok",
      count: 4,
      summary: { [field.amount]: 245 },
      groups: [
        {
          value: { name: RIVAL },
          count: 2,
          summary: { [field.amount]: 215 },
        },
        {
          value: { name: HOTEL },
          count: 2,
          summary: { [field.amount]: 30 },
        },
      ],
      moreGroups: false,
    });
    // A group by a hidden field is none.
    expect(await summary(guest, block.own)).toMatchObject({
      count: 1,
      groups: [],
    });
  });

  it("is a page or a block like one that never was", async () => {
    const places = [
      at(page.hidden),
      at(page.views, block.hidden),
      at(page.views, block.chart),
      at(page.views, block.files),
      at(page.views, block.year),
      at(page.views),
      at(createBlockId()),
      at(page.views, createBlockId()),
      at(page.orders, block.all),
      { ...at(page.orders), appId: randomUUID() },
    ];
    for (const place of places) {
      expect(await list(guest, place)).toEqual(NOT_FOUND);
      if (!place.blockId) {
        expect(await getAppEntry(guest, place, order.o1)).toBeNull();
      }
    }
    const paths = places.map(
      ({ appId, pageId, blockId }) =>
        `/apps/${appId}/pages/${pageId}/${blockId ? `blocks/${blockId}/` : ""}entries`,
    );
    const answers = await Promise.all(
      paths.map(async (path) => said(await call("guest", "GET", path))),
    );
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toContain("404");
    // For whoever manages the base what is held back is there, as in the app itself.
    expect(await names(owner, at(page.hidden))).toHaveLength(4);
    expect(await names(owner, at(page.views, block.hidden))).toHaveLength(4);
    expect(await names(actor("admin"), at(page.hidden))).toEqual(NOT_FOUND);
    expect(await names(actor("admin"), at(page.customers))).toHaveLength(2);
  });
});

describe("a call", () => {
  it("only narrows down what view and block let through", async () => {
    // Open ones of the view, from 20 on in the block, and the own ones.
    expect(await names(guest, at(page.views, block.own))).toEqual(["Eigen 2"]);
    expect(await names(friend, at(page.views, block.own))).toEqual([]);
    const everything: BaseFilter = {
      match: "any",
      conditions: [
        ...where(field.amount, "gte", 0).conditions,
        ...where(field.amount, "lt", 0).conditions,
      ],
    };
    expect(
      await names(guest, at(page.views, block.own), { filter: everything }),
    ).toEqual(["Eigen 2"]);
    expect(
      await summary(guest, block.own, { filter: everything }),
    ).toMatchObject({ count: 1 });
    for (const [filter, found] of [
      [where(field.amount, "lte", 15), ["Eigen 1", "Fremd 1"]],
      [where(field.state, "eq", option.done), ["Fremd 2"]],
      [where(field.state, "ne", option.open), ["Fremd 2"]],
      [where(field.customer, "eq", customer.own), ["Eigen 1", "Eigen 2"]],
      // What is not known is neither found nor told.
      [where(field.state, "eq", randomUUID()), []],
      [where(field.customer, "eq", randomUUID()), []],
    ] as const) {
      expect(
        await names(guest, at(page.views, block.all), { filter }),
        JSON.stringify(filter),
      ).toEqual(found);
    }
    expect(
      await list(guest, at(page.views, block.all), {
        filter: where(field.amount, "contains", "1"),
      }),
    ).toMatchObject({ status: "invalid", field: "filter" });
  });

  it("goes on from its cursor as long as the access lasts", async () => {
    const place = at(page.views, block.all);
    const query = { sort: [{ fieldId: field.amount, descending: true }] };
    const found: (string | null)[] = [];
    let after: AppEntryCursor | null = null;
    do {
      const next: Awaited<ReturnType<typeof list>> = await listAppEntries(
        guest,
        place,
        { ...query, limit: 3, after },
      );
      const one = got(next, "ok");
      found.push(...one.items.map(({ name }) => name));
      after = one.next;
    } while (after);
    expect(found).toEqual(["Fremd 2", "Eigen 2", "Fremd 1", "Eigen 1"]);
    // Not in another order than the one it was made in.
    const { next } = got(
      await list(guest, place, { ...query, limit: 1 }),
      "ok",
    );
    expect(await list(guest, place, { after: next! })).toMatchObject({
      status: "invalid",
      field: "cursor",
    });

    const path = `/apps/${app}/pages/${page.views}/blocks/${block.all}/entries`;
    type Page = { data: object[]; nextCursor: string };
    const first = await ok<Page>(call("guest", "GET", `${path}?limit=1`));
    const cursor = encodeURIComponent(first.nextCursor);
    const again = `${path}?limit=1&cursor=${cursor}`;
    const second = await ok<Page>(call("guest", "GET", again));
    expect(second.data).not.toEqual(first.data);
    for (const [who, address] of [
      ["friend", again],
      ["guest", `${again}&q=Eigen`],
      ["guest", `${again}&sort=name`],
      ["guest", `${path}?cursor=${cursor.slice(0, -4)}AAAA`],
      [
        "guest",
        `/apps/${app}/pages/${page.orders}/entries?limit=1&cursor=${cursor}`,
      ],
    ] as const) {
      const response = await call(who, "GET", address);
      expect(response.status, address).toBe(400);
      expect((await response.json()).error.field, address).toBe("cursor");
    }
    // It tells nothing by itself.
    const read = Buffer.from(first.nextCursor, "base64url").toString("latin1");
    expect(read).not.toMatch(/position|keys/);
    expect(read).not.toContain(order.o1);

    got(
      await endAppAccess(
        owner,
        base,
        app,
        access.guest.id,
        access.guest.version,
      ),
      "ended",
    );
    try {
      const refused = await said(await call("guest", "GET", again));
      expect(refused).toBe(
        await said(
          await call(
            "guest",
            "GET",
            `/apps/${randomUUID()}/pages/${page.views}/blocks/${block.all}/entries`,
          ),
        ),
      );
      expect(await list(guest, place, { after: next! })).toEqual(NOT_FOUND);
      expect(await getAppEntry(guest, at(page.orders), order.o1)).toBeNull();
      expect(await summary(guest, block.all)).toEqual(NOT_FOUND);
    } finally {
      access.guest = await give("guest");
    }
    expect(await names(guest, at(page.orders))).toHaveLength(2);
  });

  it("is answered as described, without a word about the base", async () => {
    const pages = `/apps/${app}/pages`;
    const views = `${pages}/${page.views}/blocks`;
    const paths = [
      `${pages}/${page.orders}/entries`,
      `${pages}/${page.orders}/entries/${order.o1}`,
      `${pages}/${page.customers}/entries`,
      `${views}/${block.all}/entries`,
      `${views}/${block.all}/entries/summary`,
      `${views}/${block.board}/entries/summary`,
    ];
    for (const path of paths) {
      const response = await call("guest", "GET", path);
      expect(response.status, path).toBe(200);
      const text = await response.text();
      const answer = appEntryEndpoints.find((one) =>
        new RegExp(`^${one.path.replace(/\{\w+\}/g, "[^/]+")}$`).test(
          `/api/v1${path}`,
        ),
      )!.responses[200] as z.ZodType;
      const told = JSON.parse(text) as object;
      expect(answer.parse(told), path).toEqual(told);
      for (const hidden of [
        ...[SECRET, base, orders.id, customers.id, elsewhere.id],
        ...[field.secret, field.contact, field.supplier, field.price],
        ...[customer.rival, "version", "hidden", "buketz.test"],
      ]) {
        // The list of the customers has their ids.
        if (path.includes(page.customers) && hidden === customer.rival)
          continue;
        expect(text, `${path} ${hidden}`).not.toContain(hidden);
      }
    }
    // Nothing else opens by it.
    for (const path of [
      `/bases/${base}/tables/${orders.id}/entries`,
      `/bases/${base}/tables/${orders.id}/entries/${order.o1}`,
      `/bases/${base}/tables/${orders.id}/entries/summary`,
    ]) {
      expect((await call("guest", "GET", path)).status, path).toBe(404);
    }
  });
});

describe("a board", () => {
  it("has the options of its field as columns and counts the own ones", async () => {
    const column = (key: keyof typeof option, count: number, amount = null) =>
      expect.objectContaining({
        value: { id: option[key], name: `Stand ${key}`, color: "red" },
        count,
        summary: { [field.amount]: count ? expect.any(Number) : amount },
      });
    expect(await summary(guest, block.board)).toMatchObject({
      count: 2,
      summary: { [field.amount]: 15 },
      groups: [column("open", 2), column("done", 0), column("lost", 0)],
    });
    expect(await summary(friend, block.board)).toMatchObject({
      groups: [column("open", 1), column("done", 1), column("lost", 0)],
    });
    expect(
      got(await list(guest, at(page.views, block.board)), "ok").items[0]!
        .values,
    ).toHaveProperty(field.state);
  });
});

describe("what leads nowhere by now", () => {
  it("leaves nothing where it held something back", async () => {
    // Without the way to the own entries there is no page, and no view without one of its conditions.
    await without(customers, field.contact, async () => {
      expect(await list(guest, at(page.orders))).toEqual(NOT_FOUND);
      expect(await getAppEntry(guest, at(page.orders), order.o1)).toBeNull();
      expect(await list(guest, at(page.views, block.board))).toEqual(NOT_FOUND);
      expect(await names(guest, at(page.views, block.all))).toHaveLength(4);
    });
    for (const id of [field.state, field.secret]) {
      await without(orders, id, async () => {
        expect(await list(guest, at(page.views, block.own))).toEqual(NOT_FOUND);
        expect(await summary(guest, block.own)).toEqual(NOT_FOUND);
        expect(await names(guest, at(page.orders))).toHaveLength(2);
      });
    }
    await without(orders, field.amount, async () => {
      const { items } = got(await list(guest, at(page.orders)), "ok");
      expect(items.map(({ values }) => values)).toEqual([{}, {}]);
    });
    expect(await names(guest, at(page.views, block.own))).toEqual(["Eigen 2"]);
  });

  it("holds a view back while values that it asks for are still to come", async () => {
    const conversion = randomUUID();
    const convert = (id: string | null) =>
      admin(
        `UPDATE app.base_field SET conversion_id = ${id ? `'${id}'` : "NULL"} WHERE id = '${field.secret}';`,
      );
    const readAmount = async () =>
      (await getAppEntry(guest, at(page.orders), order.o1))!.values[
        field.amount
      ];
    convert(conversion);
    try {
      expect(await list(guest, at(page.views, block.own))).toEqual(NOT_FOUND);
      const { pages } = (await openApp(guest, app))!;
      expect(JSON.stringify(pages)).not.toContain(block.own);
      expect(await readAmount()).toBe(10);
    } finally {
      convert(null);
    }
    expect(await names(guest, at(page.views, block.own))).toEqual(["Eigen 2"]);
    // A shown one is empty as long as it lasts.
    const amount = (id: string) =>
      admin(
        `UPDATE app.base_field SET conversion_id = ${id} WHERE id = '${field.amount}';`,
      );
    amount(`'${conversion}'`);
    try {
      expect(await readAmount()).toBeUndefined();
    } finally {
      amount("NULL");
    }
  });
});

describe("in a personal area", () => {
  it("shows what lies in the base to those with access, and nobody else", async () => {
    const member = actor("member");
    const own = await newOwnBase(member, "Privat");
    const friends = await newTable(member, own, "Freunde");
    const gifts = await newTable(member, own, "Geschenke");
    const to = await addField(member, gifts, {
      ...{ name: "Für", type: "link" },
      link: { kind: "entry", tableId: friends.id, multiple: true },
    });
    const one = await addEntry(member, friends, { [friends.name]: "Ada" });
    const gift = await addEntry(member, gifts, {
      ...{ [gifts.name]: "Buch", [to.id]: [one] },
    });
    const pageId = createBlockId();
    const document = {
      version: 1,
      pages: [
        {
          ...{ id: pageId, name: "Liste", kind: "list", tableId: gifts.id },
          blocks: [{ ...frame(0), type: "linked", fieldId: to.id }],
        },
      ],
    } as unknown as AppDocument;
    const appId = got(
      await createBaseApp(member, own, { name: "Liste", document }),
      "created",
    ).app.id;
    got(await publishBaseApp(member, own, appId, { version: 1 }), "published");
    got(
      await giveAppAccess(member, own, appId, {
        ...{ holder: { accountId: ids.guest }, level: "view" as const },
      }),
      "granted",
    );
    expect(await getAppEntry(guest, { appId, pageId }, gift)).toEqual({
      ...{ id: gift, name: "Buch", values: { [to.id]: ["Ada"] } },
    });
    for (const n of ["owner", "admin", "friend", "outsider"] as const) {
      const place = { appId, pageId, blockId: null };
      expect(await list(actor(n), place), n).toEqual(NOT_FOUND);
    }
  });
});

describe("in the database", () => {
  it("nobody reaches past it, whatever they call or set", () => {
    const reach = `ROW('${base}', '{}', 'app.base_entry e')::app.base_reach`;
    for (const call of [
      `app.page_of_entries('${orders.id}', '{"limit": 5}', ${reach})`,
      `app.summary_of_entries('${orders.id}', '{}', ${reach})`,
      `app.links_of_entries('${orders.id}', '{${order.r1}}', NULL, 5, ${reach})`,
      `app.lookups_of_entries('${orders.id}', '{${order.r1}}', '{${field.from}}', 5, ${reach})`,
      `app.base_link_ends('${orders.id}', ${reach})`,
      `app.base_linked_fields('${orders.id}', '{}', ${reach})`,
      `app.base_filter_part('[]', '', 0)`,
      `app.app_source('${app}', '${ids.guest}', '{}', true, '${page.hidden}', NULL, true)`,
      `app.read_app_entries('${app}', '${ids.friend}', '{}', true, '${page.orders}', NULL, '{"limit": 5}')`,
      `app.summarize_app_view('${app}', '${ids.friend}', '{}', true, '${page.views}', '${block.all}', '{}')`,
      `app.shown_version(NULL, '{}', true, true)`,
      `app.app_own_sql('[]', '${ids.guest}')`,
      `app.app_value('1', 'number', NULL)`,
    ]) {
      expect(acting("guest", `SELECT ${call};`), call).toContain(
        "permission denied",
      );
    }
    // Nobody can be somebody of the base by a request or a setting either.
    const request = JSON.stringify({
      ...{ limit: 5, base_id: base, entries: "app.base_entry e", names: {} },
      reach: { base_id: base },
    });
    for (const setting of [
      "buketz.base_reach",
      "buketz.reach",
      "buketz.app",
      "buketz.only_private_place",
      "buketz.inspection_access",
    ]) {
      expect(
        acting(
          "guest",
          `SELECT set_config('${setting}', '${base}', true) \\g /dev/null
SELECT 'page ' || count(*) FROM app.base_entry_page('${orders.id}', '${request}');
SELECT 'summary ' || COALESCE(app.base_entry_summary('${orders.id}', '${request}')::text, 'none');
SELECT 'links ' || count(*) FROM app.base_entry_links('${orders.id}', '{${order.r1}}', NULL, 5);
SELECT 'lookups ' || count(*) FROM app.base_entry_lookups('${orders.id}', '{${order.r1}}', '{${field.from}}', 5);`,
        ).trim(),
        setting,
      ).toBe("page 0\nsummary none\nlinks 0\nlookups 0");
    }
    // Everything internal that takes such a reach, also what comes later.
    expect(
      sql(`SELECT COALESCE(string_agg(p.proname, ','), '') FROM pg_proc p
 WHERE p.pronamespace = 'app'::regnamespace AND has_function_privilege('buketz_app', p.oid, 'EXECUTE')
   AND p.proargtypes::oid[] && ARRAY['app.base_reach'::regtype::oid, 'app.app_source'::regtype::oid]`),
    ).toBe("");
  });
});

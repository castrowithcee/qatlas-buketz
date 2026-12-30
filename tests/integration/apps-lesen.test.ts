import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { sectionsOf } from "@/app/_ui/apps/groups";
import { appEntryEndpoints } from "@/lib/api/endpoints/app-entries";
import {
  createBaseApp,
  endAppAccess,
  getAppEntry,
  getAppFile,
  giveAppAccess,
  listAppEntries,
  openApp,
  publishBaseApp,
  readAppChart,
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
  changeBase,
  changeBaseEntry,
  changeBaseField,
  changeBaseView,
  createBase,
  createBaseFieldOption,
  createBaseView,
  deleteBaseEntry,
  deleteBaseField,
  getBaseField,
  restoreBaseField,
  summarizeBaseEntries,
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
import { filesScanned } from "./stack";

// What an app shows of the entries of its base to whoever uses it. The operations run against the runtime role through
// psql-db.ts. The guest is the contact of one hotel and the friend that of the other, neither is in the base. The
// colleague has access to the app and no entry, the owner manages the base, the admin sees it, the member has nothing.
vi.mock("@/lib/db", async () => import("./psql-db"));

const CONTENT = "Lieferschein der Bestellung";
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
  | "cost"
  | "label"
  | "suppliers"
  | "broken"
  | "tasks"
  | "open",
  string
>;
const option = {} as Record<"open" | "done" | "lost", string>;
const view = {} as Record<
  | "all"
  | "open"
  | "board"
  | "chart"
  | "files"
  | "year"
  | "plain"
  | "sorted"
  | "bySupplier"
  | "byYear",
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
  ownChart: createBlockId(),
  bySupplier: createBlockId(),
  byYear: createBlockId(),
  tags: createBlockId(),
  plain: createBlockId(),
};
/** At the first order of the hotel, of which the last ones are never shown. */
const file = {} as Record<
  "shown" | "single" | "deleted" | "pending" | "blocked" | "elsewhere",
  string
>;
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
  "label",
  "suppliers",
  "broken",
  "open",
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
          shown(view.chart, 7, block.ownChart, { own }),
          shown(view.bySupplier, 8, block.bySupplier),
          shown(view.byYear, 9, block.byYear),
          shown(view.sorted, 10, block.tags, { own }),
          shown(view.plain, 11, block.plain, { own }),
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
const chart = (who: Actor, blockId: string, query: AppEntriesQuery = {}) =>
  readAppChart(who, { ...at(page.views), blockId }, query);
const opened = async (who: Actor, blockId: string) =>
  (await openApp(who, app))!.pages
    .flatMap(({ blocks }) => blocks)
    .find(({ id }) => id === blockId);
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

/** Files at the first order of the hotel, those that nobody gets through the app among them. */
async function addFiles(other: string) {
  for (const name of [
    "shown",
    "single",
    "deleted",
    "pending",
    "blocked",
    "elsewhere",
  ] as const) {
    const place = name === "elsewhere" ? other : base;
    file[name] = (
      await ok(
        call(
          "owner",
          "POST",
          `/bases/${place}/files?name=${name}.txt`,
          CONTENT,
        ),
        201,
      )
    ).id;
  }
  got(
    await changeBaseEntry(owner, base, orders.id, order.o1, {
      version: Number(
        sql(`SELECT version FROM app.base_entry WHERE id = '${order.o1}'`),
      ),
      values: { [field.file]: Object.values(file) },
    }),
    "changed",
  );
  await filesScanned(ws.own);
  admin(`UPDATE app.file SET only_for = '${ids.guest}' WHERE id = '${file.single}';
UPDATE app.file SET deleted_at = now() WHERE id = '${file.deleted}';
UPDATE app.file_version SET scan_state = 'pending', scanned_at = NULL, scan_tried_at = 'infinity' WHERE file_id = '${file.pending}';
UPDATE app.file_version SET scan_state = 'blocked', threat = 'Test', scanned_at = now() WHERE file_id = '${file.blocked}';`);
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
  // Of what lies in the base alone, of another one, with an error that names what is hidden, and of tasks.
  await add(orders, "label", {
    type: "formula",
    formula: { stored: `{#${field.customer}} & " " & {#${field.amount}}` },
  });
  await add(orders, "suppliers", {
    type: "formula",
    formula: { stored: `COUNT({#${field.supplier}})` },
  });
  await add(orders, "broken", {
    type: "formula",
    formula: { stored: `VALUE({#${field.secret}}) + YEAR(TODAY())` },
  });
  await add(orders, "tasks", {
    type: "link",
    link: { kind: "task", multiple: true },
  });
  await add(orders, "open", {
    type: "formula",
    formula: { stored: `COUNT({#${field.tasks}})` },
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
  await addFiles(other);

  const addView = async (
    key: keyof typeof view,
    presentation: "table" | "gallery" | "board" | "chart",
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
  // It lists more than it draws.
  const total = { summary: "sum", fieldId: field.amount };
  await addView("chart", "chart", {
    fields: [field.secret, field.due],
    group: { fieldId: field.customer },
    chart: {
      ...{ kind: "column", value: total },
      secondGroup: { fieldId: field.state },
    },
  });
  await addView("bySupplier", "chart", { group: { fieldId: field.supplier } });
  await addView("byYear", "chart", { group: { fieldId: field.year } });
  await addView("plain", "table", { fields: [field.amount] });
  await addView("sorted", "gallery", {
    fields: [field.customer, field.year],
    imageField: field.file,
    sort: [{ fieldId: field.customer, descending: true }],
    group: { fieldId: field.customer },
    summaries: { [field.customer]: "count", [field.year]: "sum" },
  });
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
        [field.year]: expect.any(Number),
        [field.label]: `${HOTEL} 10`,
        [field.file]: [
          {
            id: file.shown,
            name: "shown.txt",
            contentType: expect.any(String),
            size: expect.any(Number),
          },
        ],
      },
    });
    const listed = got(await list(guest, at(page.orders)), "ok").items[0];
    expect(listed).toEqual({
      ...{ id: order.o1, name: "Eigen 1" },
      values: { [field.amount]: 10 },
    });
  });

  it("come with how they read, as far as the account learns anything of them", async () => {
    const show = (format: string, currency: string) =>
      admin(
        `UPDATE app.base_field SET number_format = '${format}', currency = ${currency} WHERE id IN ('${field.amount}', '${field.cost}');`,
      );
    const euro = { format: { kind: "currency", currency: "EUR" } };
    show("currency", "'EUR'");
    try {
      const { fields } = (await openApp(guest, app))!;
      expect(fields).toMatchObject({
        [field.amount]: { name: "Feld amount", type: "number", ...euro },
        [field.double]: { type: "formula", valueType: "number" },
        [field.year]: { type: "formula", valueType: "number" },
        [field.label]: { type: "formula", valueType: "text" },
        [field.from]: { type: "lookup", valueType: "person" },
        [field.due]: { type: "date" },
      });
      expect(fields[field.due]).toEqual({ name: "Feld due", type: "date" });
      // It reads another base, which only the friend sees.
      expect(fields[field.price]).toEqual({
        name: "Feld price",
        type: "lookup",
      });
      const theirs = (await openApp(friend, app))!.fields;
      expect(theirs[field.price]).toEqual({
        ...{ name: "Feld price", type: "lookup", valueType: "number" },
        ...euro,
      });
    } finally {
      show("plain", "NULL");
    }
    expect((await openApp(guest, app))!.fields[field.amount]).toEqual({
      name: "Feld amount",
      type: "number",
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
      at(page.views, block.files),
      at(page.views, block.bySupplier),
      at(page.views, block.byYear),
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
    // One after the other: only so many may run at once.
    const answers = new Set<string>();
    for (const path of paths) {
      answers.add(await said(await call("guest", "GET", path)));
    }
    expect(answers.size).toBe(1);
    expect([...answers][0]).toContain("404");
    // For whoever manages the base what is held back is there, as in the app itself.
    expect(await names(owner, at(page.hidden))).toHaveLength(4);
    expect(await names(owner, at(page.views, block.hidden))).toHaveLength(4);
    expect(await names(actor("admin"), at(page.hidden))).toEqual(NOT_FOUND);
    expect(await names(actor("admin"), at(page.customers))).toHaveLength(2);
  });
});

describe("an id that is none", () => {
  it("finds nothing, whatever is in it", async () => {
    for (const id of ["a\0b", "\0", "ü", "x".repeat(5000), "' OR 1=1"]) {
      for (const place of [
        at(id),
        at(page.views, id),
        { ...at(page.orders), appId: id },
      ]) {
        expect(await list(guest, place)).toEqual(NOT_FOUND);
        expect(await getAppEntry(guest, place, id)).toBeNull();
        expect(await getAppFile(guest, place, order.o1, id)).toBeNull();
      }
      expect(await summary(guest, id)).toEqual(NOT_FOUND);
      expect(await chart(guest, id)).toEqual(NOT_FOUND);
    }
    const pages = `/apps/${app}/pages`;
    for (const id of ["%00", "a%00b", "%F0%9F%8D%B7"]) {
      for (const path of [
        `${pages}/${id}/entries`,
        `${pages}/${page.views}/blocks/${id}/entries`,
        `${pages}/${page.views}/blocks/${id}/entries/summary`,
        `${pages}/${page.views}/blocks/${id}/chart`,
      ]) {
        const { status } = await call("guest", "GET", path);
        expect([400, 404], `${path} ${status}`).toContain(status);
      }
    }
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
      `${views}/${block.chart}/chart`,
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
        ...[customer.rival, "version", "hidden", "qatlas-one.test"],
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
  it("has the options of the own entries as columns, and tells of no other one", async () => {
    const column = (key: keyof typeof option, count: number) =>
      expect.objectContaining({
        value: { id: option[key], name: `Stand ${key}`, color: "red" },
        count,
        summary: { [field.amount]: expect.any(Number) },
      });
    const mine = await summary(guest, block.board);
    expect(mine).toMatchObject({
      count: 2,
      summary: { [field.amount]: 15 },
      groups: [column("open", 2)],
    });
    expect(JSON.stringify(mine)).not.toContain(option.done);
    expect(JSON.stringify(mine)).not.toContain("Stand lost");
    expect(await summary(friend, block.board)).toMatchObject({
      groups: [column("open", 1), column("done", 1)],
    });
    expect(
      got(await list(guest, at(page.views, block.board)), "ok").items[0]!
        .values,
    ).toHaveProperty(field.state);
  });
});

describe("the own ones by what they are linked with", () => {
  it("are ordered, grouped and counted", async () => {
    const place = at(page.views, block.tags);
    expect(await names(guest, place)).toEqual(["Eigen 1", "Eigen 2"]);
    expect(await summary(guest, block.tags)).toEqual({
      ...{ status: "ok", count: 2, summary: { [field.customer]: 2 } },
      groups: [
        {
          ...{ value: { name: HOTEL }, count: 2 },
          summary: { [field.customer]: 2 },
        },
      ],
      moreGroups: false,
    });
    for (const [filter, found] of [
      [where(field.customer, "eq", customer.own), ["Eigen 1", "Eigen 2"]],
      [where(field.customer, "eq", customer.rival), []],
      [where(field.customer, "ne", null), ["Eigen 1", "Eigen 2"]],
    ] as const) {
      expect(await names(guest, place, { filter })).toEqual(found);
    }
  });

  it("form groups by several options as well", async () => {
    const tags = await addField(owner, orders, {
      ...{ name: "Merkmale", type: "multi_select" },
    });
    const tag = got(
      await createBaseFieldOption(owner, base, orders.id, tags.id, {
        ...{ name: "Eilig", color: "red" },
      }),
      "created",
    ).option.id;
    const change = (views: string) =>
      admin(`UPDATE app.base_app_version SET views = ${views}
 WHERE app_id = '${app}' AND number = (SELECT max(number) FROM app.base_app_version WHERE app_id = '${app}');`);
    const before = sql(
      `SELECT views FROM app.base_app_version WHERE app_id = '${app}' ORDER BY number DESC LIMIT 1`,
    );
    admin(`UPDATE app.base_entry SET doc = doc || '{"${tags.id}": ["${tag}"]}'
 WHERE id IN ('${order.o1}', '${order.r1}');`);
    change(
      `jsonb_set(jsonb_set(views, '{${view.sorted},options,group}', '{"fieldId": "${tags.id}"}'),
                 '{${view.sorted},options,fields}', '["${tags.id}"]')`,
    );
    try {
      expect(await summary(guest, block.tags)).toMatchObject({
        count: 2,
        groups: [
          { value: { id: tag, name: "Eilig" }, count: 1 },
          { value: null, count: 1 },
        ],
      });
    } finally {
      change(`'${before.replaceAll("'", "''")}'::jsonb`);
    }
  });
});

describe("a formula that nothing keeps", () => {
  it("is told where all that it reads is there for the account", async () => {
    const mine = (await getAppEntry(guest, at(page.orders), order.o1))!;
    expect(mine.values).toMatchObject({
      [field.label]: `${HOTEL} 10`,
      [field.year]: expect.any(Number),
    });
    // One lies in another base, one reads tasks, and one has an error, which is told to nobody.
    for (const key of ["suppliers", "open", "broken"] as const) {
      expect(mine.values, key).not.toHaveProperty(field[key]);
    }
    const theirs = (await getAppEntry(friend, at(page.orders), order.r1))!;
    expect(theirs.values).toMatchObject({
      [field.label]: `${RIVAL} 15`,
      [field.suppliers]: 1,
    });
    expect(theirs.values).not.toHaveProperty(field.open);
    const listed = got(await list(guest, at(page.views, block.tags)), "ok");
    expect(listed.items.map(({ values }) => typeof values[field.year])).toEqual(
      ["number", "number"],
    );
  });

  it("tells nothing of what it is made from, and neither filters nor orders", async () => {
    const place = at(page.views, block.tags);
    const answers = [
      await getAppEntry(guest, at(page.orders), order.o1),
      await list(guest, place),
      await list(guest, place, { filter: where(field.year, "eq", 2026) }),
      await list(guest, place, {
        sort: [{ fieldId: field.year, descending: false }],
      }),
      await summary(guest, block.tags),
    ];
    const told = JSON.stringify(answers);
    for (const hidden of [SECRET, RIVAL, "live", "formula", "Berechnung"]) {
      expect(told, hidden).not.toContain(hidden);
    }
    expect(answers[2]).toMatchObject({ status: "invalid", field: "filter" });
    expect(answers[3]).toMatchObject({ status: "invalid", field: "sort" });
    const shown = await opened(guest, block.tags);
    expect(shown).toMatchObject({
      options: { summaries: { [field.customer]: "count" } },
    });
    // The view whose filter needs one is not there at all.
    expect(await opened(guest, block.year)).toBeUndefined();
  });

  it("has only what it reads given to the server, of the own entries", async () => {
    const needs = (fields: string[], links: string[] = []) =>
      JSON.stringify([{ via: [], values: fields, links }]);
    const sources = (n: Name, entries: string[], asked: string) =>
      acting(
        n,
        `SELECT app.app_formula_sources('${app}', '${page.orders}', NULL, '{${entries.join()}}', '${asked}', 100000);`,
      );
    const own = sources(
      "guest",
      [order.o1, order.r1],
      needs([field.amount], [field.customer]),
    );
    expect(own).toContain(order.o1);
    expect(own).toContain('"accounts"');
    expect(own).not.toContain(order.r1);
    for (const id of [field.due, field.contact, field.remark, field.cost]) {
      expect(sources("guest", [order.o1], needs([id])).trim(), id).toBe("");
    }
    const fields = acting(
      "guest",
      `SELECT app.app_formulas('${app}', '${page.orders}', NULL);`,
    );
    for (const id of [field.contact, field.remark, field.supplier]) {
      expect(fields, id).not.toContain(id);
    }
    for (const n of ["member", "outsider"] as const) {
      expect(sources(n, [order.o1], needs([field.amount])).trim(), n).toBe("");
    }
    expect(
      acting(
        "guest",
        `SELECT app.app_formulas('${app}', '${page.hidden}', NULL);`,
      ).trim(),
    ).toBe("");
  });
});

describe("a file", () => {
  const path = (entry: string, id: string, place = `pages/${page.orders}`) =>
    `/apps/${app}/${place}/entries/${entry}/files/${id}/content`;

  it("comes with its content through the entry that shows it", async () => {
    expect(
      await getAppFile(guest, at(page.orders), order.o1, file.shown),
    ).toMatchObject({ name: "shown.txt" });
    const answer = await call("guest", "GET", path(order.o1, file.shown));
    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
    expect(answer.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(await answer.text()).toBe(CONTENT);
    const shown = path(order.o1, file.shown);
    const part = await call("guest", "GET", shown, undefined, {
      Range: "bytes=1-3",
    });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe(CONTENT.slice(1, 4));
    // Also in a view, and nowhere where no field shows it.
    const views = (id: string) => `pages/${page.views}/blocks/${id}`;
    const inView = path(order.o1, file.shown, views(block.tags));
    expect((await call("guest", "GET", inView)).status).toBe(200);
    const elsewhere = path(order.o1, file.shown, views(block.plain));
    expect((await call("guest", "GET", elsewhere)).status).toBe(404);
  });

  it("is like none for everybody and everything else", async () => {
    const paths: [Name, string][] = [
      ...(
        ["single", "deleted", "pending", "blocked", "elsewhere"] as const
      ).map((key): [Name, string] => ["guest", path(order.o1, file[key])]),
      ["guest", path(order.o2, file.shown)],
      ["guest", path(order.r1, file.shown)],
      ["guest", path(order.o1, file.shown, `pages/${page.hidden}`)],
      ["guest", path(order.o1, file.shown, `pages/${page.mine}`)],
      ["friend", path(order.o1, file.shown)],
      ["member", path(order.o1, file.shown)],
      ["outsider", path(order.o1, file.shown)],
    ];
    const none = await said(
      await call("guest", "GET", path(order.o1, randomUUID())),
    );
    expect(none).toContain("404");
    for (const [n, one] of paths) {
      expect(await said(await call(n, "GET", one)), `${n} ${one}`).toBe(none);
    }
    // Seeing it in the app opens no other way to it.
    for (const more of ["", "/content", "/usages"]) {
      const direct = `/files/${file.shown}${more}`;
      expect((await call("guest", "GET", direct)).status, more).toBe(404);
    }
  });
});

describe("a chart", () => {
  it("draws the entries that the account sees", async () => {
    const all = got(await chart(guest, block.chart), "ok");
    expect(all).toMatchObject({
      ...{ count: 4, amount: 245 },
      groups: [
        { value: { name: RIVAL }, count: 2, amount: 215 },
        { value: { name: HOTEL }, count: 2, amount: 30 },
      ],
    });
    expect(all.secondGroups.map(({ amount }) => amount)).toEqual([45, 200]);
    expect(all.groups[0]!.split).toEqual([
      { count: 1, amount: 15 },
      { count: 1, amount: 200 },
    ]);
    expect(await chart(guest, block.ownChart)).toEqual({
      ...{ status: "ok", count: 2, amount: 30 },
      groups: [
        {
          ...{ value: { name: HOTEL }, count: 2, amount: 30 },
          split: [{ count: 2, amount: 30 }],
        },
      ],
      secondGroups: [
        {
          value: { id: option.open, name: "Stand open", color: "red" },
          ...{ count: 2, amount: 30 },
        },
      ],
    });
    expect(await chart(actor("colleague"), block.ownChart)).toEqual({
      ...{ status: "ok", count: 0, amount: null },
      ...{ groups: [], secondGroups: [] },
    });
    expect(
      await chart(guest, block.chart, {
        filter: where(field.state, "eq", option.done),
      }),
    ).toMatchObject({ count: 1, amount: 200 });
    // Of nothing but what it draws.
    for (const id of [field.secret, field.due, randomUUID()]) {
      expect(
        await chart(guest, block.chart, { filter: where(id, "ne", null) }),
      ).toMatchObject({
        message: expect.stringContaining("Not a field that is shown here."),
      });
    }
  });

  it("opens with what it draws alone, and leads to no entries", async () => {
    const shown = await opened(guest, block.chart);
    expect(shown).toMatchObject({
      presentation: "chart",
      options: {
        fields: [],
        group: { fieldId: field.customer },
        chart: {
          kind: "column",
          value: { summary: "sum", fieldId: field.amount },
          secondGroup: { fieldId: field.state },
        },
      },
    });
    expect(JSON.stringify(shown)).not.toContain(field.secret);
    expect(JSON.stringify(shown)).not.toContain(field.due);
    const place = at(page.views, block.chart);
    expect(await list(guest, place)).toEqual(NOT_FOUND);
    expect(await summary(guest, block.chart)).toEqual(NOT_FOUND);
    expect(await getAppFile(guest, place, order.o1, file.shown)).toBeNull();
    // Nor does a table have a chart.
    expect(await chart(guest, block.all)).toEqual(NOT_FOUND);
  });

  it("is not there when it is divided by what the account does not see", async () => {
    for (const id of [block.bySupplier, block.byYear]) {
      expect(await opened(guest, id)).toBeUndefined();
      expect(await chart(guest, id)).toEqual(NOT_FOUND);
    }
    expect(await opened(friend, block.bySupplier)).toBeDefined();
    expect(await chart(friend, block.bySupplier)).toMatchObject({
      groups: [{ value: { name: "Großhandel" }, count: 4 }],
    });
    for (const n of ["member", "outsider"] as const) {
      expect(await chart(actor(n), block.chart), n).toEqual(NOT_FOUND);
    }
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

describe("groups by the day of a time", () => {
  it("begin in the time zone of the base, as in the base itself", async () => {
    const other = await newOwnBase(owner, "Südsee");
    got(
      await changeBase(owner, other, {
        ...{ version: 1, timeZone: "Pacific/Kiritimati" },
      }),
      "changed",
    );
    const table = await newTable(owner, other, "Fahrten");
    const made = await addField(owner, table, {
      ...{ name: "Angelegt", type: "created_at" },
    });
    const trip = await addEntry(owner, table, { [table.name]: "Atoll" });
    // Half past midnight there, the morning before in Berlin.
    admin(
      `UPDATE app.base_entry_with_trash SET created_at = '2026-07-31T10:30:00Z' WHERE id = '${trip}';`,
    );
    const group = { fieldId: made.id, interval: "day" as const };
    const shown = got(
      await createBaseView(owner, other, table.id, {
        ...{ name: "Nach Tag", presentation: "table", options: { group } },
      }),
      "created",
    ).view;
    got(
      await changeBaseView(owner, other, table.id, shown.id, {
        ...{ version: shown.version, shared: true },
      }),
      "changed",
    );
    const [pageId, blockId] = [createBlockId(), createBlockId()];
    const document = {
      version: 1,
      pages: [
        {
          ...{ id: pageId, name: "Fahrten", kind: "free" },
          blocks: [{ ...frame(0, blockId), type: "view", viewId: shown.id }],
        },
      ],
    } as unknown as AppDocument;
    const appId = got(
      await createBaseApp(owner, other, { name: "Fahrten", document }),
      "created",
    ).app.id;
    got(await publishBaseApp(owner, other, appId, { version: 1 }), "published");

    const there = { appId, pageId, blockId };
    const inBase = got(
      await summarizeBaseEntries(owner, other, table.id, { groupBy: group }),
      "ok",
    );
    expect(inBase.groups.map(({ value }) => value)).toEqual(["2026-08-01"]);
    const inApp = got(await summarizeAppView(owner, there, {}), "ok");
    expect(inApp.groups.map(({ value }) => value)).toEqual(["2026-08-01"]);
    const { fields, timeZone } = (await openApp(owner, appId))!;
    const { items } = got(await list(owner, there), "ok");
    expect(sectionsOf(items, group, fields, inApp, timeZone)).toMatchObject([
      { count: 1, entries: [{ id: trip }] },
    ]);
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
    const reach = `ROW('${base}', '{}', NULL)::app.base_reach`;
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
      `app.summarize_app_view('${app}', '${ids.friend}', '{}', true, '${page.views}', '${block.all}', '{}', true)`,
      `app.shown_version(NULL, '{}', true, true, '{}')`,
      `app.app_own_entries('${orders.id}', '["${field.who}"]', '${ids.guest}')`,
      `app.chart_of_entries('${orders.id}', '{"measure": "count"}', ${reach})`,
      `app.values_for_formulas('${orders.id}', '{${field.secret}}', '{${order.r1}}', '{}', 1000)`,
      `app.links_for_formulas('${orders.id}', '${field.customer}', '{${order.r1}}', ${reach})`,
      `app.draw_app_chart('${app}', '${ids.friend}', '{}', true, '${page.views}', '${block.chart}', '{}')`,
      `app.read_app_file('${app}', '${ids.friend}', '{}', true, '${page.orders}', NULL, '${order.r1}', '${file.shown}')`,
      `app.app_file('${base}', '${file.shown}')`,
      `app.read_app_formulas('${app}', '${ids.friend}', '{}', true, '${page.orders}', NULL)`,
      `app.read_app_formula_sources('${app}', '${ids.friend}', '{}', true, '${page.orders}', NULL, '{${order.r1}}', '[]', 1000)`,
      `app.app_value('1', 'number', NULL)`,
    ]) {
      expect(acting("guest", `SELECT ${call};`), call).toContain(
        "permission denied",
      );
    }
    // Nobody can be somebody of the base by a request or a setting either.
    const request = JSON.stringify({
      ...{ limit: 5, base_id: base, entries: [order.r1], names: {} },
      reach: { base_id: base },
    });
    for (const setting of [
      "qatlas-one.base_reach",
      "qatlas-one.reach",
      "qatlas-one.app",
      "buketz.only_private_place",
      "buketz.inspection_access",
      "buketz.seen_by",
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
   AND p.proargtypes::oid[] && ARRAY['app.base_reach'::regtype::oid, 'app.app_source'::regtype::oid, 'app.base_linked'::regtype::oid]`),
    ).toBe("");
  });
});

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/(base-app)/workspaces/[id]/apps/[appId]/ansehen-als/[personId]/daten/[...teile]/route";
import {
  createBaseApp,
  endAppAccess,
  getAppEntry,
  getAppFile,
  giveAppAccess,
  listAppEntries,
  openApp,
  openAppAs,
  prepareAppGuest,
  publishBaseApp,
  readAppChart,
  saveBaseAppDraft,
  summarizeAppView,
  type AppEntriesQuery,
  type AppGrantHolder,
  type AppLevel,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import { appAddressPath, baseAppSeenAsPath } from "@/lib/auth/routes";
import {
  changeBaseEntry,
  changeBaseView,
  createBase,
  createBaseFieldOption,
  createBaseView,
} from "@/lib/bases";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import { createBlockId } from "@/lib/pages/format/ids";
import { findPeople } from "@/lib/people";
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
  as,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  team,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, filesScanned } from "./stack";

// An app with the eyes of a person who has access to it. The operations run against the runtime role through
// psql-db.ts. The owner manages the base and sees all that it leads to, the colleague manages it and does not see the
// other base. Of those who use the app the guest and the friend each are the contact of one customer, the friend also
// sees the other base and may edit, the admin comes through a group, and the member manages the base as well.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => {
  const account = (headers: Headers) => headers.get("x-account");
  return {
    checkWorkspacePermission: (headers: Headers) => ({
      ok: true,
      session: { user: { id: account(headers) } },
    }),
    getSessionActor: async (headers: Headers) => {
      const accountId = account(headers);
      return accountId ? { accountId } : null;
    },
  };
});
vi.mock("@/lib/auth/config", async (original) => ({
  ...(await original<object>()),
  readAuthEnv: () => ({ publicUrl: new URL("http://app.test") }),
}));

const owner = actor("owner");
/** Manages the base, but does not see the other one. */
const narrow = actor("colleague");
const PEOPLE = ["guest", "friend", "admin", "member"] as const;
type Person = (typeof PEOPLE)[number];
const NOT_FOUND = { status: "not_found" };
const CONTENT = "Lieferschein der Bestellung";
/** Only in the other base. */
const SUPPLIER = "Großhandel";
/** In the field that the app does not show. */
const SECRET = `geheim${randomBytes(4).toString("hex")}`;

let base: string;
let other: string;
let orders: Table;
let customers: Table;
let elsewhere: Table;
const field = {} as Record<
  | "amount"
  | "secret"
  | "state"
  | "who"
  | "file"
  | "double"
  | "year"
  | "customer"
  | "from"
  | "supplier"
  | "price"
  | "suppliers"
  | "tasks"
  | "open"
  | "contact"
  | "cost",
  string
>;
const option = {} as Record<"open" | "done" | "lost", string>;
const view = {} as Record<
  | "table"
  | "mine"
  | "board"
  | "chart"
  | "bySupplier"
  | "gallery"
  | "without"
  | "either",
  string
>;
let app: string;
let version = 1;
let group: string;
let file: string;
const order = {} as Record<"o1" | "o2" | "r1", string>;

const page = {
  own: createBlockId(),
  all: createBlockId(),
  views: createBlockId(),
  ofGroup: createBlockId(),
  hidden: createBlockId(),
};
const block = {
  own: createBlockId(),
  table: createBlockId(),
  mine: createBlockId(),
  board: createBlockId(),
  chart: createBlockId(),
  bySupplier: createBlockId(),
  gallery: createBlockId(),
  without: createBlockId(),
  either: createBlockId(),
  ofGroup: createBlockId(),
};
type BlockName = keyof typeof block;
const frame = (y: number, id = createBlockId()) => ({
  ...{ id, x: 0, y, w: 12, h: 1 },
});
const DETAILS = [
  ...(["amount", "state", "who", "file", "double", "year"] as const),
  ...(["from", "price", "suppliers", "open"] as const),
];

/** With what only the group gets, and what nobody but the managers gets. */
function portal(ofGroup: string[]) {
  const own = [field.customer, field.contact];
  const list = (id: string, name: string, more: object = {}) => ({
    ...{ id, name, kind: "list", tableId: orders.id },
    subtitleFieldId: field.amount,
    blocks: [
      ...DETAILS.map((key, y) => ({
        ...{ ...frame(y), type: "field", fieldId: field[key] },
        ...((key === "amount" || key === "state") && { editable: true }),
      })),
      { ...frame(20), type: "linked", fieldId: field.customer },
      { ...frame(21), type: "linked", fieldId: field.supplier },
      { ...frame(22), type: "linked", fieldId: field.tasks },
      {
        ...frame(23),
        ...{ type: "field", fieldId: field.secret, visibleTo: [] },
      },
    ],
    ...more,
  });
  const shown = (
    name: BlockName,
    viewId: string,
    y: number,
    more: object = {},
  ) => ({ ...frame(y, block[name]), type: "view", viewId, ...more });
  return {
    version: 1,
    pages: [
      list(page.own, "Eigene", { own }),
      list(page.all, "Alle"),
      {
        ...{ id: page.views, name: "Ansichten", kind: "free" },
        blocks: [
          shown("own", view.table, 0, { own, editable: [field.amount] }),
          shown("table", view.table, 1),
          shown("mine", view.mine, 2),
          shown("board", view.board, 3, { editable: [field.state] }),
          shown("chart", view.chart, 4),
          shown("bySupplier", view.bySupplier, 5),
          shown("gallery", view.gallery, 6),
          shown("ofGroup", view.table, 7, { visibleTo: ofGroup }),
          shown("without", view.without, 8),
          shown("either", view.either, 9),
        ],
      },
      list(page.ofGroup, "Gruppe", { visibleTo: ofGroup }),
      list(page.hidden, "Verborgen", { visibleTo: [] }),
    ],
  } as unknown as AppDocument;
}

const where = (
  fieldId: string,
  comparison: string,
  ...values: unknown[]
): BaseFilter =>
  ({
    match: "all",
    conditions: [{ fieldId, comparison, values }],
  }) as BaseFilter;
/** Without a supplier, which lies in the other base, or with a small amount. */
const either = (): BaseFilter => ({
  match: "any",
  conditions: [
    { fieldId: field.supplier, comparison: "eq", values: [null] },
    { fieldId: field.amount, comparison: "lte", values: [10] },
  ],
});
const QUERIES = (): AppEntriesQuery[] => [
  {},
  { q: "eigen" },
  { filter: where(field.who, "eq", "ich") },
  { sort: [{ fieldId: field.amount, descending: true }] },
  // Nobody but whoever sees the other base may ask for these, and only the managers for the last.
  { sort: [{ fieldId: field.price, descending: false }] },
  { filter: where(field.supplier, "eq", null) },
  { filter: either() },
  { filter: where(field.secret, "contains", SECRET) },
];

/** Everything that the app answers to anybody, for the actor or with the eyes of a person. */
async function everything(
  who: Actor,
  personId?: string,
): Promise<Record<string, unknown>> {
  const found: Record<string, unknown> = {
    app: personId
      ? await openAppAs(who, app, personId)
      : await openApp(who, app),
  };
  const read = async (pageId: string, blockId: string | null, name: string) => {
    const place = { appId: app, pageId, blockId };
    const list = (
      query: AppEntriesQuery,
      limit = 50,
      after: object | null = null,
    ) => listAppEntries(who, place, { ...query, limit, after }, personId);
    const first = await list({}, 1);
    await Promise.all([
      ...QUERIES().map(async (query, n) => {
        found[`${name} list ${n}`] = await list(query);
      }),
      (async () => {
        found[`${name} next`] =
          first.status === "ok" &&
          first.next &&
          (await list({}, 1, first.next));
      })(),
    ]);
    await Promise.all([
      ...Object.entries(order).map(async ([key, id]) => {
        if (blockId === null) {
          found[`${name} ${key}`] = await getAppEntry(who, place, id, personId);
        }
        const content = await getAppFile(who, place, id, file, personId);
        found[`${name} file ${key}`] = content && {
          ...content,
          open: undefined,
        };
      }),
      ...(blockId === null
        ? []
        : QUERIES().map(async (query, n) => {
            const at = { ...place, blockId };
            const { sort, ...rest } = query;
            if (sort) return;
            found[`${name} summary ${n}`] = await summarizeAppView(
              ...([who, at, rest, personId] as const),
            );
            found[`${name} chart ${n}`] = await readAppChart(
              ...([who, at, rest, personId] as const),
            );
          })),
    ]);
  };
  for (const [name, id] of Object.entries(page)) await read(id, null, name);
  for (const [name, id] of Object.entries(block)) {
    await read(page.views, id, `block ${name}`);
  }
  return found;
}
/** Without what a change is based on. */
const withoutState = <T>(told: T): T =>
  JSON.parse(
    JSON.stringify(told, (key, value: unknown) =>
      key === "state" || key === "isLimited" ? undefined : value,
    ),
  ) as T;

const give = async (
  to: string,
  holder: AppGrantHolder,
  level: AppLevel = "view",
  { at = base, by = owner } = {},
) => got(await giveAppAccess(by, at, to, { holder, level }), "granted").grant;
const account = (n: Name) => ({ accountId: ids[n] });
/** A small app of its own, whose access can end. */
async function newApp({ at = base, by = owner } = {}): Promise<string> {
  const text = { ...frame(0), type: "text", text: "Hallo" };
  const document = {
    version: 1,
    pages: [
      { id: createBlockId(), name: "Start", kind: "free", blocks: [text] },
    ],
  } as unknown as AppDocument;
  const { id } = got(
    await createBaseApp(by, at, { name: "Nebenbei", document }),
    "created",
  ).app;
  got(await publishBaseApp(by, at, id, { version: 1 }), "published");
  return id;
}
const sees = async (who: Actor, of: string, n: Name) =>
  (await openAppAs(who, of, ids[n])) !== null;
const peopleOf = async (who: Actor, of: string) => {
  const found = await findPeople(
    who,
    { kind: "app_eyes", appId: of },
    { limit: 50 },
  );
  return (found?.items ?? []).map(({ id }) => id).sort();
};

/** What the page loads, of the part as the API names it. */
const load = (
  who: Name | null,
  path: string,
  { person = "guest" as Name, of = app, workspace = ws.own, headers = {} } = {},
) =>
  GET(
    new NextRequest(`http://app.test/daten/${path}`, {
      headers: { ...(who && Object.fromEntries(as(who))), ...headers },
    }),
    {
      params: Promise.resolve({
        ...{ id: workspace, appId: of, personId: ids[person] },
        teile: path.split("?")[0]!.split("/"),
      }),
    },
  );

const cookies = {} as Partial<Record<Name, string>>;
/** A request of the browser to the running app. */
const visit = (path: string, who?: Name, init: RequestInit = {}) =>
  fetch(new URL(path, baseUrl), {
    redirect: "manual",
    ...init,
    headers: { ...(who && { Cookie: cookies[who]! }), ...init.headers },
  });

/** All that a look could change. */
const stand = () =>
  sql(`SELECT concat_ws('|',
  (SELECT md5(string_agg(e::text, ';' ORDER BY e.id)) FROM app.base_entry e WHERE e.base_id IN ('${base}', '${other}')),
  (SELECT md5(string_agg(a::text, ';' ORDER BY a.id)) FROM app.base_app_access a WHERE a.workspace_id = '${ws.own}'),
  (SELECT md5(string_agg(concat(u.id, u.updated_at, u.last_sign_in_at), ';' ORDER BY u.id)) FROM app.auth_user u
    WHERE u.id IN (${PEOPLE.map((n) => `'${ids[n]}'`).join()})),
  (SELECT count(*) FROM app.auth_session s WHERE s.user_id IN (${PEOPLE.map((n) => `'${ids[n]}'`).join()})))`);

beforeAll(async () => {
  setUp();
  const place = async (name: string) =>
    got(await createBase(owner, ws.own, { name }), "created").base.id;
  base = await place("Vertrieb");
  other = await place("Einkauf");
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_manager")}),
  ('${base}', '${ws.own}', 'base', '${ids.member}', ${role("project_manager")}),
  ('${other}', '${ws.own}', 'base', '${ids.friend}', ${role("project_viewer")});`);
  customers = await newTable(owner, base, "Kunden");
  orders = await newTable(owner, base, "Bestellungen");
  elsewhere = await newTable(owner, other, "Lieferanten");
  const add = async (
    table: Table,
    key: keyof typeof field,
    input: Omit<Parameters<typeof addField>[2], "name">,
  ) => {
    const made = await addField(owner, table, {
      name: `Feld ${key}`,
      ...input,
    });
    field[key] = made.id;
  };
  const formula = (stored: string) =>
    ({ type: "formula", formula: { stored } }) as const;
  await add(customers, "contact", { type: "person" });
  await add(elsewhere, "cost", { type: "number" });
  await add(orders, "amount", { type: "number" });
  await add(orders, "secret", { type: "text" });
  await add(orders, "state", { type: "single_select" });
  await add(orders, "who", { type: "person" });
  await add(orders, "file", { type: "file" });
  await add(orders, "double", formula(`{#${field.amount}} * 2`));
  await add(orders, "customer", {
    type: "link",
    link: { kind: "entry", tableId: customers.id, multiple: false },
  });
  await add(orders, "from", {
    type: "lookup",
    lookup: {
      ...{ linkFieldId: field.customer, aggregation: "list" },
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
      ...{ linkFieldId: field.supplier, aggregation: "sum" },
      fieldId: field.cost,
    },
  });
  await add(orders, "tasks", {
    type: "link",
    link: { kind: "task", multiple: true },
  });
  // Only calculated when they are read: of the entry alone, over the other base and over tasks.
  await add(orders, "year", formula(`YEAR(TODAY()) + {#${field.amount}}`));
  await add(
    orders,
    "suppliers",
    formula(`YEAR(TODAY()) + COUNT({#${field.supplier}})`),
  );
  await add(orders, "open", formula(`COUNT({#${field.tasks}})`));
  for (const name of ["open", "done", "lost"] as const) {
    option[name] = got(
      await createBaseFieldOption(owner, base, orders.id, field.state, {
        ...{ name: `Stand ${name}`, color: "red" },
      }),
      "created",
    ).option.id;
  }

  const supplier = await addEntry(owner, elsewhere, {
    [elsewhere.name]: SUPPLIER,
    [field.cost]: 7,
  });
  const customer = (name: string, contact: string) =>
    addEntry(owner, customers, {
      [customers.name]: name,
      [field.contact]: contact,
    });
  const hotel = await customer("Hotel Seeblick", ids.guest);
  const rival = await customer("Hotel Bergblick", ids.friend);
  const addOrder = (name: string, amount: number, of: string, more = {}) =>
    addEntry(owner, orders, {
      [orders.name]: name,
      [field.amount]: amount,
      [field.secret]: `${SECRET} ${amount}`,
      [field.customer]: [of],
      [field.supplier]: [supplier],
      [field.tasks]: [team.task],
      [field.state]: option.open,
      ...more,
    });
  order.o1 = await addOrder("Eigen 1", 10, hotel, { [field.who]: ids.friend });
  order.o2 = await addOrder("Eigen 2", 20, hotel, { [field.who]: ids.member });
  order.r1 = await addOrder("Fremd 1", 15, rival, {
    ...{ [field.who]: ids.guest, [field.state]: option.done },
  });
  const upload = call(
    ...(["owner", "POST", `/bases/${base}/files?name=schein.txt`] as const),
    CONTENT,
  );
  file = (await ok(upload, 201)).id;
  got(
    await changeBaseEntry(owner, base, orders.id, order.o1, {
      version: Number(
        sql(`SELECT version FROM app.base_entry WHERE id = '${order.o1}'`),
      ),
      values: { [field.file]: [file] },
    }),
    "changed",
  );
  await filesScanned(ws.own);

  const addView = async (
    key: keyof typeof view,
    presentation: BaseViewPresentation,
    options: object,
  ) => {
    const made = got(
      await createBaseView(owner, base, orders.id, {
        ...{ name: key, presentation },
        options: { fields: [field.amount], ...options },
      }),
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
  await addView("table", "table", {
    fields: [
      ...[field.amount, field.customer, field.supplier],
      ...[field.price, field.year, field.suppliers, field.tasks, field.from],
    ],
    group: { fieldId: field.customer },
    summaries: { [field.amount]: "sum", [field.price]: "sum" },
  });
  await addView("mine", "table", {
    filter: where(field.who, "eq", "ich"),
    summaries: { [field.amount]: "sum" },
  });
  await addView("board", "board", {
    group: { fieldId: field.state },
    summaries: { [field.amount]: "average" },
  });
  const total = { summary: "sum", fieldId: field.amount };
  await addView("chart", "chart", {
    group: { fieldId: field.customer },
    chart: { kind: "column", value: total },
  });
  await addView("bySupplier", "chart", {
    group: { fieldId: field.supplier },
    chart: { kind: "column", value: total },
  });
  await addView("gallery", "gallery", {
    ...{ fields: [field.who], imageField: field.file },
  });

  await addView("without", "table", {
    filter: where(field.supplier, "eq", null),
  });
  await addView("either", "table", { filter: either() });

  app = got(
    await createBaseApp(owner, base, { name: "Portal", document: portal([]) }),
    "created",
  ).app.id;
  got(await publishBaseApp(owner, base, app, { version }), "published");
  await give(app, account("guest"));
  await give(app, account("friend"), "edit");
  await give(app, account("member"));
  group = randomUUID();
  admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Gruppe ${group}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids.admin}');`);
  const ofGroup = await give(app, { groupId: group }, "edit");
  got(
    await saveBaseAppDraft(owner, base, app, {
      ...{ version, document: portal([ofGroup.id]) },
    }),
    "saved",
  );
  version += 1;
  got(await publishBaseApp(owner, base, app, { version }), "published");

  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  // The operations that run here mark the state of an entry with it.
  vi.stubEnv("BETTER_AUTH_SECRET", secret);
  for (const n of ["owner", "friend"] as const) {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}');`);
  }
}, 240_000);
afterAll(tearDown);

describe("with the eyes of a person", () => {
  const theirs = {} as Record<Person, Record<string, unknown>>;
  beforeAll(async () => {
    for (const n of PEOPLE) theirs[n] = await everything(actor(n));
  }, 600_000);

  it.each(PEOPLE)(
    "everything is as %s gets it",
    async (n) => {
      const before = stand();
      expect(withoutState(await everything(owner, ids[n]))).toEqual(
        withoutState(theirs[n]),
      );
      expect(stand()).toBe(before);
    },
    300_000,
  );

  it("there is something to compare, and it differs from one to the other", () => {
    const names = (n: Person, key: string) =>
      (theirs[n][key] as { items?: { name: string }[] }).items?.map(
        ({ name }) => name,
      );
    expect(names("guest", "own list 0")).toEqual(["Eigen 1", "Eigen 2"]);
    expect(names("friend", "own list 0")).toEqual(["Fremd 1"]);
    expect(names("admin", "own list 0")).toEqual([]);
    expect(names("guest", "block mine list 0")).toEqual(["Fremd 1"]);
    expect(names("friend", "block mine list 0")).toEqual(["Eigen 1"]);
    expect(names("member", "block gallery list 2")).toEqual(["Eigen 2"]);
    expect(theirs.guest["ofGroup list 0"]).toEqual(NOT_FOUND);
    expect(names("admin", "ofGroup list 0")).toHaveLength(3);
    expect(theirs.admin["hidden list 0"]).toEqual(NOT_FOUND);
    expect(names("member", "hidden list 0")).toHaveLength(3);
    // Of the other base for the friend alone, of the tasks for those who see their project.
    const told = (n: Person) => JSON.stringify(theirs[n]);
    for (const n of PEOPLE) {
      expect(told(n).includes(SUPPLIER), n).toBe(n === "friend");
      expect(told(n).includes("Aufgabe"), n).toBe(
        n === "admin" || n === "member",
      );
      expect(told(n).includes(SECRET), n).toBe(n === "member");
    }
    const year = new Date().getFullYear();
    expect(theirs.friend["own r1"]).toMatchObject({
      values: {
        ...{ [field.double]: 30, [field.year]: year + 15, [field.price]: 7 },
        [field.suppliers]: year + 1,
      },
    });
    expect(theirs.guest["own file o1"]).toMatchObject({ name: "schein.txt" });
    expect(theirs.guest["own file r1"]).toBeNull();
    expect(theirs.guest["block chart chart 0"]).toMatchObject({ amount: 45 });
    expect(theirs.friend["block bySupplier chart 0"]).toMatchObject({
      count: 3,
    });
    // Whoever may edit gets the empty column as well, and what a change is based on.
    const groupsOf = (n: Person) =>
      (theirs[n]["block board summary 0"] as { groups: object[] }).groups;
    expect(groupsOf("friend").length).toBeGreaterThan(groupsOf("guest").length);
    expect(theirs.friend["all o1"]).toHaveProperty("state");
  });

  it("what can be changed is marked, and nothing is there to change it with", async () => {
    const friend = (await openAppAs(owner, app, ids.friend))!;
    expect(friend.canEdit).toBe(true);
    expect(
      friend.pages[0]!.blocks.filter((it) => "editable" in it),
    ).toHaveLength(2);
    expect((await openAppAs(owner, app, ids.guest))!.canEdit).toBe(false);
    const place = { appId: app, pageId: page.all };
    const seen = await getAppEntry(owner, place, order.o1, ids.friend);
    expect(seen).not.toBeNull();
    expect(seen).not.toHaveProperty("state");
  });

  it("nothing is told of a base that whoever looks does not see", async () => {
    const seen = await everything(narrow, ids.friend);
    const said = JSON.stringify(seen);
    expect(said).not.toContain(SUPPLIER);
    expect(JSON.stringify(theirs.friend)).toContain(SUPPLIER);
    expect(seen["block bySupplier chart 0"]).toEqual(NOT_FOUND);
    const entry = seen["own r1"] as { values: Record<string, unknown> };
    for (const key of ["supplier", "price", "suppliers"] as const) {
      expect(entry.values, key).not.toHaveProperty([field[key]]);
    }
    // All else is there, and only a general word tells that something can be missing.
    expect(entry.values).toMatchObject({ [field.double]: 30 });
    expect(seen["own list 0"]).toMatchObject({ items: [{ name: "Fremd 1" }] });
    const limited = async (who: Actor, n: Person) =>
      (await openAppAs(who, app, ids[n]))!.isLimited;
    for (const n of PEOPLE) {
      expect(await limited(narrow, n), n).toBe(true);
      expect(await limited(owner, n), n).toBe(false);
    }
    // Of the others it holds back nothing: they do not see that base either.
    for (const n of ["guest", "admin"] as const) {
      expect(withoutState(await openAppAs(narrow, app, ids[n])), n).toEqual(
        withoutState(theirs[n].app),
      );
    }
  }, 300_000);

  it("whoever sees less gets what the person would get without the right in between", async () => {
    // All that the friend sees and the colleague does not.
    const right = `place_id = '${other}' AND user_id = '${ids.friend}'`;
    let fewer: Record<string, unknown>;
    admin(`DELETE FROM app.place_member WHERE ${right};`);
    try {
      fewer = await everything(actor("friend"));
    } finally {
      admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${other}', '${ws.own}', 'base', '${ids.friend}', ${role("project_viewer")});`);
    }
    expect(withoutState(await everything(narrow, ids.friend))).toEqual(
      withoutState(fewer),
    );
    // A condition on what is hidden finds nothing at all, neither when it asks for none nor beside another one.
    for (const name of ["without", "either"]) {
      expect(fewer[`block ${name} list 0`], name).toEqual(NOT_FOUND);
      expect(theirs.friend[`block ${name} list 0`], name).toMatchObject({
        status: "ok",
      });
    }
    expect(theirs.friend["block either list 0"]).toMatchObject({
      items: [{ name: "Eigen 1" }],
    });
  }, 300_000);

  it("the same goes for a task whose project whoever looks does not see", async () => {
    const at = `place_id = '${team.project}' AND user_id = '${ids.colleague}'`;
    const place = { appId: app, pageId: page.all };
    const read = () => getAppEntry(narrow, place, order.o1, ids.member);
    expect((await read())!.values).toMatchObject({
      [field.tasks]: ["Aufgabe"],
    });
    admin(`DELETE FROM app.place_member WHERE ${at};`);
    try {
      expect((await read())!.values).not.toHaveProperty([field.tasks]);
    } finally {
      admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${team.project}', '${ws.own}', 'project', '${ids.colleague}', ${role("project_editor")});`);
    }
  });

  it("one hidden place of a task is enough to say that something can be missing", async () => {
    const limited = async () =>
      (await openAppAs(narrow, app, ids.member))!.isLimited;
    const project = randomUUID();
    const see = (
      place: string,
      kind: "base" | "project",
    ) => `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${ws.own}', '${kind}', '${ids.colleague}', ${role("project_viewer")});`;
    // With the other base nothing else is hidden from the colleague.
    admin(see(other, "base"));
    try {
      expect(await limited()).toBe(false);
      admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'Nebenprojekt');
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${team.task}', '${project}', '${ws.own}');`);
      expect(await limited()).toBe(true);
      admin(see(project, "project"));
      expect(await limited()).toBe(false);
    } finally {
      admin(`DELETE FROM app.task_project WHERE project_id = '${project}';
DELETE FROM app.project WHERE id = '${project}';
DELETE FROM app.place_member WHERE place_id = '${other}' AND user_id = '${ids.colleague}';`);
    }
    expect(await limited()).toBe(true);
  });

  it("the page loads what the API gives the person", async () => {
    const all = `pages/${page.all}/entries`;
    const views = `pages/${page.views}/blocks`;
    const mine = encodeURIComponent(
      JSON.stringify(where(field.who, "eq", "ich")),
    );
    const plain = ({ nextCursor, ...body }: Record<string, unknown>) => ({
      ...(withoutState(body) as object),
      goesOn: Boolean(nextCursor),
    });
    for (const n of PEOPLE) {
      for (const path of [
        all,
        `${all}?limit=1`,
        `${views}/${block.gallery}/entries?filter=${mine}`,
        `${all}/${order.o1}`,
        `${views}/${block.table}/entries?q=eigen`,
        `${views}/${block.table}/entries/summary`,
        `${views}/${block.chart}/chart`,
      ]) {
        const response = await load("owner", path, { person: n });
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(plain(await response.json()), `${n} ${path}`).toEqual(
          plain(await ok(call(n, "GET", `/apps/${app}/${path}`))),
        );
      }
    }
    const { nextCursor } = await (await load("owner", `${all}?limit=1`)).json();
    const next = `${all}?limit=1&cursor=${encodeURIComponent(nextCursor)}`;
    expect((await load("owner", next)).status).toBe(200);
    // It goes on for the same person alone.
    expect((await load("owner", next, { person: "friend" })).status).toBe(400);
  });
});

describe("whoever may not look", () => {
  /** What each way in answers, for an app that is there or not. */
  async function answers(who: Actor, of: string, personId: string) {
    const place = { appId: of, pageId: page.all, blockId: null };
    const at = { appId: of, pageId: page.views, blockId: block.table };
    return {
      app: await openAppAs(who, of, personId),
      list: await listAppEntries(
        ...([who, place, { limit: 5, after: null }, personId] as const),
      ),
      view: await listAppEntries(
        ...([who, at, { limit: 5, after: null }, personId] as const),
      ),
      entry: await getAppEntry(who, place, order.o1, personId),
      summary: await summarizeAppView(who, at, {}, personId),
      chart: await readAppChart(
        ...([who, { ...at, blockId: block.chart }, {}, personId] as const),
      ),
      file: await getAppFile(who, place, order.o1, file, personId),
    };
  }
  const NOTHING = {
    ...{ app: null, entry: null, file: null },
    ...{ list: NOT_FOUND, view: NOT_FOUND },
    ...{ summary: NOT_FOUND, chart: NOT_FOUND },
  };

  it("gets the same as for an app that is not there", async () => {
    const tokenId = sql(
      `SELECT id FROM app.api_token WHERE user_id = '${ids.owner}' LIMIT 1`,
    );
    const lookers: Record<string, Actor> = {
      // Two of the workspace who use the app themselves, and one who does so through a group.
      ...{ guest: actor("guest"), friend: actor("friend") },
      admin: actor("admin"),
      ...{ outsider: actor("outsider"), instance: actor("instance") },
      token: { ...owner, tokenId },
    };
    for (const [name, who] of Object.entries(lookers)) {
      for (const n of ["member", "friend", "guest"] as const) {
        expect(await answers(who, app, ids[n]), name).toEqual(NOTHING);
      }
      expect(await peopleOf(who, app), name).toEqual([]);
    }
    // Nor is there anything of a person without access, of oneself, of nobody and of an app that is not there.
    for (const id of [
      ...[ids.colleague, ids.outsider, ids.instance, ids.owner],
      ...[randomUUID(), "", "keine-id"],
    ].filter((id) => /^[0-9a-f-]{36}$/.test(id))) {
      expect(await answers(owner, app, id), id).toEqual(NOTHING);
    }
    expect(await openAppAs(owner, app, "keine-id")).toBeNull();
    expect(await answers(owner, randomUUID(), ids.guest)).toEqual(NOTHING);
    expect(await peopleOf(owner, app)).toEqual(
      PEOPLE.map((n) => ids[n]).sort(),
    );
    expect(await peopleOf(actor("member"), app)).toEqual(
      [ids.guest, ids.friend, ids.admin].sort(),
    );
  }, 300_000);

  it("gets nothing of an app in the trash, on its own or with its base", async () => {
    const deleted = (at: string) =>
      admin(`UPDATE app.base_app SET deleted_at = ${at} WHERE id = '${app}';`);
    deleted("now()");
    try {
      expect(await answers(owner, app, ids.guest)).toEqual(NOTHING);
      expect(await peopleOf(owner, app)).toEqual([]);
    } finally {
      deleted("NULL");
    }
    admin(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${base}', '${ws.own}', 'base');`,
    );
    try {
      expect(await answers(owner, app, ids.guest)).toEqual(NOTHING);
      expect(await peopleOf(owner, app)).toEqual([]);
    } finally {
      admin(`DELETE FROM app.trashed_place WHERE place_id = '${base}';`);
    }
    expect(await sees(owner, app, "guest")).toBe(true);
  });

  it("hears nothing else from the address of the page either", async () => {
    const path = `pages/${page.all}/entries`;
    const said = async (response: Response) => [
      response.status,
      await response.text(),
    ];
    const missing = await said(await load("owner", path, { of: randomUUID() }));
    expect(missing[0]).toBe(404);
    for (const n of ["guest", "friend", "admin", "outsider"] as const) {
      expect(await said(await load(n, path, { person: "member" })), n).toEqual(
        missing,
      );
    }
    for (const asked of [
      load("owner", path, { person: "colleague" }),
      load("owner", path, { workspace: ws.other }),
      load("owner", `pages/${page.all}`),
      load("owner", `pages/${page.all}/entries/${order.o1}/files`),
      load(
        "owner",
        `pages/${page.views}/blocks/${block.table}/entries/${order.o1}`,
      ),
    ]) {
      expect(await said(await asked)).toEqual(missing);
    }
    expect((await load(null, path)).status).toBe(401);
    // A file keeps the strict policy of its own, whatever a page may load.
    const inFile = `pages/${page.own}/entries/${order.o1}/files/${file}/content`;
    const content = await visit(
      `${baseAppSeenAsPath(ws.own, app, ids.guest)}/daten/${inFile}`,
      "owner",
    );
    expect(content.status).toBe(200);
    expect(await content.text()).toBe(CONTENT);
    expect(content.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'; sandbox",
    );
    expect(content.headers.get("cache-control")).toBe("private, no-store");
    // The running app knows no token there, and nothing of the choice in the API.
    const address = `${baseAppSeenAsPath(ws.own, app, ids.guest)}/daten/${path}`;
    const withToken = await visit(address, undefined, {
      headers: { Authorization: `Bearer ${tokens.owner.token}` },
    });
    expect(withToken.status).toBe(307);
    expect(withToken.headers.get("location")).toMatch(/\/anmelden$/);
    expect((await visit(address, "owner")).status).toBe(200);
  });

  it("finds no choice in the page, and those who manage the base do, without a name before they search", async () => {
    const read = async (path: string, who: Name) =>
      (await visit(path, who)).text();
    const own = appAddressPath(app);
    const names = ["guest", "admin", "member"].map((n) => `Konto ${n}`);
    const managed = await read(own, "owner");
    expect(managed).toContain("Ansehen als");
    for (const name of names) expect(managed).not.toContain(name);
    const used = await read(own, "friend");
    expect(used).toContain("Portal");
    for (const word of ["Ansehen als", ...names]) {
      expect(used).not.toContain(word);
    }

    const seen = await read(baseAppSeenAsPath(ws.own, app, ids.guest), "owner");
    expect(seen).toContain("Du siehst die App mit den Augen von");
    const refused = [
      await read(baseAppSeenAsPath(ws.own, app, ids.guest), "friend"),
      await read(baseAppSeenAsPath(ws.own, app, ids.colleague), "owner"),
    ];
    for (const html of refused) {
      expect(html).toContain("Nicht gefunden");
      for (const word of ["Portal", "mit den Augen von", ...names]) {
        expect(html).not.toContain(word);
      }
    }
  });
});

describe("it ends with the next request", () => {
  it("when the access of the person ends, of its own or through a group", async () => {
    const at = await newApp();
    const grant = await give(at, account("guest"), "edit");
    await give(at, { groupId: group });
    expect(await peopleOf(owner, at)).toEqual([ids.guest, ids.admin].sort());
    expect(await sees(owner, at, "guest")).toBe(true);
    expect(await sees(owner, at, "admin")).toBe(true);
    got(await endAppAccess(owner, base, at, grant.id, grant.version), "ended");
    expect(await sees(owner, at, "guest")).toBe(false);
    const inGroup = `group_id = '${group}' AND user_id = '${ids.admin}'`;
    admin(`DELETE FROM app.account_group_member WHERE ${inGroup};`);
    try {
      expect(await sees(owner, at, "admin")).toBe(false);
      expect(await peopleOf(owner, at)).toEqual([]);
    } finally {
      admin(`INSERT INTO app.account_group_member (group_id, workspace_id, user_id)
  VALUES ('${group}', '${ws.own}', '${ids.admin}');`);
    }
    expect(await sees(owner, at, "admin")).toBe(true);
  });

  it("when whoever looks does not manage the base any more, and while the person is locked out", async () => {
    const mine = `place_id = '${base}' AND user_id = '${ids.colleague}'`;
    const roleOf = (key: string) =>
      admin(
        `UPDATE app.place_member SET role_id = ${role(key)} WHERE ${mine};`,
      );
    expect(await sees(narrow, app, "guest")).toBe(true);
    roleOf("project_editor");
    try {
      expect(await sees(narrow, app, "guest")).toBe(false);
      expect(await peopleOf(narrow, app)).toEqual([]);
    } finally {
      roleOf("project_manager");
    }
    const lock = (at: string) =>
      admin(
        `UPDATE app.auth_user SET locked_at = ${at} WHERE id = '${ids.guest}';`,
      );
    lock("now()");
    try {
      expect(await sees(narrow, app, "guest")).toBe(false);
      expect(await peopleOf(narrow, app)).not.toContain(ids.guest);
    } finally {
      lock("NULL");
    }
    expect(await sees(narrow, app, "guest")).toBe(true);
  });

  it("an archived base is still seen, without anything to change", async () => {
    const at = got(
      await createBase(owner, ws.own, { name: "Archiv" }),
      "created",
    ).base.id;
    const of = await newApp({ at });
    await give(of, account("friend"), "edit", { at });
    expect((await openAppAs(owner, of, ids.friend))!.canEdit).toBe(true);
    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${at}';`);
    expect((await openAppAs(owner, of, ids.friend))!.canEdit).toBe(false);
  });

  it("an address that waits for its invitation is nobody yet", async () => {
    const at = await newApp();
    const email = `wartet-${randomUUID()}@qatlas-one.test`;
    const { guest } = got(
      await prepareAppGuest(
        ...([as("owner"), owner, base, at, { email }] as const),
        async () => {},
      ),
      "prepared",
    );
    await give(at, { guest });
    expect(await peopleOf(owner, at)).toEqual([]);
  });

  it("over a personal area only its owner looks", async () => {
    const by = actor("member");
    const at = await newOwnBase(by, "Eigenes");
    const of = await newApp({ at, by });
    await give(of, account("friend"), "edit", { at, by });
    expect(await peopleOf(by, of)).toEqual([ids.friend]);
    expect((await openAppAs(by, of, ids.friend))!.canEdit).toBe(true);
    for (const n of ["owner", "admin", "colleague", "friend"] as const) {
      expect(await sees(actor(n), of, "friend"), n).toBe(false);
      expect(await peopleOf(actor(n), of), n).toEqual([]);
    }
  });
});

describe("nothing is changed", () => {
  it("by no way that takes the choice", async () => {
    const before = stand();
    const entries = `pages/${page.all}/entries/${order.o1}`;
    const path = `${baseAppSeenAsPath(ws.own, app, ids.friend)}/daten/${entries}`;
    const body = JSON.stringify({
      state: "x",
      values: { [field.amount]: 999 },
    });
    for (const method of ["PATCH", "POST", "PUT", "DELETE"]) {
      const answer = await visit(path, "owner", {
        ...{ method, body },
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
          Origin: baseUrl,
        },
      });
      expect(answer.status, method).toBe(405);
    }
    expect(stand()).toBe(before);
    // What takes a person in the database is there to be read alone.
    expect(
      sql(`SELECT string_agg(p.proname || ' ' || p.provolatile::text, ',' ORDER BY p.proname) FROM pg_proc p
 WHERE p.pronamespace = 'app'::regnamespace AND 'person' = ANY (p.proargnames)
   AND has_function_privilege('buketz_app', p.oid, 'EXECUTE')`),
    ).toBe(
      "app_entries_as s,app_entry_file_as s,app_formula_sources_as s,app_formulas_as s,app_view_chart_as s,app_view_summary_as s,open_app_as s",
    );
  });

  it("the transaction only reads from then on, and goes on as whoever looks", () => {
    const look = `SELECT 'opened ' || (app.open_app_as('${app}', '${ids.guest}') ->> 'name');`;
    const said = acting(
      "owner",
      `${look}
SELECT 'acting ' || app.acting_account() || COALESCE(current_setting('buketz.seen_by', true), '');
SELECT 'manages ' || app.has_place_permission('${base}', 'project.manage');
UPDATE app.base_entry SET position = position WHERE id = '${order.o1}';`,
    );
    expect(said).toContain("opened Portal");
    expect(said).toContain(`acting ${ids.owner}\n`);
    expect(said).toContain("manages true");
    expect(said).toContain("read-only transaction");
  });

  it("the steps in between cannot be asked for, and the setting only takes rights away", () => {
    for (const step of [
      `app.see_app_as('${app}', '${ids.guest}')`,
      "app.see_as_oneself()",
      `app.app_leads_beyond('${app}', '{}', true)`,
    ]) {
      expect(acting("owner", `SELECT ${step};`), step).toContain(
        "permission denied",
      );
    }
    const places = (n: Name, by: string) =>
      acting(
        n,
        `SELECT set_config('buketz.seen_by', '${by}', true) \\g /dev/null
SELECT count(*) FROM app.places_with_permission('project.view') p WHERE p IN ('${base}', '${other}');
SELECT app.has_place_permission('${base}', 'project.view'), app.has_place_permission('${other}', 'project.view');`,
      ).trim();
    expect(places("owner", "")).toBe("2\nt|t");
    expect(places("owner", ids.colleague)).toBe("1\nt|f");
    expect(places("guest", ids.owner)).toBe("0\nf|f");
  });
});

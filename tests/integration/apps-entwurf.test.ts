import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/(base-app)/workspaces/[id]/apps/[appId]/entwurf/daten/[...teile]/route";
import {
  createBaseApp,
  getAppEditor,
  getAppEditorDraft,
  getAppEditorOptions,
  getAppEntry,
  getDraftEntry,
  getDraftFile,
  giveAppAccess,
  listAppEntries,
  listDraftEntries,
  openApp,
  publishBaseApp,
  readAppChart,
  readDraftChart,
  summarizeAppView,
  summarizeDraftView,
  type AppEntriesQuery,
  type DraftTarget,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import { appDraftDataPath } from "@/lib/auth/routes";
import {
  changeBase,
  changeBaseEntry,
  changeBaseView,
  createBase,
  createBaseFieldOption,
  createBaseView,
  deleteBaseField,
  getBase,
  getBaseField,
  restoreBaseField,
} from "@/lib/bases";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import { createBlockId } from "@/lib/pages/format/ids";
import { got, type Table } from "./bases-papierkorb-daten";
import { addEntry, addField, newTable } from "./bases-persoenlich-daten";
import {
  actor,
  admin,
  as,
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
import { baseUrl, compose, filesScanned } from "./stack";

// The stored draft of an app as its editor reads it, compared with the same app once published. The operations run
// against the runtime role through psql-db.ts. The owner manages the base and is the contact of one customer, so the
// app has something of its own for it. The admin only sees the base, the guest and the colleague only have the app,
// the member has nothing and the outsider belongs to another workspace.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => {
  const account = (headers: Headers) => headers.get("x-account");
  return {
    getSessionActor: async (headers: Headers) => {
      const accountId = account(headers);
      return accountId ? { accountId } : null;
    },
  };
});

const owner = actor("owner");
const OTHERS = [
  "admin",
  "guest",
  "colleague",
  "member",
  "instance",
  "outsider",
] as const;

let base: string;
let orders: Table;
let customers: Table;
let app: string;
let file: string;
const field = {} as Record<
  | "amount"
  | "state"
  | "who"
  | "due"
  | "file"
  | "double"
  | "customer"
  | "from"
  | "contact",
  string
>;
const option = {} as Record<"open" | "done", string>;
const view = {} as Record<
  "open" | "all" | "mine" | "board" | "chart" | "months",
  string
>;
const order = {} as Record<"o1" | "o2" | "r1" | "r2", string>;
const page = {
  orders: createBlockId(),
  mine: createBlockId(),
  views: createBlockId(),
};
const block = {
  open: createBlockId(),
  own: createBlockId(),
  mine: createBlockId(),
  board: createBlockId(),
  chart: createBlockId(),
  months: createBlockId(),
};
type BlockName = keyof typeof block;
const amountBlock = createBlockId();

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

function document(): AppDocument {
  const own = [field.customer, field.contact];
  const shown = (name: BlockName, y: number, more: object = {}) => ({
    ...{
      ...frame(y, block[name]),
      type: "view",
      viewId: view[name as keyof typeof view],
    },
    ...more,
  });
  const details = ["state", "who", "due", "file", "double", "from"] as const;
  return {
    version: 1,
    pages: [
      {
        ...{ id: page.orders, name: "Eigene", kind: "list", own },
        ...{ tableId: orders.id, subtitleFieldId: field.amount },
        blocks: [
          {
            ...frame(0, amountBlock),
            ...{ type: "field", fieldId: field.amount, editable: true },
          },
          ...details.map((name, n) => ({
            ...{ ...frame(n + 1), type: "field", fieldId: field[name] },
          })),
          { ...frame(10), type: "linked", fieldId: field.customer },
        ],
      },
      {
        ...{ id: page.mine, name: "Meine", kind: "list", tableId: orders.id },
        ...{ own: [field.who], blocks: [] },
      },
      {
        ...{ id: page.views, name: "Ansichten", kind: "free" },
        blocks: [
          shown("open", 0, {
            filter: where(field.amount, "gte", 15),
          }),
          shown("own", 1, { viewId: view.all, own }),
          shown("mine", 2),
          shown("board", 3),
          shown("chart", 4),
          shown("months", 5),
        ],
      },
    ],
  } as unknown as AppDocument;
}

const target = (pageId: string, blockId: string | null = null) => ({
  ...{ workspaceId: ws.own, appId: app, pageId, blockId },
});
const places = (): [string, string | null][] => [
  [page.orders, null],
  [page.mine, null],
  ...(["open", "own", "mine", "board", "months"] as const).map(
    (name): [string, string] => [page.views, block[name]],
  ),
];
const published = (
  who: Actor,
  pageId: string,
  blockId: string | null,
  query: AppEntriesQuery = {},
) =>
  listAppEntries(
    who,
    { appId: app, pageId, blockId },
    { ...query, limit: 50, after: null },
  );
const draft = (
  who: Actor,
  at: DraftTarget,
  query: AppEntriesQuery = {},
  limit = 50,
) => listDraftEntries(who, at, { ...query, limit, after: null });
/** Without what the published app tells only to who may change something. */
const stripped = <T>(told: T): T =>
  JSON.parse(
    JSON.stringify(told, (key, value: unknown) =>
      key === "state" || key === "editable" ? undefined : value,
    ),
  ) as T;
const namesOf = async (pageId: string, blockId: string | null = null) =>
  got(await draft(owner, target(pageId, blockId)), "ok")
    .items.map(({ name }) => name)
    .sort();

const load = (who: Name | null, path: string, of = app, workspace = ws.own) =>
  GET(
    new NextRequest(`http://app.test/daten/${path}`, {
      headers: who ? Object.fromEntries(as(who)) : {},
    }),
    {
      params: Promise.resolve({
        ...{ id: workspace, appId: of },
        teile: path.split("?")[0]!.split("/"),
      }),
    },
  );

/** The session of the owner in the running app, which alone has the files. */
let cookie: string;

beforeAll(async () => {
  setUp();
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  // The route seals its cursors with it.
  vi.stubEnv("BETTER_AUTH_SECRET", secret);
  const token = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  cookie = `buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids.owner}');`);
  base = got(await createBase(owner, ws.own, { name: "Vertrieb" }), "created")
    .base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
  customers = await newTable(owner, base, "Kunden");
  orders = await newTable(owner, base, "Bestellungen");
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
  await add(orders, "amount", { type: "number" });
  await add(orders, "state", { type: "single_select" });
  await add(orders, "who", { type: "person" });
  await add(orders, "due", { type: "date" });
  await add(orders, "file", { type: "file" });
  await add(orders, "double", {
    type: "formula",
    formula: { stored: `{#${field.amount}} * 2` },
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
  for (const name of ["open", "done"] as const) {
    option[name] = got(
      await createBaseFieldOption(owner, base, orders.id, field.state, {
        ...{ name: `Stand ${name}`, color: "red" },
      }),
      "created",
    ).option.id;
  }

  const customer = (name: string, contact: string) =>
    addEntry(owner, customers, {
      [customers.name]: name,
      [field.contact]: contact,
    });
  const hotel = await customer("Hotel Seeblick", ids.owner);
  const rival = await customer("Hotel Bergblick", ids.friend);
  const addOrder = (name: string, amount: number, of: string, more = {}) =>
    addEntry(owner, orders, {
      [orders.name]: name,
      [field.amount]: amount,
      [field.customer]: [of],
      [field.state]: option.open,
      ...more,
    });
  order.o1 = await addOrder("Eigen 1", 10, hotel, {
    ...{ [field.who]: ids.guest, [field.due]: "2026-02-01" },
  });
  order.o2 = await addOrder("Eigen 2", 20, hotel, {
    ...{ [field.who]: ids.owner, [field.state]: option.done },
  });
  order.r1 = await addOrder("Fremd 1", 15, rival, {
    ...{ [field.who]: ids.owner, [field.due]: "2026-03-05" },
  });
  order.r2 = await addOrder("Fremd 2", 200, rival);
  const upload = call(
    ...(["owner", "POST", `/bases/${base}/files?name=schein.txt`] as const),
    "Lieferschein",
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
  await addView("open", "table", {
    fields: [field.amount, field.customer, field.state, field.double],
    filter: where(field.state, "eq", option.open),
    sort: [{ fieldId: field.double, descending: true }],
    summaries: { [field.amount]: "sum", [field.due]: "count" },
  });
  await addView("all", "table", {
    fields: [field.amount, field.who, field.file, field.from],
    group: { fieldId: field.customer },
    summaries: { [field.amount]: "average" },
  });
  await addView("mine", "table", { filter: where(field.who, "eq", "ich") });
  await addView("board", "board", {
    group: { fieldId: field.state },
    summaries: { [field.amount]: "max" },
  });
  await addView("chart", "chart", {
    group: { fieldId: field.customer },
    chart: {
      ...{ kind: "column", value: { summary: "sum", fieldId: field.amount } },
      secondGroup: { fieldId: field.state },
    },
  });
  await addView("months", "table", {
    fields: [field.due],
    group: { fieldId: field.due, interval: "month" },
    summaries: { [field.due]: "min" },
  });

  app = got(
    await createBaseApp(owner, base, { name: "Portal", document: document() }),
    "created",
  ).app.id;
  got(await publishBaseApp(owner, base, app, { version: 1 }), "published");
  got(
    await giveAppAccess(owner, base, app, {
      holder: { accountId: ids.guest },
      level: "view",
    }),
    "granted",
  );
  got(
    await giveAppAccess(owner, base, app, {
      holder: { accountId: ids.colleague },
      level: "edit",
    }),
    "granted",
  );
}, 120_000);
afterAll(tearDown);

describe("the draft", () => {
  it("shows the entries that the published app shows, with the same values", async () => {
    for (const [pageId, blockId] of places()) {
      const live = got(await published(owner, pageId, blockId), "ok");
      const drawn = got(await draft(owner, target(pageId, blockId)), "ok");
      expect(drawn.items, `${pageId} ${blockId}`).toEqual(stripped(live.items));
    }
    expect(await namesOf(page.orders)).toEqual(["Eigen 1", "Eigen 2"]);
    expect(await namesOf(page.mine)).toEqual(["Eigen 2", "Fremd 1"]);
    expect(await namesOf(page.views, block.open)).toEqual([
      "Fremd 1",
      "Fremd 2",
    ]);
    expect(await namesOf(page.views, block.own)).toEqual([
      "Eigen 1",
      "Eigen 2",
    ]);
    expect(await namesOf(page.views, block.mine)).toEqual([
      "Eigen 2",
      "Fremd 1",
    ]);
  });

  it("finds, filters and sorts the same, also over the next page", async () => {
    const queries: AppEntriesQuery[] = [
      { q: "eigen 2" },
      { filter: where(field.amount, "gte", 20) },
      { sort: [{ fieldId: field.amount, descending: true }] },
      { sort: [{ fieldId: "name", descending: true }] },
    ];
    for (const query of queries) {
      const live = got(await published(owner, page.orders, null, query), "ok");
      const drawn = got(await draft(owner, target(page.orders), query), "ok");
      expect(drawn.items, JSON.stringify(query)).toEqual(stripped(live.items));
    }
    const at = target(page.views, block.open);
    const first = got(await draft(owner, at, {}, 1), "ok");
    const second = got(
      await listDraftEntries(owner, at, { limit: 1, after: first.next }),
      "ok",
    );
    expect([...first.items, ...second.items].map(({ name }) => name)).toEqual([
      "Fremd 2",
      "Fremd 1",
    ]);
    expect(second.next).toBeNull();
    expect(
      await draft(owner, target(page.orders), {
        filter: where(field.state, "eq", option.open),
      }),
    ).toMatchObject({ status: "invalid", field: "filter" });
  });

  it("tells one entry, groups and a chart as the published app does", async () => {
    for (const id of Object.values(order)) {
      const live = await getAppEntry(
        owner,
        { appId: app, pageId: page.orders },
        id,
      );
      expect(await getDraftEntry(owner, target(page.orders), id), id).toEqual(
        stripped(live),
      );
    }
    for (const name of ["open", "own", "mine", "board", "months"] as const) {
      const live = await summarizeAppView(
        owner,
        { appId: app, pageId: page.views, blockId: block[name] },
        {},
      );
      const drawn = await summarizeDraftView(
        owner,
        { ...target(page.views), blockId: block[name] },
        {},
      );
      expect(drawn, name).toEqual(live);
    }
    const chart = await readDraftChart(
      owner,
      { ...target(page.views), blockId: block.chart },
      {},
    );
    expect(chart).toEqual(
      await readAppChart(
        owner,
        { appId: app, pageId: page.views, blockId: block.chart },
        {},
      ),
    );
    expect(chart).toMatchObject({ status: "ok", count: 4, amount: 245 });
  });

  it("has the pages and fields of the published app, and the places of all blocks", async () => {
    const live = (await openApp(owner, app))!;
    const drawn = (await getAppEditorDraft(owner, ws.own, app))!;
    expect(stripped(drawn.pages)).toEqual(stripped(live.pages));
    expect(drawn.fields).toEqual(live.fields);
    expect(drawn).toMatchObject({
      version: 1,
      timeZone: live.timeZone,
      gaps: [],
    });
    expect(drawn.places.map(({ id }) => id)).toEqual(
      drawn.document.pages.flatMap((one) => one.blocks.map(({ id }) => id)),
    );
    expect(drawn.pages[0]!.blocks[0]).toMatchObject({ editable: true });
  });

  it("delivers the file of a shown field and no other", async () => {
    const content = await getDraftFile(
      owner,
      target(page.orders),
      order.o1,
      file,
    );
    expect(content).toMatchObject({ name: "schein.txt" });
    expect(
      await getDraftFile(owner, target(page.orders), order.o2, file),
    ).toBeNull();
    expect(
      await getDraftFile(owner, target(page.mine), order.o1, file),
    ).toBeNull();
  });

  it("keeps the place of a block with a gap and shows nothing in it", async () => {
    const known = (await getBaseField(owner, base, orders.id, field.state))!;
    const gone = got(
      await deleteBaseField(owner, base, orders.id, field.state, known.version),
      "deleted",
    ).field;
    try {
      const drawn = (await getAppEditorDraft(owner, ws.own, app))!;
      expect(drawn.places.find(({ id }) => id === block.open)).toMatchObject({
        gap: true,
      });
      const shown = drawn.pages.flatMap((one) => one.blocks);
      expect(shown.map(({ id }) => id)).not.toContain(block.open);
      expect(await draft(owner, target(page.views, block.open))).toEqual({
        status: "not_found",
      });
      expect(await published(owner, page.views, block.open)).toEqual({
        status: "not_found",
      });
    } finally {
      got(
        await restoreBaseField(
          owner,
          base,
          orders.id,
          field.state,
          gone.version,
        ),
        "restored",
      );
    }
  });

  it("offers what the editor sets up", async () => {
    const options = (await getAppEditorOptions(owner, ws.own, app))!;
    expect(options.baseId).toBe(base);
    const table = options.tables.find(({ id }) => id === orders.id)!;
    const fieldOf = (id: string) => table.fields.find((one) => one.id === id);
    expect(fieldOf(field.amount)).toMatchObject({ editable: true, link: null });
    expect(fieldOf(field.double)).toMatchObject({ editable: false });
    expect(fieldOf(field.customer)).toMatchObject({
      editable: false,
      link: { tableId: customers.id, sameBase: true },
    });
    expect(table.views.map(({ id }) => id).sort()).toEqual(
      Object.values(view).sort(),
    );
    expect(options.grants).toHaveLength(2);
    // What a filter offers: the choices of a field and who sees the base, nothing of the entries.
    expect(fieldOf(field.state)!.options.map(({ id }) => id)).toEqual([
      option.open,
      option.done,
    ]);
    expect(fieldOf(field.amount)).toMatchObject({ options: [], reads: null });
    const people = options.people.map(({ id }) => id);
    expect(people).toContain(ids.owner);
    expect(people).toContain(ids.admin);
    expect(people).not.toContain(ids.outsider);
    expect(people).not.toContain(ids.guest);
    const all = table.views.find(({ id }) => id === view.all)!;
    expect(all.shows).toContain(field.amount);
  });
});

describe("whoever does not manage the base", () => {
  const inBlock = () => ({ ...target(page.views), blockId: block.open });
  const everything = async (who: Actor, appId = app, workspaceId = ws.own) => {
    const at = { ...target(page.orders), appId, workspaceId };
    const views = { ...inBlock(), appId, workspaceId };
    return [
      await getAppEditor(who, workspaceId, appId),
      await getAppEditorDraft(who, workspaceId, appId),
      await getAppEditorOptions(who, workspaceId, appId),
      await draft(who, at),
      await getDraftEntry(who, at, order.o1),
      await summarizeDraftView(who, views, {}),
      await readDraftChart(who, { ...views, blockId: block.chart }, {}),
      await getDraftFile(who, at, order.o1, file),
    ];
  };
  const NOTHING = [
    null,
    null,
    null,
    { status: "not_found" },
    null,
    { status: "not_found" },
    { status: "not_found" },
    null,
  ];

  it("gets what an invented app gets", async () => {
    for (const name of OTHERS) {
      expect(await everything(actor(name)), name).toEqual(NOTHING);
    }
    expect(await everything(owner, randomUUID())).toEqual(NOTHING);
    expect(await everything(owner, app, ws.other)).toEqual(NOTHING);
    expect(await everything({ ...owner, tokenId: randomUUID() })).toEqual(
      NOTHING,
    );
  });

  it("gets the same answer from the data of the editor", async () => {
    const paths = [
      `pages/${page.orders}/entries`,
      `pages/${page.orders}/entries/${order.o1}`,
      `pages/${page.orders}/entries/${order.o1}/files/${file}/content`,
      `pages/${page.views}/blocks/${block.open}/entries/summary`,
      `pages/${page.views}/blocks/${block.chart}/chart`,
    ];
    for (const path of paths) {
      const invented = await load("owner", path, randomUUID());
      expect(invented.status, path).toBe(404);
      const said = await invented.text();
      for (const name of OTHERS) {
        const answer = await load(name, path);
        expect([answer.status, await answer.text()], `${name} ${path}`).toEqual(
          [404, said],
        );
      }
      expect((await load("owner", path, app, ws.other)).status).toBe(404);
      expect((await load(null, path)).status, path).toBe(401);
      const answer = path.endsWith("/content")
        ? await fetch(
            new URL(`${appDraftDataPath(ws.own, app)}/${path}`, baseUrl),
            {
              headers: { Cookie: cookie },
            },
          )
        : await load("owner", path);
      expect(answer.status, path).toBe(200);
      expect(answer.headers.get("cache-control")).toBe("private, no-store");
      await answer.arrayBuffer();
    }
  });

  it("pages through the entries with a sealed cursor", async () => {
    const path = `pages/${page.orders}/entries?limit=1`;
    const first = (await (await load("owner", path)).json()) as {
      nextCursor: string;
    };
    const second = await load("owner", `${path}&cursor=${first.nextCursor}`);
    expect(await second.json()).toMatchObject({
      data: [{ name: "Eigen 2" }],
      nextCursor: null,
    });
    expect((await load("owner", `${path}&cursor=abc`)).status).toBe(400);
  });

  // Last: an archived base takes no more changes.
  it("but whoever does still reads it in an archived base", async () => {
    const { version } = (await getBase(owner, base))!;
    got(await changeBase(owner, base, { version, archived: true }), "changed");
    expect(await getAppEditor(owner, ws.own, app)).toMatchObject({
      app: { name: "Portal", isPublished: true },
      isArchived: true,
    });
    expect(await namesOf(page.orders)).toEqual(["Eigen 1", "Eigen 2"]);
  });
});

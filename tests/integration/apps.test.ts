import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseApp,
  createBaseApp,
  duplicateBaseApp,
  getBaseApp,
  getBaseAppDraft,
  getBaseAppVersion,
  listBaseApps,
  listBaseAppVersions,
  openBaseApp,
  publishBaseApp,
  restoreBaseAppVersion,
  saveBaseAppDraft,
  type BaseApp,
} from "@/lib/apps";
import { EMPTY_APP, type AppDocument } from "@/lib/apps/format";
import {
  changeBase,
  changeBaseView,
  createBase,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  createBaseView,
  deleteBaseField,
  getBaseField,
  listBaseFields,
  removeBaseView,
  restoreBaseField,
  type BaseView,
} from "@/lib/bases";
import { createBlockId } from "@/lib/pages/format/ids";
import { listChanges } from "@/lib/sync";
import { createApiTokenValue } from "@/lib/tokens/token";
import { psql, psqlSession } from "./stack";

// Apps of a base below the API. The operations run against the runtime role through psql-db.ts, what the
// database itself keeps from others also with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "second", // manages the base too
  "editor", // edits the base without managing it
  "reader",
  "plain", // member of the workspace without a role in the base
  "stranger", // of no workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const WITHOUT_MANAGING = ["editor", "reader"] as const;
const WITHOUT_ACCESS = ["plain", "stranger", "outsider"] as const;
const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
/** What the runtime role gets for the statements when it acts for the account. */
const acting = (n: Name, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statements}
ROLLBACK;`,
  );
function done<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
}

async function newBase(): Promise<string> {
  const { base } = done(
    await createBase(actor("manager"), ws.own, { name: `A ${randomUUID()}` }),
    "created",
  );
  admin(
    (
      [
        ["second", "project_manager"],
        ["editor", "project_editor"],
        ["reader", "project_viewer"],
      ] as const
    )
      .map(
        ([n, key]) =>
          `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base.id}', '${ws.own}', 'base', '${ids[n]}', ${role(key)});`,
      )
      .join("\n"),
  );
  return base.id;
}
async function newTable(at: string, name: string) {
  const { table } = done(
    await createBaseTable(actor("manager"), at, { name }),
    "created",
  );
  const fields = await listBaseFields(actor("manager"), at, table.id, {
    limit: 1,
    after: null,
  });
  return { id: table.id, name: fields!.items[0]!.id };
}
const addField = async (
  at: string,
  table: string,
  input: Parameters<typeof createBaseField>[3],
) =>
  done(await createBaseField(actor("manager"), at, table, input), "created")
    .field.id;
async function sharedView(
  at: string,
  table: string,
  options: object,
): Promise<BaseView> {
  const { view } = done(
    await createBaseView(actor("editor"), at, table, {
      name: "Ansicht",
      presentation: "table",
      options,
    }),
    "created",
  );
  return done(
    await changeBaseView(actor("editor"), at, table, view.id, {
      version: view.version,
      shared: true,
    }),
    "changed",
  ).view;
}

let base: string;
let wines: { id: string; name: string };
let orders: { id: string; name: string };
let stock: string, wine: string, date: string, state: string, open: string;
let low: BaseView;

const frame = (x: number, y: number, w: number, h: number) => ({
  id: createBlockId(),
  x,
  y,
  w,
  h,
});
/** An app for the stock of a cellar, with one page that is held back. */
const cellar = (): AppDocument => ({
  version: 1,
  pages: [
    {
      id: createBlockId(),
      name: "Heute",
      symbol: "layout-dashboard",
      kind: "free",
      blocks: [
        {
          ...frame(0, 0, 7, 8),
          type: "view",
          viewId: low.id,
          editable: [stock],
          filter: {
            match: "all",
            conditions: [
              { fieldId: wines.name, comparison: "ne", values: ["Geheim"] },
            ],
          },
        },
        {
          ...frame(7, 0, 5, 8),
          type: "form",
          tableId: orders.id,
          title: "Bestellung erfassen",
          fields: [
            { fieldId: orders.name, required: true },
            { fieldId: wine, label: "Wein" },
          ],
          presets: [
            { fieldId: date, computed: "today" },
            { fieldId: state, value: open },
          ],
        },
        { ...frame(0, 9, 12, 1), type: "text", text: "Intern", visibleTo: [] },
      ],
    },
    {
      id: createBlockId(),
      name: "Weine",
      symbol: "wine",
      kind: "list",
      tableId: wines.id,
      blocks: [
        {
          ...frame(0, 0, 8, 2),
          type: "field",
          fieldId: wines.name,
          large: true,
        },
        {
          ...frame(8, 0, 4, 2),
          type: "field",
          fieldId: stock,
          editable: true,
        },
      ],
    },
    {
      id: createBlockId(),
      name: "Einkauf",
      kind: "list",
      tableId: orders.id,
      visibleTo: [],
      blocks: [{ ...frame(0, 0, 12, 4), type: "linked", fieldId: wine }],
    },
  ],
});

const create = async (document?: unknown, at = base) =>
  done(
    await createBaseApp(actor("manager"), at, {
      name: `Lager ${randomUUID()}`,
      document,
    }),
    "created",
  ).app;
const publish = async (app: BaseApp, version = 1) =>
  done(
    await publishBaseApp(actor("manager"), app.baseId, app.id, { version }),
    "published",
  );
const published = async (document: unknown = cellar(), at = base) =>
  (await publish(await create(document, at))).app;
const save = (who: Name, app: BaseApp, version: number, document: unknown) =>
  saveBaseAppDraft(actor(who), app.baseId, app.id, { version, document });
const draftOf = async (app: BaseApp) =>
  done(await getBaseAppDraft(actor("manager"), app.baseId, app.id), "ok").draft;
const opened = (who: Name, app: BaseApp) =>
  openBaseApp(actor(who), app.baseId, app.id);
async function listed(who: Name, at = base) {
  const page = await listBaseApps(actor(who), at, { limit: 100, after: null });
  return page && page.items.map(({ id }) => id);
}
async function cursor(): Promise<number> {
  const now = await listChanges(actor("manager"), ws.own, {
    after: null,
    limit: 1,
  });
  return done(now, "ok").seq;
}
/** What the account hears of the app since then. */
async function heard(who: Name, after: number, app: BaseApp) {
  const page = await listChanges(actor(who), ws.own, { after, limit: 500 });
  return done(page, "ok")
    .items.filter(({ id }) => id === app.id)
    .map(({ type, version, kind, baseId }) => {
      expect([kind, baseId]).toEqual(["upsert", app.baseId]);
      return [type, version];
    });
}

beforeAll(async () => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-apps-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Apps 1 ${run}'), ('${ws.other}', 'Apps 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...names
      .filter((n) => n !== "stranger" && n !== "outsider")
      .map((n) => member(ws.own, n, "member")),
    member(ws.other, "outsider", "admin"),
  ].join(",")};`);
  base = await newBase();
  wines = await newTable(base, "Weine");
  orders = await newTable(base, "Bestellungen");
  stock = await addField(base, wines.id, { name: "Bestand", type: "number" });
  date = await addField(base, orders.id, { name: "Datum", type: "date" });
  state = await addField(base, orders.id, {
    name: "Status",
    type: "single_select",
  });
  wine = await addField(base, orders.id, {
    name: "Wein",
    type: "link",
    link: { kind: "entry", tableId: wines.id, multiple: true },
  });
  const input = { name: "offen", color: "gray" } as const;
  open = done(
    await createBaseFieldOption(
      actor("manager"),
      base,
      orders.id,
      state,
      input,
    ),
    "created",
  ).option.id;
  low = await sharedView(base, wines.id, {
    filter: {
      conditions: [{ fieldId: stock, comparison: "lt", values: [12] }],
    },
  });
});

afterAll(() =>
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.base_app WHERE workspace_id = '${ws.own}') THEN RAISE EXCEPTION 'apps are left'; END IF;
END $$;
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

describe("building an app", () => {
  it("goes from the document to what everybody uses", async () => {
    const before = await cursor();
    const document = cellar();
    const { app } = done(
      await createBaseApp(actor("manager"), base, {
        name: "  Lager ",
        description: "Der Keller",
        icon: "wine",
        color: "#8C2F3F",
        document,
      }),
      "created",
    );
    expect(app).toMatchObject({
      baseId: base,
      address: null,
      name: "Lager",
      description: "Der Keller",
      icon: "wine",
      color: "#8c2f3f",
      publishedAt: null,
      management: {
        version: 1,
        draftVersion: 1,
        published: null,
        createdBy: ids.manager,
        createdByToken: null,
      },
    });
    expect(await draftOf(app)).toMatchObject({
      document,
      version: 1,
      gaps: [],
    });
    expect(await heard("manager", before, app)).toEqual([
      ["base_app_draft", 1],
    ]);

    const result = await publish(app);
    expect(result).toMatchObject({ isNew: true, gaps: [] });
    expect(result.app.management!.published).toBe(1);
    expect(await publish(app)).toMatchObject({ isNew: false });
    const versions = done(
      await listBaseAppVersions(actor("second"), base, app.id, {
        limit: 10,
        after: null,
      }),
      "ok",
    );
    expect(versions.items).toMatchObject([
      {
        number: 1,
        publishedBy: { type: "account", account: { id: ids.manager } },
      },
    ]);

    for (const who of WITHOUT_MANAGING) {
      expect(await getBaseApp(actor(who), base, app.id)).toEqual({
        ...result.app,
        management: null,
      });
      const shown = (await opened(who, app))!;
      expect(shown.app.pages.map(({ name }) => name)).toEqual([
        "Heute",
        "Weine",
      ]);
      expect(shown.app.pages[0]!.blocks.map(({ type }) => type)).toEqual([
        "view",
        "form",
      ]);
      expect(Object.keys(shown.views)).toEqual([low.id]);
      expect(shown.views[low.id]!.options.fields).toEqual([stock]);
      expect(JSON.stringify(shown)).not.toMatch(
        /visibleTo|presets|Geheim|Intern|Einkauf|comparison/,
      );
      expect(await heard(who, before, app)).toEqual([["base_app", null]]);
    }
    const all = (await opened("manager", app))!;
    expect(all.app.pages).toHaveLength(3);
    expect(JSON.stringify(all)).not.toMatch(/visibleTo|presets|Geheim/);
  });

  it("refuses what is no document or binds to something else, and tells where", async () => {
    const other = await newBase();
    const foreign = await newTable(other, "Fremd");
    const personal = done(
      await createBaseView(actor("manager"), base, wines.id, {
        name: "Nur meine",
        presentation: "table",
        options: {},
      }),
      "created",
    ).view;
    const app = await create();
    const refused = async (change: (document: AppDocument) => void) => {
      const document = cellar();
      change(document);
      const [first, second] = document.pages;
      const saved = await save("manager", app, 1, document);
      expect(
        await createBaseApp(actor("manager"), base, { name: "x", document }),
      ).toEqual(saved);
      return { saved, first: first!, second: second! };
    };
    const list = (document: AppDocument) =>
      document.pages[1] as Extract<
        AppDocument["pages"][number],
        { kind: "list" }
      >;

    const lying = await refused(({ pages }) => (pages[0]!.blocks[1]!.x = 6));
    expect(lying.saved).toMatchObject({
      status: "invalid_document",
      issues: [{ pageId: lying.first.id, blockId: lying.first.blocks[1]!.id }],
    });
    const icon = await refused(({ pages }) => (pages[0]!.symbol = "nirgends"));
    expect(icon.saved).toMatchObject({
      status: "invalid_document",
      issues: [{ pageId: icon.first.id, path: "pages.0.symbol" }],
    });
    const table = await refused((it) => (list(it).tableId = foreign.id));
    expect(table.saved).toMatchObject({
      status: "invalid_bindings",
      gaps: expect.arrayContaining([
        {
          pageId: table.second.id,
          blockId: null,
          part: "table",
          id: foreign.id,
          reason: "missing",
        },
      ]),
    });
    for (const viewId of [personal.id, randomUUID()]) {
      const view = await refused(({ pages }) =>
        Object.assign(pages[0]!.blocks[0]!, { viewId }),
      );
      expect(view.saved).toMatchObject({
        status: "invalid_bindings",
        gaps: expect.arrayContaining([
          expect.objectContaining({
            blockId: view.first.blocks[0]!.id,
            part: "view",
            id: viewId,
          }),
        ]),
      });
    }
    // An account is no grant.
    const grant = await refused(
      (it) => (it.pages[0]!.visibleTo = [ids.reader]),
    );
    expect(grant.saved).toMatchObject({
      gaps: [{ blockId: null, part: "grant", id: ids.reader }],
    });
    const rule = await refused(({ pages }) =>
      pages[0]!.blocks.push({
        ...frame(0, 20, 3, 1),
        type: "button",
        ruleId: randomUUID(),
        label: "Los",
      }),
    );
    expect(rule.saved).toMatchObject({
      gaps: [{ part: "rule" }, { part: "entry" }],
    });
    expect(await draftOf(app)).toMatchObject({
      document: EMPTY_APP,
      version: 1,
    });
  });

  it("lets one of two changes win and tells the other", async () => {
    const app = await create(cellar());
    const { document } = await draftOf(app);
    const named = (name: string) => ({
      ...document,
      pages: document.pages.map((page) => ({ ...page, name })),
    });
    const results = await Promise.all([
      save("manager", app, 1, named("Eins")),
      save("second", app, 1, named("Zwei")),
    ]);
    const winner = results.findIndex(({ status }) => status === "saved");
    expect(results[1 - winner]).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    const draft = await draftOf(app);
    expect(draft.document.pages[0]!.name).toBe(["Eins", "Zwei"][winner]);
    expect(draft.updatedBy).toBe(ids[winner === 0 ? "manager" : "second"]);
    // The same again changes nothing, and an older version is refused even so.
    const same = done(await save("manager", app, 2, draft.document), "saved");
    expect(same.draft).toEqual(draft);
    const stale = { status: "version_conflict", currentVersion: 2 };
    expect(await save("manager", app, 1, draft.document)).toEqual(stale);
    expect(
      await publishBaseApp(actor("manager"), base, app.id, { version: 1 }),
    ).toEqual(stale);
    expect(await opened("reader", app)).toBeNull();
    // What it is called does not get in the way of the draft.
    const renamed = done(
      await changeBaseApp(actor("second"), base, app.id, {
        version: 1,
        name: "Keller",
      }),
      "changed",
    ).app;
    expect(renamed.management).toMatchObject({ version: 2, draftVersion: 2 });
    done(await save("manager", app, 2, EMPTY_APP), "saved");
  });

  it("brings a former version back as the draft", async () => {
    const app = await published();
    const first = (await draftOf(app)).document;
    done(await save("manager", app, 1, EMPTY_APP), "saved");
    const second = await publish(app, 2);
    expect(second.app.management!.published).toBe(2);
    expect((await opened("reader", app))!.app).toEqual(EMPTY_APP);
    const back = done(
      await restoreBaseAppVersion(actor("second"), base, app.id, 1, {
        version: 2,
      }),
      "saved",
    );
    expect(back.draft).toMatchObject({ document: first, version: 3, gaps: [] });
    expect((await opened("reader", app))!.app).toEqual(EMPTY_APP);
    expect(
      done(await getBaseAppVersion(actor("manager"), base, app.id, 1), "ok")
        .version,
    ).toMatchObject({ number: 1, document: first, gaps: [] });
    const restore = (number: number, version: number) =>
      restoreBaseAppVersion(actor("manager"), base, app.id, number, {
        version,
      });
    expect(await restore(3, 3)).toEqual(NOT_FOUND);
    expect(await restore(1, 2)).toMatchObject({ status: "version_conflict" });
  });
});

describe("what others see", () => {
  it("is the same while a draft changes, a view changes or an app is not published", async () => {
    const app = await published();
    const seen = await opened("reader", app);
    const [details, all] = [
      await getBaseApp(actor("reader"), base, app.id),
      await listed("reader"),
    ];
    const before = await cursor();

    const hidden = await create(cellar());
    const { document } = await draftOf(app);
    document.pages[1]!.name = "Umbau";
    done(await save("manager", app, 1, document), "saved");
    // Published, but only for those who see everything.
    document.pages[1]!.name = "Weine";
    document.pages[2]!.name = "Einkauf 2";
    done(await save("manager", app, 2, document), "saved");
    expect(await publish(app, 3)).toMatchObject({ isNew: true });
    for (const who of WITHOUT_MANAGING) {
      expect(await heard(who, before, app)).toEqual([]);
      expect(await heard(who, before, hidden)).toEqual([]);
      expect(await getBaseApp(actor(who), base, hidden.id)).toBeNull();
      expect(await opened(who, hidden)).toBeNull();
    }
    expect(await heard("second", before, app)).toEqual([
      ["base_app_draft", 2],
      ["base_app_draft", 3],
      ["base_app_draft", null],
    ]);
    // A change of the name of what nobody sees stays among those who manage the base.
    done(
      await changeBaseApp(actor("manager"), base, hidden.id, {
        version: 1,
        name: "Heimlich",
        after: null,
      }),
      "changed",
    );
    expect(await heard("reader", before, hidden)).toEqual([]);
    expect(await getBaseApp(actor("reader"), base, app.id)).toEqual(details);

    // Whoever edits the base changes a shared view, and nothing that is published.
    const version = done(
      await changeBaseView(actor("editor"), base, wines.id, low.id, {
        version: low.version,
        options: { ...low.options, fields: [] },
        name: "Alles",
      }),
      "changed",
    ).view.version;
    expect(await opened("reader", app)).toEqual(seen);
    expect(await listed("reader")).toEqual(all);
    expect(all).not.toContain(hidden.id);
    expect(await listed("manager")).toContain(hidden.id);
    low = done(
      await changeBaseView(actor("editor"), base, wines.id, low.id, {
        version,
        options: low.options,
        name: low.name,
      }),
      "changed",
    ).view;
  });

  it("has no word of a field that was deleted, which only managers hear of", async () => {
    const at = await newBase();
    const table = await newTable(at, "Weine");
    const [amount, year] = [
      await addField(at, table.id, { name: "Bestand", type: "number" }),
      await addField(at, table.id, { name: "Jahrgang", type: "number" }),
    ];
    const view = await sharedView(at, table.id, {
      filter: {
        conditions: [{ fieldId: year, comparison: "gt", values: [0] }],
      },
    });
    const document: AppDocument = {
      version: 1,
      pages: [
        {
          id: createBlockId(),
          name: "Weine",
          kind: "list",
          tableId: table.id,
          blocks: [amount, table.name].map((fieldId, index) => ({
            ...frame(6 * index, 0, 6, 2),
            type: "field",
            fieldId,
          })),
        },
        {
          id: createBlockId(),
          name: "Übersicht",
          kind: "free",
          blocks: [{ ...frame(0, 0, 12, 6), type: "view", viewId: view.id }],
        },
      ],
    };
    const app = await published(document, at);
    const field = (await getBaseField(actor("manager"), at, table.id, amount))!;
    const removed = done(
      await deleteBaseField(
        actor("manager"),
        at,
        table.id,
        amount,
        field.version,
      ),
      "deleted",
    ).field;
    const [page] = document.pages;
    const gap = {
      pageId: page!.id,
      blockId: page!.blocks[0]!.id,
      part: "field",
      id: amount,
      reason: "missing",
    };
    const shown = (await opened("reader", app))!;
    expect(shown.app.pages[0]!.blocks).toEqual([page!.blocks[1]]);
    expect(JSON.stringify(shown)).not.toContain(amount);
    const { draft } = done(
      await getBaseAppDraft(actor("manager"), at, app.id),
      "ok",
    );
    expect(draft).toMatchObject({ document, gaps: [gap] });
    const version = done(
      await getBaseAppVersion(actor("manager"), at, app.id, 1),
      "ok",
    ).version;
    expect(version.gaps).toEqual([gap]);

    // It stands in nobody's way, but nothing new may lead there.
    const moved = structuredClone(document);
    moved.pages[0]!.blocks[0]!.y = 4;
    done(await save("manager", app, 1, moved), "saved");
    const more = structuredClone(moved);
    more.pages[0]!.blocks.push({
      ...frame(0, 8, 6, 2),
      type: "field",
      fieldId: amount,
    });
    expect(await save("manager", app, 2, more)).toMatchObject({
      status: "invalid_bindings",
      gaps: [{ blockId: more.pages[0]!.blocks[2]!.id, id: amount }],
    });
    expect(await publish(app, 2)).toMatchObject({ isNew: true, gaps: [gap] });

    // The published copy of a view outlives the view itself.
    done(
      await removeBaseView(
        actor("editor"),
        at,
        table.id,
        view.id,
        view.version,
      ),
      "removed",
    );
    expect((await opened("reader", app))!.app.pages[1]!.blocks).toHaveLength(1);
    expect((await draftOf(app)).gaps).toMatchObject([
      gap,
      { part: "view", id: view.id },
    ]);

    done(
      await restoreBaseField(
        actor("manager"),
        at,
        table.id,
        amount,
        removed.version,
      ),
      "restored",
    );
    expect((await opened("reader", app))!.app.pages[0]!.blocks).toHaveLength(2);
  });
});

describe("the apps of a base", () => {
  it("are ordered, duplicated and read page by page", async () => {
    const at = await newBase();
    const [one, two, three] = [
      await published(EMPTY_APP, at),
      await create(undefined, at),
      await published(EMPTY_APP, at),
    ];
    const change = (app: BaseApp, after: string | null) =>
      changeBaseApp(actor("manager"), at, app.id, { version: 1, after });
    const before = await cursor();
    done(await change(three, null), "changed");
    expect(await listed("manager", at)).toEqual([three.id, one.id, two.id]);
    expect(await listed("reader", at)).toEqual([three.id, one.id]);
    expect(await heard("reader", before, three)).toEqual([["base_app", null]]);
    for (const after of [one.id, randomUUID()]) {
      expect(await change(one, after)).toEqual({ status: "invalid_after" });
    }
    // Among those who see only published apps it stands where it was.
    done(await change(one, two.id), "changed");
    expect(await heard("reader", before, one)).toEqual([]);

    const copy = done(
      await duplicateBaseApp(actor("manager"), at, three.id, { name: "Kopie" }),
      "created",
    ).app;
    expect(copy).toMatchObject({ name: "Kopie", publishedAt: null });
    expect(await listed("manager", at)).toEqual(
      [three, copy, two, one].map(({ id }) => id),
    );
    for (const [who, all] of [
      ["manager", [three, copy, two, one]],
      ["reader", [three, one]],
    ] as const) {
      const found: string[] = [];
      let after = null;
      do {
        const page = await listBaseApps(actor(who), at, { limit: 1, after });
        found.push(...page!.items.map(({ id }) => id));
        after = page!.next;
      } while (after);
      expect(found).toEqual(all.map(({ id }) => id));
    }
  });

  it("refuse names, symbols and colors that are none", async () => {
    for (const [input, status] of [
      [{ name: " " }, "invalid_name"],
      [{ description: "x".repeat(2001) }, "invalid_description"],
      [{ icon: "nirgends" }, "unknown_icon"],
      [{ color: "rot" }, "invalid_color"],
      [{ color: "" }, "invalid_color"],
    ] as const) {
      expect(
        await createBaseApp(actor("manager"), base, { name: "x", ...input }),
      ).toEqual({ status });
    }
  });

  it("stay as they are in an archived base", async () => {
    const at = await newBase();
    const app = await published(EMPTY_APP, at);
    const archive = async (archived: boolean) => {
      const version = Number(
        psql("postgres", `SELECT version FROM app.base WHERE id = '${at}'`),
      );
      const input = { version, archived };
      done(await changeBase(actor("manager"), at, input), "changed");
    };
    await archive(true);
    const archived = { status: "archived" };
    const who = actor("manager");
    expect(await createBaseApp(who, at, { name: "x" })).toEqual(archived);
    expect(await save("manager", app, 1, EMPTY_APP)).toEqual(archived);
    expect(await publishBaseApp(who, at, app.id, { version: 1 })).toEqual(
      archived,
    );
    expect(
      await changeBaseApp(who, at, app.id, { version: 1, name: "x" }),
    ).toEqual(archived);
    expect(await opened("reader", app)).not.toBeNull();
    expect(await draftOf(app)).toMatchObject({ version: 1 });
    expect(
      acting(
        "manager",
        `UPDATE app.base_app SET name = 'x' WHERE id = '${app.id}' RETURNING 'written';`,
      ),
    ).toBe("");
    await archive(false);
    done(await save("manager", app, 1, EMPTY_APP), "saved");
  });
});

describe("the rights", () => {
  /** Every operation, for an app that is published and one that is not. */
  const attempts = (who: Actor, app: BaseApp) => {
    const at = [who, app.baseId, app.id] as const;
    const version = { version: 1 };
    return {
      create: createBaseApp(who, app.baseId, { name: "x" }),
      duplicate: duplicateBaseApp(...at, { name: "x" }),
      change: changeBaseApp(...at, { ...version, name: "x" }),
      save: saveBaseAppDraft(...at, { ...version, document: EMPTY_APP }),
      publish: publishBaseApp(...at, version),
      restore: restoreBaseAppVersion(...at, 1, version),
      draft: getBaseAppDraft(...at),
      versions: listBaseAppVersions(...at, { limit: 10, after: null }),
      version: getBaseAppVersion(...at, 1),
    };
  };

  it("to build belong to whoever manages the base", async () => {
    const [seen, hidden] = [await published(), await create(cellar())];
    const missing = { ...hidden, id: randomUUID() };
    for (const app of [seen, hidden, missing]) {
      for (const who of WITHOUT_MANAGING) {
        for (const [name, attempt] of Object.entries(
          attempts(actor(who), app),
        )) {
          // The answer does not tell whether there is such an app.
          expect(await attempt, `${who} ${name}`).toEqual(FORBIDDEN);
        }
      }
      for (const who of WITHOUT_ACCESS) {
        for (const [name, attempt] of Object.entries(
          attempts(actor(who), app),
        )) {
          expect(await attempt, `${who} ${name}`).toEqual(NOT_FOUND);
        }
        expect(await getBaseApp(actor(who), base, app.id), who).toBeNull();
        expect(await opened(who, app), who).toBeNull();
        expect(await listed(who), who).toBeNull();
      }
    }
    // Nor does an app exist in another base.
    const elsewhere = { ...seen, baseId: await newBase() };
    for (const [name, attempt] of Object.entries(
      attempts(actor("manager"), elsewhere),
    )) {
      if (name === "create") done(await attempt, "created");
      else expect(await attempt, name).toEqual(NOT_FOUND);
    }
    expect(await opened("manager", elsewhere)).toBeNull();
  });

  it("are kept by the database itself", async () => {
    const [seen, hidden] = [await published(), await create(cellar())];
    const apps = `('${seen.id}', '${hidden.id}')`;
    const count = `SELECT concat_ws(' ', (SELECT count(*) FROM app.base_app WHERE id IN ${apps}),
  (SELECT count(*) FROM app.base_app_draft WHERE id IN ${apps}),
  (SELECT count(*) FROM app.base_app_version WHERE app_id IN ${apps}),
  (SELECT count(*) FROM app.published_base_app WHERE id IN ${apps}),
  (SELECT count(*) FROM app.change WHERE object_type = 'base_app_draft' AND object_id IN ${apps}));`;
    expect(acting("manager", count)).toBe("2 2 1 1 2");
    for (const who of WITHOUT_MANAGING) {
      expect(acting(who, count), who).toBe("0 0 0 1 0");
    }
    for (const who of WITHOUT_ACCESS) {
      expect(acting(who, count), who).toBe("0 0 0 0 0");
    }
    const row = acting(
      "reader",
      `SELECT to_jsonb(a) - 'shown' - 'shown_since' FROM app.published_base_app a WHERE id = '${seen.id}';
SELECT shown FROM app.published_base_app WHERE id = '${seen.id}';`,
    );
    expect(row).not.toMatch(/version": [2-9]|visibleTo|presets|Geheim|Intern/);

    const insert = `INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown)
  VALUES ('${seen.id}', '${ws.own}', '${base}', 9, '{}', '{}', '{}');`;
    for (const who of [...WITHOUT_MANAGING, ...WITHOUT_ACCESS]) {
      const written = acting(
        who,
        `WITH w AS (UPDATE app.base_app SET name = 'x' WHERE id = '${seen.id}' RETURNING 1) SELECT count(*) FROM w;
WITH w AS (UPDATE app.base_app_draft SET document = '{}' WHERE id = '${seen.id}' RETURNING 1) SELECT count(*) FROM w;`,
      );
      expect(written, who).toBe("0\n0");
      expect(acting(who, insert), who).toContain("row-level security");
    }
    // Nobody changes what was published, and nothing that is held back gets into what others read.
    for (const statement of [
      `UPDATE app.base_app_version SET number = 7 WHERE app_id = '${seen.id}';`,
      `DELETE FROM app.base_app_version WHERE app_id = '${seen.id}';`,
      `UPDATE app.base_app SET base_id = gen_random_uuid() WHERE id = '${seen.id}';`,
    ]) {
      expect(acting("manager", statement)).toContain("permission denied");
    }
    expect(
      acting(
        "manager",
        insert.replace(
          "'{}');",
          `'{"app": {"pages": [{"blocks": [{"presets": []}]}]}}');`,
        ),
      ),
    ).toContain("base_app_version_shown_check");
  });

  it("of a token end where the token does, and its name goes with the account", async () => {
    const tokenId = randomUUID();
    const { hash, displayPrefix } = createApiTokenValue();
    const other = await newBase();
    admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${tokenId}', '${ids.manager}', 'Baut ${run}', '${hash}', '${displayPrefix}', '{}', '{${base}}');`);
    const agent = { ...actor("manager"), tokenId };
    expect(await createBaseApp(agent, other, { name: "x" })).toEqual(NOT_FOUND);
    const { app } = done(
      await createBaseApp(agent, base, { name: "Vom Agenten" }),
      "created",
    );
    expect(app.management).toMatchObject({ createdByToken: tokenId });
    done(
      await publishBaseApp(agent, base, app.id, { version: 1 }),
      "published",
    );
    const by = async () =>
      done(
        await listBaseAppVersions(actor("second"), base, app.id, {
          limit: 1,
          after: null,
        }),
        "ok",
      ).items[0]!.publishedBy;
    expect(await by()).toMatchObject({
      type: "agent",
      tokenName: `Baut ${run}`,
    });
    admin(
      `UPDATE app.agent SET name = 'Gelöschtes Token' WHERE id = (SELECT agent_id FROM app.api_token WHERE id = '${tokenId}');`,
    );
    expect(await by()).toMatchObject({ tokenName: "Gelöschtes Token" });
  });
});

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createBaseApp,
  getAppEditor,
  getAppEditorVersion,
  getAppEntry,
  giveAppAccess,
  listAppEditorVersions,
  listAppEntries,
  openApp,
  previewAppPublication,
  publishAppFromEditor,
  readAppChart,
  restoreAppEditorVersion,
  saveBaseAppDraft,
  summarizeAppView,
  type AppAudience,
  type AppPreviewTable,
  type AppPublicationPreview,
} from "@/lib/apps";
import type { AppBlock, AppDocument, AppPage } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseField,
  changeBaseView,
  createBase,
  createBaseFieldOption,
  createBaseView,
  getBase,
  getBaseField,
} from "@/lib/bases";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import { createBlockId } from "@/lib/pages/format/ids";
import { got, type Table } from "./bases-papierkorb-daten";
import { addEntry, addField, newTable } from "./bases-persoenlich-daten";
import {
  actor,
  admin,
  ids,
  role,
  setUp,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";
import { compose } from "./stack";

// What the editor tells before publishing, checked against what two holders of access get before and after. The owner
// manages the base, the admin only sees it, the guest may view the app and the colleague may change something in it,
// the member gets it through a group, the outsider belongs to another workspace. The tests build on each other.
vi.mock("@/lib/db", async () => import("./psql-db"));

const owner = actor("owner");
const guest = actor("guest");
const colleague = actor("colleague");

let base: string;
let orders: Table;
let customers: Table;
let app: string;
let version = 1;
let y = 1;
const field = {} as Record<
  | "amount"
  | "note"
  | "secret"
  | "hidden"
  | "state"
  | "who"
  | "photo"
  | "code"
  | "customer"
  | "from"
  | "double"
  | "contact"
  | "rank"
  | "price"
  | "weight"
  | "tare"
  | "supplier",
  string
>;
const view = {} as Record<
  "open" | "board" | "gallery" | "chart" | "divided" | "total",
  { id: string; version: number }
>;
const grant = {} as Record<
  "guest" | "colleague" | "admin" | "group" | "pair",
  string
>;
/** By entry and text the field that holds it, to tell which field a new name comes from. */
const texts = new Map<string, string>();
const page = {
  orders: createBlockId(),
  free: createBlockId(),
  customers: createBlockId(),
};
const filtered = createBlockId();
let document: AppDocument;
let group: string;

const frame = (id = createBlockId()) => ({
  ...{ id, x: 0, y: y++, w: 12, h: 1 },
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
const pageOf = (id: string) => document.pages.find((one) => one.id === id)!;
function add(pageId: string, block: object) {
  const added = { ...frame(), ...block } as unknown as AppBlock;
  pageOf(pageId).blocks.push(added);
  return added;
}
const change = (id: string, more: object) => {
  for (const one of document.pages) {
    one.blocks = one.blocks.map((block) =>
      block.id === id ? ({ ...block, ...more } as AppBlock) : block,
    );
  }
};

async function save() {
  const saved = got(
    await saveBaseAppDraft(owner, base, app, { version, document }),
    "saved",
  );
  version = saved.draft.version;
}
const preview = async () =>
  got(await previewAppPublication(owner, ws.own, app, version), "ok").preview;
const publish = (token: string, at = version) =>
  publishAppFromEditor(owner, ws.own, app, { version: at, token });
const state = async () =>
  (await getAppEditor(owner, ws.own, app))!.app.publication;
const versions = async () =>
  got(
    await listAppEditorVersions(owner, ws.own, app, {
      limit: 100,
      after: null,
    }),
    "ok",
  ).items;

const audiencesOf = (tables: AppPreviewTable[], fieldId: string) =>
  tables.flatMap(({ fields }) =>
    fields.filter((one) => one.fieldId === fieldId).map((one) => one.audience),
  );
const waysOf = (tables: AppPreviewTable[], fieldId: string) =>
  tables.flatMap(({ fields }) =>
    fields.filter((one) => one.fieldId === fieldId).flatMap((one) => one.ways),
  );
const only = (grantId: string) => [[expect.objectContaining({ grantId })]];
const isFor = (grantIds: string[]) => (audience: AppAudience) =>
  audience === "all" || audience.some((one) => grantIds.includes(one.grantId));

type Sight = {
  entries: Set<string>;
  values: Set<string>;
  names: Set<string>;
  fields: Set<string>;
  editable: Set<string>;
  /** What charts and summaries come to, with the fields that they are drawn from. */
  totals: Map<string, string[]>;
};
/** Everything that the holder of a grant gets of the published app, over all pages and views. */
async function sightOf(who: Actor): Promise<Sight> {
  const open = (await openApp(who, app))!;
  const sight: Sight = {
    entries: new Set(),
    values: new Set(),
    names: new Set(),
    fields: new Set(Object.keys(open.fields)),
    editable: new Set(),
    totals: new Map(),
  };
  for (const shown of open.pages) {
    const places: (string | null)[] = shown.kind === "list" ? [null] : [];
    for (const block of shown.blocks) {
      if (block.type === "field" && block.editable)
        sight.editable.add(block.fieldId);
      if (block.type !== "view") continue;
      block.editable?.forEach((id) => sight.editable.add(id));
      const at = { appId: app, pageId: shown.id, blockId: block.id };
      const { group, chart, summaries } = block.options;
      const drawn = [
        group?.fieldId,
        chart?.secondGroup?.fieldId,
        chart && "fieldId" in chart.value ? chart.value.fieldId : undefined,
        ...Object.keys(summaries),
      ].flatMap((id) => id ?? []);
      const isChart = block.presentation === "chart";
      const total = got(
        await (isChart ? readAppChart : summarizeAppView)(who, at, {}),
        "ok",
      );
      sight.totals.set(`${block.id} ${JSON.stringify(total)}`, drawn);
      if (!isChart) places.push(block.id);
    }
    for (const blockId of places) {
      const found = got(
        await listAppEntries(
          who,
          { appId: app, pageId: shown.id, blockId },
          { limit: 50, after: null },
        ),
        "ok",
      );
      for (const listed of found.items) {
        const whole =
          blockId === null
            ? await getAppEntry(
                who,
                { appId: app, pageId: shown.id },
                listed.id,
              )
            : null;
        for (const entry of [listed, ...(whole ? [whole] : [])]) {
          sight.entries.add(entry.id);
          if (entry.name !== null) sight.names.add(`${entry.id} ${entry.name}`);
          for (const id of Object.keys(entry.values))
            sight.values.add(`${entry.id} ${id}`);
        }
      }
    }
  }
  return sight;
}

const added = (before: Set<string>, after: Set<string>) =>
  [...after].filter((one) => !before.has(one));

/** What the preview does not name, the holder does not get anew. */
function expectNothingUntold(
  before: Sight,
  after: Sight,
  told: AppPublicationPreview,
  grantIds: string[],
) {
  const mine = isFor(grantIds);
  const fieldsIn = (tables: AppPreviewTable[]) =>
    tables.flatMap(({ fields }) =>
      fields.filter(({ audience }) => mine(audience)),
    );
  const visible = fieldsIn(told.visible);
  const known = new Set(visible.map(({ fieldId }) => fieldId));
  const writable = new Set(
    fieldsIn(told.writable).map(({ fieldId }) => fieldId),
  );
  if (added(before.entries, after.entries).length > 0) {
    expect(told.entries.some(({ audience }) => mine(audience))).toBe(true);
  }
  for (const pair of added(before.values, after.values)) {
    const [entry, fieldId] = pair.split(" ") as [string, string];
    if (before.entries.has(entry)) expect(known).toContain(fieldId);
  }
  const naming = visible
    .filter(({ ways }) => ways.some(({ kind }) => kind === "name"))
    .map(({ fieldId }) => fieldId);
  for (const pair of added(before.names, after.names)) {
    if (!before.entries.has(pair.split(" ")[0]!)) continue;
    expect(naming, pair).toContain(texts.get(pair));
  }
  // A total is new to somebody who was told neither its fields nor the values that it adds up.
  const listed = new Set([...before.values].map((pair) => pair.split(" ")[1]!));
  const moreEntries = told.entries.some(({ audience }) => mine(audience));
  for (const [total, drawn] of after.totals) {
    if (before.totals.has(total) || moreEntries) continue;
    for (const fieldId of drawn)
      if (!listed.has(fieldId)) expect(known, total).toContain(fieldId);
  }
  for (const fieldId of added(before.fields, after.fields))
    expect(known).toContain(fieldId);
  for (const fieldId of added(before.editable, after.editable))
    expect(writable).toContain(fieldId);
}

/** Saves the draft, takes the preview, publishes and compares what both holders get with it. */
async function release(): Promise<AppPublicationPreview> {
  await save();
  const told = await preview();
  expect(told.hasChanges).toBe(true);
  const before = [await sightOf(guest), await sightOf(colleague)] as const;
  got(await publish(told.token), "published");
  expectNothingUntold(before[0], await sightOf(guest), told, [
    grant.guest,
    grant.pair,
  ]);
  expectNothingUntold(before[1], await sightOf(colleague), told, [
    grant.colleague,
  ]);
  return told;
}

async function addView(
  key: keyof typeof view,
  presentation: BaseViewPresentation,
  options: object,
) {
  const made = got(
    await createBaseView(owner, base, orders.id, {
      name: key,
      presentation,
      options,
    }),
    "created",
  ).view;
  view[key] = got(
    await changeBaseView(owner, base, orders.id, made.id, {
      version: made.version,
      shared: true,
    }),
    "changed",
  ).view;
}
async function changeView(key: keyof typeof view, options: object) {
  view[key] = got(
    await changeBaseView(owner, base, orders.id, view[key].id, {
      version: view[key].version,
      options,
    }),
    "changed",
  ).view;
}

beforeAll(async () => {
  setUp();
  // The operations that run here mark the state of an entry with it.
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]);
  vi.stubEnv("BETTER_AUTH_SECRET", secret.trim());
  base = got(await createBase(owner, ws.own, { name: "Vertrieb" }), "created")
    .base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
  customers = await newTable(owner, base, "Kunden");
  orders = await newTable(owner, base, "Bestellungen");
  const make = async (
    table: Table,
    key: keyof typeof field,
    input: Omit<Parameters<typeof addField>[2], "name">,
  ) => {
    field[key] = (
      await addField(owner, table, { name: `Feld ${key}`, ...input })
    ).id;
  };
  await make(customers, "contact", { type: "text" });
  await make(customers, "rank", { type: "text" });
  for (const key of ["note", "secret", "hidden", "code"] as const)
    await make(orders, key, { type: "text" });
  for (const key of ["amount", "price", "weight"] as const)
    await make(orders, key, { type: "number" });
  await make(orders, "state", { type: "single_select" });
  await make(orders, "who", { type: "person" });
  await make(orders, "photo", { type: "file" });
  await make(orders, "customer", {
    type: "link",
    link: { kind: "entry", tableId: customers.id, multiple: false },
  });
  await make(orders, "from", {
    type: "lookup",
    lookup: {
      linkFieldId: field.customer,
      aggregation: "list",
      fieldId: field.contact,
    },
  });
  await make(orders, "double", {
    type: "formula",
    formula: { stored: `{#${field.amount}} * 2` },
  });
  await make(orders, "tare", {
    type: "formula",
    formula: { stored: `{#${field.weight}} * 2` },
  });
  const elsewhere = got(
    await createBase(owner, ws.own, { name: "Einkauf" }),
    "created",
  ).base.id;
  const suppliers = await newTable(owner, elsewhere, "Lieferanten");
  await make(orders, "supplier", {
    type: "link",
    link: { kind: "entry", tableId: suppliers.id, multiple: false },
  });
  const supplier = await addEntry(owner, suppliers, {
    [suppliers.name]: "Weingut Sommer",
  });
  const option = got(
    await createBaseFieldOption(owner, base, orders.id, field.state, {
      name: "offen",
      color: "red",
    }),
    "created",
  ).option.id;

  const hotel = await addEntry(owner, customers, {
    [customers.name]: "Hotel Seeblick",
    [field.contact]: "Frau Ahrens",
    [field.rank]: "A",
  });
  texts.set(`${hotel} Hotel Seeblick`, customers.name);
  for (const [name, amount, state] of [
    ["Eins", 10, option],
    ["Zwei", 20, option],
    ["Drei", 30, null],
  ] as const) {
    const entry = await addEntry(owner, orders, {
      [orders.name]: name,
      [field.amount]: amount,
      [field.note]: `Notiz ${name}`,
      [field.secret]: `Geheim ${name}`,
      [field.hidden]: `Verdeckt ${name}`,
      [field.code]: `Nr ${name}`,
      [field.customer]: [hotel],
      [field.who]: ids.guest,
      [field.price]: amount * 3,
      [field.weight]: amount + 1,
      [field.supplier]: [supplier],
      ...(state && { [field.state]: state }),
    });
    texts.set(`${entry} ${name}`, orders.name);
    texts.set(`${entry} Nr ${name}`, field.code);
  }
  await addView("open", "table", {
    fields: [field.amount],
    filter: where(field.state, "eq", option),
  });

  document = {
    version: 1,
    pages: [
      {
        ...{ id: page.orders, name: "Bestellungen", kind: "list" },
        // The own entries alone, so that the views decide what else is seen. All of them are the guest's.
        ...{ tableId: orders.id, own: [field.who], blocks: [] },
      },
      { id: page.free, name: "Frei", kind: "free", blocks: [] },
    ] as unknown as AppPage[],
  };
  add(page.orders, {
    ...{ type: "field", fieldId: field.amount, editable: true },
  });
  add(page.free, {
    ...{ id: filtered, type: "view", viewId: view.open.id },
    filter: where(field.amount, "gte", 15),
  });
  app = got(
    await createBaseApp(owner, base, { name: "Portal", document }),
    "created",
  ).app.id;

  group = randomUUID();
  admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Lager ${group}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids.member}');`);
}, 120_000);
afterAll(tearDown);

const access = async (
  holder: { accountId: string } | { groupId: string },
  level: "view" | "edit",
) =>
  got(await giveAppAccess(owner, base, app, { holder, level }), "granted").grant
    .id;

describe("the preview of publishing", () => {
  it("tells of a first publication, also while nobody has access", async () => {
    expect(await state()).toBe("never");
    const told = await preview();
    expect(told).toMatchObject({ hasChanges: true, grantCount: 0, gaps: [] });
    expect(audiencesOf(told.visible, field.amount)).toEqual(["all"]);
    expect(audiencesOf(told.writable, field.amount)).toEqual(["all"]);
    expect(waysOf(told.visible, orders.name)).toContainEqual({ kind: "name" });
    expect(told.entries.map(({ reason }) => reason)).toEqual([
      "table",
      "table",
    ]);

    grant.guest = await access({ accountId: ids.guest }, "view");
    grant.colleague = await access({ accountId: ids.colleague }, "edit");
    // Access that was given in between is something that the token did not see.
    const changed = got(await publish(told.token), "changed");
    expect(changed.preview.grantCount).toBe(2);
    expect(await versions()).toEqual([]);
    got(await publish(changed.preview.token), "published");
    expect(await state()).toBe("unchanged");
    expect(await preview()).toMatchObject({
      hasChanges: false,
      visible: [],
      writable: [],
      entries: [],
    });
  });

  it("names a field for those alone who get it anew", async () => {
    add(page.orders, { type: "field", fieldId: field.note });
    const secret = add(page.orders, {
      ...{ type: "field", fieldId: field.secret },
      visibleTo: [grant.colleague],
    });
    let told = await release();
    expect(audiencesOf(told.visible, field.note)).toEqual(["all"]);
    expect(audiencesOf(told.visible, field.secret)).toEqual(
      only(grant.colleague),
    );
    expect(audiencesOf(told.visible, field.amount)).toEqual([]);
    expect(told.entries).toEqual([]);

    change(secret.id, { visibleTo: undefined });
    told = await release();
    expect(audiencesOf(told.visible, field.secret)).toEqual(["all"]);
  });

  it("follows lookups, formulas and links to where values come from", async () => {
    add(page.orders, { type: "field", fieldId: field.from });
    let told = await release();
    expect(audiencesOf(told.visible, field.from)).toEqual(["all"]);
    expect(waysOf(told.visible, field.contact)).toContainEqual({
      kind: "lookup",
      through: expect.objectContaining({ fieldId: field.from }),
    });
    expect(told.visible.map(({ tableId }) => tableId)).toContain(customers.id);

    add(page.orders, { type: "field", fieldId: field.double });
    told = await release();
    expect(waysOf(told.visible, field.amount)).toEqual([
      {
        kind: "formula",
        through: expect.objectContaining({ fieldId: field.double }),
      },
    ]);

    add(page.orders, { type: "linked", fieldId: field.customer });
    told = await release();
    expect(waysOf(told.visible, customers.name)).toContainEqual({
      kind: "link",
      through: expect.objectContaining({ fieldId: field.customer }),
    });
  });

  it("names what can be changed anew", async () => {
    const note = pageOf(page.orders).blocks.find(
      (block) => block.type === "field" && block.fieldId === field.note,
    )!;
    change(note.id, { editable: true });
    const told = await release();
    expect(audiencesOf(told.writable, field.note)).toEqual(["all"]);
    expect(told.visible).toEqual([]);
  });

  it("tells what a change of a shared view brings with the next publication", async () => {
    const options = {
      fields: [field.amount, field.state],
      filter: where(field.amount, "gte", 0),
    };
    await changeView("open", options);
    expect(await state()).toBe("changed");
    let told = await preview();
    expect(told.hasChanges).toBe(true);
    expect(audiencesOf(told.visible, field.state)).toEqual(["all"]);
    expect(told.entries).toEqual([
      expect.objectContaining({
        ...{ blockId: filtered, reason: "filter", audience: "all" },
      }),
    ]);
    told = await release();

    change(filtered, { filter: undefined });
    told = await release();
    expect(told.entries.map(({ reason }) => reason)).toEqual(["filter"]);
  });

  it("tells when a list stops being the own entries alone", async () => {
    change(filtered, { own: [field.who] });
    expect((await release()).entries).toEqual([]);
    change(filtered, { own: undefined });
    expect((await release()).entries).toEqual([
      expect.objectContaining({ blockId: filtered, reason: "own" }),
    ]);
  });

  it("tells of a table that was not shown, with the second line of its list", async () => {
    document.pages.push({
      ...{ id: page.customers, name: "Kunden", kind: "list", blocks: [] },
      ...{ tableId: customers.id, subtitleFieldId: field.rank },
    } as unknown as AppPage);
    const told = await release();
    expect(audiencesOf(told.visible, field.rank)).toEqual(["all"]);
    expect(told.entries).toContainEqual(
      expect.objectContaining({ tableId: customers.id, reason: "table" }),
    );
  });

  it("names images, columns, charts and forms", async () => {
    await addView("board", "board", {
      fields: [field.amount],
      group: { fieldId: field.state },
    });
    await addView("gallery", "gallery", {
      fields: [field.amount],
      imageField: field.photo,
    });
    await addView("chart", "chart", { group: { fieldId: field.who } });
    add(page.free, { type: "view", viewId: view.board.id });
    add(page.free, {
      ...{ type: "view", viewId: view.gallery.id },
      visibleTo: [grant.guest],
    });
    add(page.free, { type: "view", viewId: view.chart.id });
    add(page.free, {
      ...{ type: "form", tableId: orders.id },
      fields: [{ fieldId: field.code }],
    });
    const told = await release();
    expect(audiencesOf(told.visible, field.photo)).toEqual(only(grant.guest));
    expect(audiencesOf(told.visible, field.who)).toEqual(["all"]);
    expect(waysOf(told.visible, field.code)).toEqual([{ kind: "form" }]);
    expect(waysOf(told.writable, field.code)).toEqual([{ kind: "form" }]);
  });

  it("tells that another field names the entries", async () => {
    const { version: of } = (await getBaseField(
      owner,
      base,
      orders.id,
      field.code,
    ))!;
    got(
      await changeBaseField(owner, base, orders.id, field.code, {
        version: of,
        after: null,
      }),
      "changed",
    );
    expect(await state()).toBe("changed");
    const told = await release();
    expect(waysOf(told.visible, field.code)).toContainEqual({ kind: "name" });
  });

  it("leaves out who sees the base anyway, but no group", async () => {
    grant.admin = await access({ accountId: ids.admin }, "view");
    grant.group = await access({ groupId: group }, "view");
    add(page.orders, {
      ...{ type: "field", fieldId: field.hidden },
      visibleTo: [grant.admin, grant.group],
    });
    const told = await release();
    expect(audiencesOf(told.visible, field.hidden)).toEqual([
      [expect.objectContaining({ grantId: grant.group, kind: "group" })],
    ]);
    expect(told.grantCount).toBe(4);
  });

  it("tells what one holder reaches only with both of its grants", async () => {
    const pair = randomUUID();
    admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${pair}', '${ws.own}', 'Keller ${pair}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${pair}', '${ws.own}', '${ids.guest}');`);
    grant.pair = await access({ groupId: pair }, "view");
    const second = createBlockId();
    document.pages.push({
      ...{ id: second, name: "Keller", kind: "list", blocks: [] },
      ...{ tableId: orders.id, visibleTo: [grant.guest] },
    } as unknown as AppPage);
    add(second, {
      ...{ type: "field", fieldId: field.hidden },
      visibleTo: [grant.pair],
    });
    const told = await release();
    expect(audiencesOf(told.visible, field.hidden)).toEqual([
      expect.arrayContaining([
        expect.objectContaining({ grantId: grant.guest }),
        expect.objectContaining({ grantId: grant.pair }),
      ]),
    ]);
  });

  it("does not count a chart over a base that a reader does not see", async () => {
    const sum = { summary: "sum", fieldId: field.price };
    await addView("divided", "chart", {
      group: { fieldId: field.supplier },
      chart: { kind: "column", value: sum },
    });
    add(page.free, { type: "view", viewId: view.divided.id });
    await release();
    await addView("total", "chart", { chart: { kind: "number", value: sum } });
    add(page.free, { type: "view", viewId: view.total.id });
    const told = await release();
    expect(audiencesOf(told.visible, field.price)).toEqual(["all"]);
  });

  it("tells a source that is shown itself after its formula", async () => {
    add(page.orders, { type: "field", fieldId: field.tare });
    await release();
    add(page.orders, { type: "field", fieldId: field.weight });
    const told = await release();
    expect(audiencesOf(told.visible, field.weight)).toEqual(["all"]);
  });

  it("does not publish what it has not told of", async () => {
    add(page.free, { type: "text", text: "Hallo" });
    await save();
    const told = await preview();
    await changeView("open", { fields: [field.amount, field.note] });
    const count = (await versions()).length;
    const refused = got(await publish(told.token), "changed");
    expect(refused.preview.token).not.toBe(told.token);
    expect(await versions()).toHaveLength(count);

    expect(await publish(refused.preview.token, version - 1)).toMatchObject({
      status: "version_conflict",
      currentVersion: version,
    });
    expect(
      await previewAppPublication(owner, ws.own, app, version - 1),
    ).toMatchObject({ status: "version_conflict", currentVersion: version });
    got(await publish(refused.preview.token), "published");
    expect(await versions()).toHaveLength(count + 1);
  });
});

describe("earlier versions", () => {
  it("are listed page by page with who published them", async () => {
    const all = await versions();
    const first = got(
      await listAppEditorVersions(owner, ws.own, app, {
        limit: 2,
        after: null,
      }),
      "ok",
    );
    expect(first.items).toEqual(all.slice(0, 2));
    expect(first.next).toBe(all[1]!.number);
    expect(all.at(-1)).toMatchObject({
      number: 1,
      publishedBy: { type: "account" },
    });
  });

  it("are drawn like the draft and can become it again", async () => {
    const shown = (await getAppEditorVersion(owner, ws.own, app, 1))!;
    expect(shown).toMatchObject({ number: 1, gaps: [] });
    expect(shown.pages.map(({ id }) => id)).toEqual([page.orders, page.free]);
    expect(shown.pages[1]!.blocks.map(({ id }) => id)).toEqual([filtered]);
    expect(await getAppEditorVersion(owner, ws.own, app, 999)).toBeNull();

    expect(
      await restoreAppEditorVersion(owner, ws.own, app, 1, {
        version: version - 1,
      }),
    ).toMatchObject({ status: "version_conflict" });
    const restored = got(
      await restoreAppEditorVersion(owner, ws.own, app, 1, { version }),
      "saved",
    );
    version = restored.draft.version;
    expect(await state()).toBe("changed");
  });
});

describe("whoever does not manage the base", () => {
  const everything = async (who: Actor, appId = app, workspaceId = ws.own) => [
    await previewAppPublication(who, workspaceId, appId, version),
    await publishAppFromEditor(who, workspaceId, appId, {
      version,
      token: "x",
    }),
    await listAppEditorVersions(who, workspaceId, appId, {
      limit: 10,
      after: null,
    }),
    await getAppEditorVersion(who, workspaceId, appId, 1),
    await restoreAppEditorVersion(who, workspaceId, appId, 1, { version }),
  ];
  const nothing = { status: "not_found" };
  const NOTHING = [nothing, nothing, nothing, null, nothing];

  it("gets what an invented app gets", async () => {
    for (const name of [
      "admin",
      "guest",
      "colleague",
      "member",
      "instance",
      "outsider",
    ] as const) {
      expect(await everything(actor(name)), name).toEqual(NOTHING);
    }
    expect(await everything(owner, randomUUID())).toEqual(NOTHING);
    expect(await everything(owner, app, ws.other)).toEqual(NOTHING);
    expect(await everything({ ...owner, tokenId: randomUUID() })).toEqual(
      NOTHING,
    );
  });

  // Last: an archived base takes no more changes.
  it("and whoever does cannot publish in an archived base", async () => {
    const told = await preview();
    const of = (await getBase(owner, base))!;
    got(
      await changeBase(owner, base, { version: of.version, archived: true }),
      "changed",
    );
    expect(await previewAppPublication(owner, ws.own, app, version)).toEqual({
      status: "archived",
    });
    expect(await publish(told.token)).toEqual({ status: "archived" });
    expect(
      await restoreAppEditorVersion(owner, ws.own, app, 1, { version }),
    ).toEqual({ status: "archived" });
    expect((await versions()).length).toBeGreaterThan(0);
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createBaseApp,
  deleteBaseApp,
  endPublicApp,
  getAppEntry,
  getAppFile,
  getPublicAppState,
  giveAppAccess,
  listAppEntries,
  makeAppPublic,
  openApp,
  openPublicApp,
  previewAppPublication,
  previewPublicApp,
  publishAppFromEditor,
  publishBaseApp,
  readAppChart,
  restoreBaseApp,
  saveBaseAppDraft,
  summarizeAppView,
  WITHOUT_ACCOUNT,
  type AppEntriesQuery,
  type AppPreviewTable,
  type AppReader,
} from "@/lib/apps";
import type { AppBlock, AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import { createBaseAutomation } from "@/lib/automations";
import {
  changeBase,
  changeBaseView,
  createBase,
  createBaseFieldOption,
  createBaseView,
  getBase,
} from "@/lib/bases";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import { createBlockId } from "@/lib/pages/format/ids";
import { deletePlace, restorePlace } from "@/lib/places";
import { allowPublicApps, getPublicAppSettings } from "@/lib/shares";
import { createApiTokenValue } from "@/lib/tokens/token";
import { got, type Table } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  newOwnBase,
  newTable,
  secured,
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
import { filesScanned, psqlSession } from "./stack";

// What everybody reads of a public app without an account, who makes it public and how that ends. The operations run
// against the runtime roles through psql-db.ts. The owner manages the base, the admin only sees it, the guest has access
// to the app, member and friend have nothing, the outsider belongs to another workspace.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
const guest = actor("guest");
const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };
/** In everything that nobody may get without an account, besides the names of persons. */
const SECRET = `geheim${run}`;
const PERSON = "Konto ";
const FILE = "Etikett der Flasche";

let base: string;
let wines: Table;
let vineyards: Table;
let teams: Table;
let app: string;
let version = 1;
const field = {} as Record<
  | "owner"
  | "lead"
  | "amount"
  | "note"
  | "who"
  | "by"
  | "changed"
  | "state"
  | "file"
  | "vineyard"
  | "supplier"
  | "tasks"
  | "team"
  | "grower"
  | "from"
  | "cost"
  | "double"
  | "year"
  | "whoText"
  | "chained"
  | "teamText"
  | "supplierText"
  | "button",
  string
>;
/** Neither they nor what is made of them is there without an account. */
const KEPT = [
  ...(["who", "by", "changed", "supplier", "tasks", "grower"] as const),
  ...(["cost", "whoText", "chained", "teamText", "supplierText"] as const),
];
const SHOWN = [
  ...(["amount", "state", "file", "vineyard", "team"] as const),
  ...(["from", "double", "year"] as const),
];
const view = {} as Record<
  | "all"
  | "groupedByPerson"
  | "filteredByPerson"
  | "filteredByLookup"
  | "filteredByFormula"
  | "boardByPerson"
  | "chartByPerson"
  | "chart"
  | "note",
  string
>;
const page = {
  list: createBlockId(),
  own: createBlockId(),
  hidden: createBlockId(),
  views: createBlockId(),
};
const block = {
  text: createBlockId(),
  all: createBlockId(),
  chart: createBlockId(),
  own: createBlockId(),
  hidden: createBlockId(),
  blockFilter: createBlockId(),
  groupedByPerson: createBlockId(),
  filteredByPerson: createBlockId(),
  filteredByLookup: createBlockId(),
  filteredByFormula: createBlockId(),
  boardByPerson: createBlockId(),
  chartByPerson: createBlockId(),
  form: createBlockId(),
  button: createBlockId(),
};
const PUBLIC_BLOCKS = [block.text, block.all, block.chart, block.form];
const entry = {} as Record<"riesling" | "silvaner", string>;
const file = {} as Record<"shown" | "single" | "blocked", string>;
let state: string;
let rule: string;

const frame = (y: number, id = createBlockId()) => ({
  id,
  x: 0,
  y,
  w: 12,
  h: 1,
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

/** Everything that an app can show, `more` on the free page besides. */
function tasting(more: object[] = []): AppDocument {
  const shown = (id: string, y: number, viewId: string, rest = {}) => ({
    ...{ ...frame(y, id), type: "view", viewId, ...rest },
  });
  return {
    version: 1,
    pages: [
      {
        ...{ id: page.list, name: "Weine", kind: "list", tableId: wines.id },
        subtitleFieldId: field.who,
        blocks: [
          ...[...SHOWN, ...KEPT].map((name, y) => ({
            ...{ ...frame(y), type: "field", fieldId: field[name] },
            ...(name === "amount" && { editable: true }),
          })),
          { ...frame(30), type: "linked", fieldId: field.vineyard },
          {
            ...{ ...frame(31), type: "field", fieldId: field.note },
            visibleTo: [],
          },
          {
            ...{ ...frame(32), type: "button", ruleId: rule },
            label: `Knopf ${SECRET}`,
          },
        ],
      },
      {
        ...{ id: page.own, name: `Eigene ${SECRET}`, kind: "list" },
        ...{ tableId: wines.id, own: [field.who], blocks: [] },
      },
      {
        ...{ id: page.hidden, name: `Verborgen ${SECRET}`, kind: "free" },
        ...{ visibleTo: [], blocks: [] },
      },
      {
        ...{ id: page.views, name: "Übersicht", kind: "free" },
        blocks: [
          {
            ...{ ...frame(0, block.text), type: "text", text: "Willkommen" },
            ...{ fill: "sky", textColor: "#102030" },
          },
          shown(block.all, 1, view.all, { editable: [field.amount] }),
          shown(block.chart, 2, view.chart),
          shown(block.own, 3, view.note, { own: [field.who] }),
          shown(block.hidden, 4, view.note, { visibleTo: [] }),
          shown(block.blockFilter, 5, view.all, {
            filter: where(field.by, "eq", ids.owner),
          }),
          shown(block.groupedByPerson, 6, view.groupedByPerson),
          shown(block.filteredByPerson, 7, view.filteredByPerson),
          shown(block.filteredByLookup, 8, view.filteredByLookup),
          shown(block.filteredByFormula, 9, view.filteredByFormula),
          shown(block.boardByPerson, 10, view.boardByPerson),
          shown(block.chartByPerson, 11, view.chartByPerson),
          {
            ...{ ...frame(12, block.form), type: "form", tableId: wines.id },
            ...{ title: "Anmeldung", thanks: "Danke." },
            fields: [{ fieldId: wines.name, required: true }],
          },
          {
            ...{ ...frame(13, block.button), type: "button", ruleId: rule },
            ...{ label: `Knopf ${SECRET}`, entryId: entry.riesling },
          },
          ...more,
        ],
      },
    ],
  } as unknown as AppDocument;
}

const at = (pageId: string, blockId: string | null = null) => ({
  ...{ appId: app, pageId, blockId },
});
const list = (
  reader: AppReader,
  pageId: string,
  blockId: string | null = null,
  query: AppEntriesQuery = {},
) =>
  listAppEntries(reader, at(pageId, blockId), {
    ...{ limit: 50, after: null, ...query },
  });
const isOpen = async () => (await openPublicApp(app)) !== null;
const rows = () =>
  Number(
    sql(`SELECT count(*) FROM app.base_app_public WHERE app_id = '${app}'`),
  );

/** All that everybody gets of the app without an account. */
async function everything() {
  const opened = (await openPublicApp(app))!;
  const found: unknown[] = [opened];
  for (const shown of opened.pages) {
    if (shown.kind === "list") {
      const listed = got(await list(WITHOUT_ACCOUNT, shown.id), "ok");
      found.push(listed);
      for (const { id } of listed.items) {
        found.push(await getAppEntry(WITHOUT_ACCOUNT, at(shown.id), id));
      }
    }
    for (const one of shown.blocks) {
      if (one.type !== "view") continue;
      const place = { ...at(shown.id), blockId: one.id };
      if (one.presentation === "chart") {
        found.push(got(await readAppChart(WITHOUT_ACCOUNT, place, {}), "ok"));
      } else {
        found.push(
          got(await list(WITHOUT_ACCOUNT, shown.id, one.id), "ok"),
          got(await summarizeAppView(WITHOUT_ACCOUNT, place, {}), "ok"),
        );
      }
    }
  }
  return { opened, said: JSON.stringify(found) };
}
/** Whoever gets nothing gets it everywhere. */
async function expectNothing() {
  expect(await openPublicApp(app)).toBeNull();
  expect(await list(WITHOUT_ACCOUNT, page.list)).toEqual(NOT_FOUND);
  expect(
    await getAppEntry(WITHOUT_ACCOUNT, at(page.list), entry.riesling),
  ).toBeNull();
  const chart = { ...at(page.views), blockId: block.chart };
  const all = { ...at(page.views), blockId: block.all };
  expect(await readAppChart(WITHOUT_ACCOUNT, chart, {})).toEqual(NOT_FOUND);
  expect(await summarizeAppView(WITHOUT_ACCOUNT, all, {})).toEqual(NOT_FOUND);
  expect(
    await getAppFile(
      ...([
        WITHOUT_ACCOUNT,
        at(page.list),
        entry.riesling,
        file.shown,
      ] as const),
    ),
  ).toBeNull();
}

const preview = async () =>
  got(await previewPublicApp(owner, base, app), "ok").preview;
async function open() {
  const { token } = await preview();
  got(await makeAppPublic(owner, base, app, { token }), "public");
}
async function save(document: AppDocument) {
  const input = { version, document };
  version = got(await saveBaseAppDraft(owner, base, app, input), "saved").draft
    .version;
}
const publish = async () =>
  got(await publishBaseApp(owner, base, app, { version }), "published");
const fieldsOf = (tables: AppPreviewTable[]) =>
  tables.flatMap(({ fields }) => fields.map(({ fieldId }) => fieldId));
function newToken(n: Name): Actor {
  const tokenId = randomUUID();
  const { hash, displayPrefix } = createApiTokenValue();
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${tokenId}', '${ids[n]}', 't', '${hash}', '${displayPrefix}');`);
  return { accountId: ids[n], tokenId };
}

beforeAll(async () => {
  setUp();
  secured(ids.owner);
  base = got(await createBase(owner, ws.own, { name: SECRET }), "created").base
    .id;
  const other = got(
    await createBase(owner, ws.own, { name: `Einkauf ${SECRET}` }),
    "created",
  ).base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
  vineyards = await newTable(owner, base, "Weingüter");
  teams = await newTable(owner, base, "Teams");
  wines = await newTable(owner, base, "Weine");
  const suppliers = await newTable(owner, other, "Lieferanten");
  const add = async (
    table: Table,
    key: keyof typeof field,
    input: Omit<Parameters<typeof addField>[2], "name">,
  ) => {
    field[key] = (
      await addField(owner, table, { name: `Feld ${key}`, ...input })
    ).id;
  };
  const link = (table: Table) => ({
    type: "link" as const,
    link: { kind: "entry" as const, tableId: table.id, multiple: false },
  });
  const formula = (stored: string) => ({
    ...{ type: "formula" as const, formula: { stored } },
  });
  await add(vineyards, "owner", { type: "person" });
  await add(teams, "lead", { type: "person" });
  // From now on a person names the teams.
  admin(
    `UPDATE app.base_field_with_trash SET position = -1 WHERE id = '${field.lead}';`,
  );
  await add(wines, "amount", { type: "number" });
  await add(wines, "note", { type: "text" });
  await add(wines, "who", { type: "person" });
  await add(wines, "by", { type: "created_by" });
  await add(wines, "changed", { type: "updated_by" });
  await add(wines, "state", { type: "single_select" });
  await add(wines, "file", { type: "file" });
  await add(wines, "button", { type: "button", label: "Los" });
  await add(wines, "vineyard", link(vineyards));
  await add(wines, "supplier", link(suppliers));
  await add(wines, "team", link(teams));
  await add(wines, "tasks", {
    ...{ type: "link", link: { kind: "task", multiple: true } },
  });
  const lookup = (linkFieldId: string, fieldId: string) => ({
    type: "lookup" as const,
    lookup: { linkFieldId, aggregation: "list" as const, fieldId },
  });
  await add(wines, "grower", lookup(field.vineyard, field.owner));
  await add(wines, "from", lookup(field.vineyard, vineyards.name));
  await add(wines, "cost", lookup(field.supplier, suppliers.name));
  await add(wines, "double", formula(`{#${field.amount}} * 2`));
  await add(wines, "year", formula("YEAR(TODAY())"));
  await add(wines, "whoText", formula(`{#${field.who}} & ""`));
  await add(wines, "chained", formula(`{#${field.whoText}} & "!"`));
  await add(wines, "teamText", formula(`{#${field.team}} & ""`));
  await add(wines, "supplierText", formula(`{#${field.supplier}} & ""`));
  state = got(
    await createBaseFieldOption(owner, base, wines.id, field.state, {
      ...{ name: "Offen", color: "red" },
    }),
    "created",
  ).option.id;
  rule = got(
    await createBaseAutomation(owner, base, {
      trigger: {
        type: "entry.button_pressed",
        ...{ tableId: wines.id, fieldId: field.button },
      },
      action: { type: "set_field", fieldId: field.note, value: SECRET },
    }),
    "created",
  ).automation.id;

  const vineyard = await addEntry(owner, vineyards, {
    ...{ [vineyards.name]: "Gut am Hang", [field.owner]: ids.friend },
  });
  const group = await addEntry(owner, teams, {
    ...{ [teams.name]: SECRET, [field.lead]: ids.friend },
  });
  const supplier = await addEntry(owner, suppliers, {
    [suppliers.name]: `Großhandel ${SECRET}`,
  });
  for (const name of ["shown", "single", "blocked"] as const) {
    const added = call(
      ...(["owner", "POST"] as const),
      `/bases/${base}/files?name=${name}.txt`,
      FILE,
    );
    file[name] = (await ok(added, 201)).id;
  }
  entry.riesling = await addEntry(owner, wines, {
    ...{ [wines.name]: "Riesling", [field.amount]: 5 },
    ...{ [field.note]: SECRET, [field.who]: ids.friend },
    ...{ [field.state]: state, [field.vineyard]: [vineyard] },
    ...{ [field.supplier]: [supplier], [field.team]: [group] },
    [field.file]: Object.values(file),
  });
  entry.silvaner = await addEntry(owner, wines, {
    ...{ [wines.name]: "Silvaner", [field.amount]: 7, [field.note]: SECRET },
  });
  await filesScanned(ws.own);
  admin(`UPDATE app.file SET only_for = '${ids.guest}' WHERE id = '${file.single}';
UPDATE app.file_version SET scan_state = 'blocked', threat = 'Test', scanned_at = now() WHERE file_id = '${file.blocked}';`);

  const addView = async (
    key: keyof typeof view,
    presentation: "table" | "board" | "chart",
    options: object,
  ) => {
    const made = got(
      await createBaseView(owner, base, wines.id, {
        ...{ name: `Ansicht ${key}`, presentation },
        options: { fields: [field.amount], ...options },
      } as Parameters<typeof createBaseView>[3]),
      "created",
    ).view;
    view[key] = got(
      await changeBaseView(owner, base, wines.id, made.id, {
        ...{ version: made.version, shared: true },
      }),
      "changed",
    ).view.id;
  };
  await addView("all", "table", {
    fields: [...SHOWN, ...KEPT].map((name) => field[name]),
    sort: [
      { fieldId: field.who, descending: false },
      { fieldId: field.amount, descending: true },
    ],
    summaries: { [field.amount]: "sum", [field.who]: "count" },
  });
  await addView("groupedByPerson", "table", { group: { fieldId: field.who } });
  await addView("filteredByPerson", "table", {
    filter: where(field.who, "eq", ids.owner),
  });
  await addView("filteredByLookup", "table", {
    filter: where(field.grower, "ne", null),
  });
  await addView("filteredByFormula", "table", {
    filter: where(field.whoText, "contains", "Konto"),
  });
  await addView("boardByPerson", "board", { group: { fieldId: field.who } });
  const total = { summary: "sum", fieldId: field.amount };
  await addView("chart", "chart", {
    ...{ group: { fieldId: field.state } },
    chart: { kind: "column", value: total },
  });
  await addView("chartByPerson", "chart", {
    ...{ group: { fieldId: field.who } },
    chart: { kind: "column", value: total },
  });
  await addView("note", "table", { fields: [field.note] });

  app = got(
    await createBaseApp(owner, base, {
      ...{ name: "Weinprobe", document: tasting() },
    }),
    "created",
  ).app.id;
  got(
    await giveAppAccess(owner, base, app, {
      ...{ holder: { accountId: ids.guest }, level: "view" },
    }),
    "granted",
  );
}, 180_000);
afterAll(tearDown);

describe("making an app public", () => {
  it("needs a published one", async () => {
    expect(await getPublicAppState(owner, base, app)).toEqual({
      ...{ status: "ok", isPublic: false, refused: "unpublished" },
      ...{ limits: null, editLinks: null },
    });
    const unpublished = { status: "unpublished" };
    expect(await previewPublicApp(owner, base, app)).toEqual(unpublished);
    expect(await makeAppPublic(owner, base, app, { token: "x" })).toEqual(
      unpublished,
    );
    expect(
      acting(
        "owner",
        `INSERT INTO app.base_app_public (app_id, workspace_id, base_id, created_by) VALUES ('${app}', '${ws.own}', '${base}', '${ids.owner}');`,
      ),
    ).toContain("not a published app");
    await publish();
    await expectNothing();
  });

  it("tells before what everybody will read, and of nothing that stays hidden", async () => {
    const told = await preview();
    expect(told.pages).toEqual([
      { id: page.list, name: "Weine" },
      { id: page.views, name: "Übersicht" },
    ]);
    const fields = fieldsOf(told.visible);
    expect(fields).toEqual(
      expect.arrayContaining([
        ...SHOWN.map((name) => field[name]),
        ...[wines.name, vineyards.name],
      ]),
    );
    for (const name of [...KEPT, "owner", "lead", "note"] as const) {
      expect(fields, name).not.toContain(field[name]);
    }
    expect(told.entries.map(({ blockId }) => blockId)).toEqual(
      expect.arrayContaining([null, block.all, block.chart]),
    );
    expect(JSON.stringify(told)).not.toContain(SECRET);
    expect(await isOpen()).toBe(false);
  });

  it("takes only the token of the last preview", async () => {
    const { token } = await preview();
    await save(tasting([{ ...frame(20), type: "view", viewId: view.note }]));
    await publish();
    const refused = got(
      await makeAppPublic(owner, base, app, { token }),
      "changed",
    );
    expect(fieldsOf(refused.preview.visible)).toContain(field.note);
    expect(await isOpen()).toBe(false);
    await save(tasting());
    await publish();
    // The number of the version counts as well.
    got(await makeAppPublic(owner, base, app, { token }), "changed");
    expect(rows()).toBe(0);
  });

  it("is for whoever manages the base in person alone", async () => {
    const { token } = await preview();
    const everythingOf = async (who: Actor, of = app) => [
      await getPublicAppState(who, base, of),
      await previewPublicApp(who, base, of),
      await makeAppPublic(who, base, of, { token }),
      await endPublicApp(who, base, of),
    ];
    for (const [n, answer] of [
      ["admin", FORBIDDEN],
      ["guest", NOT_FOUND],
      ["member", NOT_FOUND],
      ["friend", NOT_FOUND],
      ["outsider", NOT_FOUND],
      ["instance", NOT_FOUND],
    ] as const) {
      expect(await everythingOf(actor(n)), n).toEqual(Array(4).fill(answer));
    }
    const byToken = newToken("owner");
    expect(await everythingOf(byToken)).toEqual(Array(4).fill(FORBIDDEN));
    expect(await everythingOf(owner, randomUUID())).toEqual(
      Array(4).fill(NOT_FOUND),
    );
    const insert = (n: Name) =>
      `INSERT INTO app.base_app_public (app_id, workspace_id, base_id, created_by) VALUES ('${app}', '${ws.own}', '${base}', '${ids[n]}');`;
    for (const n of ["admin", "guest", "member", "outsider"] as const) {
      expect(acting(n, insert(n)), n).toContain("row-level security");
    }
    expect(
      acting(
        "owner",
        `SELECT set_config('buketz.acting_token', '${byToken.tokenId}', true) \\g /dev/null
${insert("owner")}`,
      ),
    ).toContain("a token makes nothing public");
    expect(psqlSession("buketz_app", insert("owner"))).toContain(
      "row-level security",
    );
    expect(rows()).toBe(0);
  });

  it("opens it, once", async () => {
    const { token } = await preview();
    got(await makeAppPublic(owner, base, app, { token }), "public");
    expect(await isOpen()).toBe(true);
    const already = { status: "already_public" };
    expect(await makeAppPublic(owner, base, app, { token })).toEqual(already);
    expect(await previewPublicApp(owner, base, app)).toEqual(already);
    expect(await getPublicAppState(owner, base, app)).toEqual({
      ...{ status: "ok", isPublic: true, refused: null },
      limits: { dailyEntries: 1000, addressEntries: 20, entriesToday: 0 },
      editLinks: { isOn: false, days: 14 },
    });
  });

  it("is not there in a personal area", async () => {
    const member = actor("member");
    const own = await newOwnBase(member, "Privat");
    const table = await newTable(member, own, "Notizen");
    const document = {
      version: 1,
      pages: [
        {
          ...{ id: createBlockId(), name: "Notizen", kind: "list" },
          ...{ tableId: table.id, blocks: [] },
        },
      ],
    } as unknown as AppDocument;
    const { id } = got(
      await createBaseApp(member, own, { name: "Privat", document }),
      "created",
    ).app;
    got(await publishBaseApp(member, own, id, { version: 1 }), "published");
    const refused = { status: "personal_area" };
    expect(await previewPublicApp(member, own, id)).toEqual(refused);
    expect(await makeAppPublic(member, own, id, { token: "x" })).toEqual(
      refused,
    );
    expect(
      acting(
        "member",
        `INSERT INTO app.base_app_public (app_id, workspace_id, base_id, created_by) VALUES ('${id}', '${ws.own}', '${own}', '${ids.member}');`,
      ),
    ).toContain("no app of a personal area is public");
  });
});

describe("without an account", () => {
  it("everybody gets what the app shows, and nothing of persons and other places", async () => {
    const { opened, said } = await everything();
    expect(opened.pages.map(({ id }) => id)).toEqual([page.list, page.views]);
    expect(opened.pages[1]!.blocks.map(({ id }) => id)).toEqual(PUBLIC_BLOCKS);
    expect(opened.pages[1]!.blocks[0]).toMatchObject({
      fill: "sky",
      textColor: "#102030",
    });
    expect(opened.pages[0]).not.toHaveProperty("subtitleFieldId");
    expect(Object.keys(opened.fields).sort()).toEqual(
      [wines.name, ...SHOWN.map((name) => field[name])].sort(),
    );
    for (const key of ["workspaceId", "canEdit", "baseId", "version"]) {
      expect(opened, key).not.toHaveProperty(key);
    }
    for (const word of [
      ...[SECRET, PERSON, "editable", "Knopf", "visibleTo"],
      ...[ws.own, base, rule, wines.id, vineyards.id, ...Object.values(ids)],
      ...KEPT.map((name) => field[name]),
      ...Object.values(view),
    ]) {
      expect(said, word).not.toContain(word);
    }
  });

  it("an entry has its values, its files and the names of what is linked in the base", async () => {
    const found = await getAppEntry(
      ...([WITHOUT_ACCOUNT, at(page.list), entry.riesling] as const),
    );
    expect(found).toEqual({
      ...{ id: entry.riesling, name: "Riesling" },
      values: {
        ...{ [field.amount]: 5, [field.double]: 10 },
        [field.state]: { id: state, name: "Offen", color: "red" },
        [field.vineyard]: ["Gut am Hang"],
        [field.from]: ["Gut am Hang"],
        [field.year]: new Date().getFullYear(),
        [field.file]: [
          expect.objectContaining({ id: file.shown, name: "shown.txt" }),
        ],
      },
    });
    // In the order of the view without the person in front.
    const listed = got(
      await list(WITHOUT_ACCOUNT, page.views, block.all),
      "ok",
    );
    expect(listed.items.map(({ name }) => name)).toEqual([
      ...["Silvaner", "Riesling"],
    ]);
    const place = { ...at(page.views), blockId: block.all };
    expect(await summarizeAppView(WITHOUT_ACCOUNT, place, {})).toMatchObject({
      count: 2,
      summary: { [field.amount]: 12 },
      groups: [],
    });
  });

  it("what is held back is like what never was", async () => {
    const blocks = Object.values(block).filter(
      (id) => !PUBLIC_BLOCKS.includes(id),
    );
    // A form has no entries to read either.
    for (const id of [...blocks, block.form, createBlockId()]) {
      const place = { ...at(page.views), blockId: id };
      expect(await list(WITHOUT_ACCOUNT, page.views, id), id).toEqual(
        NOT_FOUND,
      );
      expect(await summarizeAppView(WITHOUT_ACCOUNT, place, {}), id).toEqual(
        NOT_FOUND,
      );
      expect(await readAppChart(WITHOUT_ACCOUNT, place, {}), id).toEqual(
        NOT_FOUND,
      );
    }
    for (const id of [page.own, page.hidden, createBlockId()]) {
      expect(await list(WITHOUT_ACCOUNT, id), id).toEqual(NOT_FOUND);
      expect(
        await getAppEntry(WITHOUT_ACCOUNT, at(id), entry.riesling),
      ).toBeNull();
    }
  });

  it("nobody finds something by what is not shown, or hears why", async () => {
    for (const query of [
      { filter: where(field.who, "eq", ids.friend) },
      { filter: where(field.note, "contains", SECRET) },
      { filter: where(randomUUID(), "eq", null) },
      { sort: [{ fieldId: field.by, descending: false }] },
    ] as AppEntriesQuery[]) {
      expect(await list(WITHOUT_ACCOUNT, page.views, block.all, query)).toEqual(
        NOT_FOUND,
      );
    }
    for (const q of [SECRET, "Konto"]) {
      expect(
        await list(WITHOUT_ACCOUNT, page.views, block.all, { q }),
      ).toMatchObject({ items: [] });
    }
    expect(
      await list(WITHOUT_ACCOUNT, page.views, block.all, { q: "riesl" }),
    ).toMatchObject({ items: [{ name: "Riesling" }] });
  });

  it("a file comes only with its entry and when it is there for everybody", async () => {
    const read = (of: string, entryId = entry.riesling, pageId = page.list) =>
      getAppFile(WITHOUT_ACCOUNT, at(pageId), entryId, of);
    expect(await read(file.shown)).toMatchObject({ name: "shown.txt" });
    for (const [of, entryId, pageId] of [
      [file.single],
      [file.blocked],
      [randomUUID()],
      [file.shown, entry.silvaner],
      [file.shown, entry.riesling, page.own],
    ] as [string, string?, string?][]) {
      expect(await read(of, entryId, pageId)).toBeNull();
    }
  });

  it("whoever has access gets all that it had before", async () => {
    const opened = (await openApp(guest, app))!;
    expect(opened.pages.map(({ id }) => id)).toEqual([
      ...[page.list, page.own, page.views],
    ]);
    expect(opened.fields).toHaveProperty([field.who]);
    const shown = opened.pages[2]!.blocks.map(({ id }) => id);
    for (const id of [
      ...[block.groupedByPerson, block.filteredByPerson, block.own],
      ...[block.boardByPerson, block.chartByPerson, block.form, block.button],
    ]) {
      expect(shown).toContain(id);
    }
    const found = await getAppEntry(guest, at(page.list), entry.riesling);
    expect(found!.values).toMatchObject({
      [field.who]: { id: ids.friend },
      [field.whoText]: "Konto friend",
    });
  });

  it("the functions of the database give everybody the same, and nothing to an account", () => {
    const place = `'${app}', '${page.list}', NULL`;
    const calls = [
      `SELECT count(*) FROM (SELECT app.open_app_public('${app}') a) x WHERE a IS NOT NULL`,
      `SELECT count(*) FROM (SELECT app.app_entries_public(${place}, '{"limit": 1}') a) x WHERE a IS NOT NULL`,
      `SELECT count(*) FROM (SELECT app.app_view_summary_public('${app}', '${page.views}', '${block.all}', '{}') a) x WHERE a IS NOT NULL`,
      `SELECT count(*) FROM (SELECT app.app_view_chart_public('${app}', '${page.views}', '${block.chart}', '{}') a) x WHERE a IS NOT NULL`,
      `SELECT count(*) FROM app.app_entry_file_public(${place}, '${entry.riesling}', '${file.shown}')`,
      `SELECT count(*) FROM (SELECT app.app_formulas_public(${place}) a) x WHERE a IS NOT NULL`,
      `SELECT count(*) FROM app.app_formula_sources_public(${place}, '{${entry.riesling}}', '[]', 1000)`,
    ];
    const statements = `${calls.join(";\n")};`;
    expect(psqlSession("buketz_app", statements).split("\n")).toEqual(
      Array(7).fill("1"),
    );
    for (const n of [
      ...(["owner", "admin", "guest", "member", "friend"] as const),
      ...(["outsider", "instance"] as const),
    ]) {
      expect(acting(n, statements).trim().split("\n"), n).toEqual(
        Array(7).fill("0"),
      );
    }
    // Every function of this kind is asked here, those of a form in apps-oeffentlich-formular.test.ts and
    // apps-oeffentlich-aendern.test.ts, and the protection against bots in bot-schutz.test.ts.
    expect(
      sql(`SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p
 WHERE p.pronamespace = 'app'::regnamespace AND p.proname ~ '_public$' AND p.prorettype <> 'trigger'::regtype
   AND has_function_privilege('buketz_app', p.oid, 'EXECUTE')`),
    ).toBe(
      "app_entries_public,app_entry_file_public,app_form_choices_public,app_form_state_public,app_formula_sources_public,app_formulas_public,app_own_entry_public,app_turnstile_public,app_view_chart_public,app_view_summary_public,change_app_own_entry_public,finish_app_form_public,hold_app_form_public,hold_app_own_entry_public,keep_app_edit_link_public,keep_app_results_public,open_app_public,send_app_form_public",
    );
    // What a formula reads is only given when one that is shown reads it.
    expect(
      psqlSession(
        "buketz_app",
        `SELECT count(*) FROM app.app_formula_sources_public(${place}, '{${entry.riesling}}', '[{"via": [], "values": ["${field.who}"], "links": []}]', 1000);`,
      ),
    ).toBe("0");
    for (const step of [
      `app.public_app('${app}')`,
      `app.app_version_in_use('${app}')`,
      `app.fields_kept_from_public('${base}')`,
      `app.public_parts('${base}', '{}', '{}', '{}')`,
    ]) {
      expect(psqlSession("buketz_app", `SELECT ${step};`), step).toContain(
        "permission denied",
      );
    }
    // Neither the state nor anything of the base is there to be read directly.
    expect(
      psqlSession(
        "buketz_app",
        `SELECT (SELECT count(*) FROM app.base_app_public), (SELECT count(*) FROM app.base_app), (SELECT count(*) FROM app.base_app_version),
  (SELECT count(*) FROM app.base_entry), (SELECT count(*) FROM app.published_base_app);`,
      ),
    ).toBe("0|0|0|0|0");
    for (const n of ["admin", "guest", "member", "outsider"] as const) {
      expect(
        acting(n, "SELECT count(*) FROM app.base_app_public;").trim(),
        n,
      ).toBe("0");
    }
    for (const n of ["admin", "member", "outsider"] as const) {
      expect(
        acting(
          n,
          `SELECT app.preview_public_parts('${base}', '{"pages": []}', '{}', '{}') IS NULL, app.may_publish_app('${app}');`,
        ).trim(),
        n,
      ).toBe("t|f");
    }
  });
});

describe("a new version of a public app", () => {
  const added = {
    ...{ ...frame(20), type: "view" },
  } as unknown as AppBlock;

  it("is told before by what everybody newly reads", async () => {
    await save(tasting([{ ...added, viewId: view.note }]));
    const told = got(
      await previewAppPublication(owner, ws.own, app, version),
      "ok",
    ).preview;
    expect(fieldsOf(told.publicly!.visible)).toEqual([field.note]);
    expect(told.publicly!.pages).toEqual([]);
    expect(told.publicly!.entries).toEqual([]);
    got(
      await publishAppFromEditor(owner, ws.own, app, {
        ...{ version, token: told.token },
      }),
      "published",
    );
    expect((await everything()).said).toContain(SECRET);

    // What only persons see tells nothing.
    await save(
      tasting([{ ...frame(20), type: "view", viewId: view.groupedByPerson }]),
    );
    const next = got(
      await previewAppPublication(owner, ws.own, app, version),
      "ok",
    ).preview;
    expect(next.publicly).toEqual({
      ...{ pages: [], forms: [], visible: [], entries: [] },
    });
  });

  it("does not come from a token", async () => {
    const byToken = newToken("owner");
    await save(tasting());
    expect(await publishBaseApp(byToken, base, app, { version })).toEqual({
      status: "is_public",
    });
    expect(
      acting(
        "owner",
        `SELECT set_config('buketz.acting_token', '${byToken.tokenId}', true) \\g /dev/null
INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, names, shown)
  SELECT app_id, workspace_id, base_id, 999, document, views, names, shown FROM app.base_app_version WHERE app_id = '${app}' LIMIT 1;`,
      ),
    ).toContain("row-level security");
    await publish();
    expect((await everything()).said).not.toContain(SECRET);
  });

  it("is not told while the app is not public", async () => {
    got(await endPublicApp(owner, base, app), "ended");
    const told = got(
      await previewAppPublication(owner, ws.own, app, version),
      "ok",
    ).preview;
    expect(told.publicly).toBeNull();
    got(
      await publishBaseApp(newToken("owner"), base, app, { version }),
      "published",
    );
  });

  it("counts a field by what it is now", async () => {
    await open();
    const type = (is: string, format: string) =>
      admin(
        `UPDATE app.base_field_with_trash SET type = '${is}', number_format = ${format} WHERE id = '${field.amount}';`,
      );
    type("person", "NULL");
    try {
      const { opened, said } = await everything();
      expect(opened.pages[1]!.blocks.map(({ id }) => id)).toEqual([
        ...[block.text, block.all, block.form],
      ]);
      expect(said).not.toContain(field.amount);
    } finally {
      type("number", "'plain'");
    }
  });
});

describe("the end", () => {
  it("comes at once with the way back to those who are invited", async () => {
    expect(await isOpen()).toBe(true);
    got(await endPublicApp(owner, base, app), "ended");
    await expectNothing();
    expect((await openApp(guest, app))!.name).toBe("Weinprobe");
    expect(await getPublicAppState(owner, base, app)).toMatchObject({
      isPublic: false,
    });
    // Once more changes nothing.
    got(await endPublicApp(owner, base, app), "ended");
  });

  it("is for good with the app in the trash", async () => {
    await open();
    const known = Number(
      sql(`SELECT version FROM app.base_app WHERE id = '${app}'`),
    );
    const gone = got(await deleteBaseApp(owner, base, app, known), "deleted");
    await expectNothing();
    expect(rows()).toBe(0);
    got(await restoreBaseApp(owner, base, app, gone.app.version), "restored");
    await expectNothing();
    expect((await openApp(guest, app))!.name).toBe("Weinprobe");
  });

  it("is for good with the base in the trash", async () => {
    await open();
    const known = (await getBase(owner, base))!.version;
    const { place } = got(
      await deletePlace("base", owner, base, known),
      "deleted",
    );
    await expectNothing();
    expect(rows()).toBe(0);
    got(await restorePlace("base", owner, base, place.version), "restored");
    await expectNothing();
  });

  it("does not come with an archived base, where it can still be ended", async () => {
    await open();
    const archive = async (archived: boolean) => {
      const { version: known } = (await getBase(owner, base))!;
      got(
        await changeBase(owner, base, { version: known, archived }),
        "changed",
      );
    };
    await archive(true);
    expect(await isOpen()).toBe(true);
    got(await endPublicApp(owner, base, app), "ended");
    await expectNothing();
    expect(await makeAppPublic(owner, base, app, { token: "x" })).toEqual({
      status: "archived",
    });
    await archive(false);
  });

  it("does not come with a deleted workspace, only a rest", async () => {
    await open();
    admin(
      `INSERT INTO app.deleted_workspace (workspace_id) VALUES ('${ws.own}');`,
    );
    try {
      await expectNothing();
      expect(rows()).toBe(1);
    } finally {
      admin(
        `DELETE FROM app.deleted_workspace WHERE workspace_id = '${ws.own}';`,
      );
    }
    expect(await isOpen()).toBe(true);
  });
});

describe("the owner of the workspace", () => {
  const settings = async () =>
    got(await getPublicAppSettings(owner, ws.own), "ok");
  const allow = async (allowed: boolean, confirmed: number | null = null) =>
    allowPublicApps(owner, ws.own, {
      ...{ allowed, confirmed, version: (await settings()).version },
    });

  it("sees every public app, ends it, and nobody else does", async () => {
    expect(await settings()).toMatchObject({
      allowed: true,
      apps: [
        {
          ...{ id: app, name: "Weinprobe", address: app },
          base: { id: base, name: SECRET },
        },
      ],
    });
    for (const n of ["admin", "member", "guest", "outsider"] as const) {
      const who = actor(n);
      const denied = await getPublicAppSettings(who, ws.own);
      expect(denied.status, n).not.toBe("ok");
      expect(
        await allowPublicApps(who, ws.own, {
          ...{ allowed: false, version: 1, confirmed: null },
        }),
        n,
      ).toEqual(denied);
      expect(
        acting(
          n,
          `SELECT app.change_public_apps('${ws.own}', false, 1, NULL);`,
        ),
        n,
      ).toContain("only an owner");
    }
    const byToken = newToken("owner");
    expect((await getPublicAppSettings(byToken, ws.own)).status).toBe(
      "forbidden",
    );
  });

  it("lets all of them rest, and hears how many come back", async () => {
    expect(await allow(false)).toEqual({ status: "changed" });
    await expectNothing();
    expect(rows()).toBe(1);
    expect(await getPublicAppState(owner, base, app)).toEqual({
      ...{ status: "ok", isPublic: true, refused: "switched_off" },
      limits: { dailyEntries: 1000, addressEntries: 20, entriesToday: 0 },
      editLinks: { isOn: false, days: 14 },
    });
    expect(await allow(true)).toEqual({
      ...{ status: "confirmation_required", apps: 1 },
    });
    await expectNothing();
    expect(await allow(true, 1)).toEqual({ status: "changed" });
    expect(await isOpen()).toBe(true);
    expect(
      await allowPublicApps(owner, ws.own, {
        ...{ allowed: false, version: 0, confirmed: null },
      }),
    ).toMatchObject({ status: "version_conflict" });
  });

  it("allows no new one meanwhile", async () => {
    got(await endPublicApp(owner, base, app), "ended");
    expect(await allow(false)).toEqual({ status: "changed" });
    const refused = { status: "switched_off" };
    expect(await previewPublicApp(owner, base, app)).toEqual(refused);
    expect(await makeAppPublic(owner, base, app, { token: "x" })).toEqual(
      refused,
    );
    expect(
      acting(
        "owner",
        `INSERT INTO app.base_app_public (app_id, workspace_id, base_id, created_by) VALUES ('${app}', '${ws.own}', '${base}', '${ids.owner}');`,
      ),
    ).toContain("the workspace allows no public apps");
    expect(await allow(true)).toEqual({ status: "changed" });
  });
});

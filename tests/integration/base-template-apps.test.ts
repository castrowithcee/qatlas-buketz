import { randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  changeAppBotProtection,
  changeBaseApp,
  createBaseApp,
  deleteBaseApp,
  getBaseAppDraft,
  giveAppAccess,
  listBaseApps,
  makeAppPublic,
  openBaseApp,
  previewPublicApp,
  publishBaseApp,
  saveBaseAppDraft,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import { createBaseAutomation, listBaseAutomations } from "@/lib/automations";
import {
  changeBaseView,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  createBaseView,
  getBase,
  listBaseEntries,
  listBaseFieldOptions,
  listBaseFields,
  listBaseViews,
} from "@/lib/bases";
import { createBlockId } from "@/lib/pages/format/ids";
import { createApiTokenValue } from "@/lib/tokens/token";
import { got } from "./bases-papierkorb-daten";
import {
  actor,
  admin,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, filesScanned, waitFor } from "./stack";

// The apps of a base in its template over HTTP. The member manages the original, whose app is published, open to
// everybody and changed since, and which links to a base that the friend does not see. The operations that build the
// original and look at what was made run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const member = actor("member");
const ALL = { limit: 100, after: null };
const DAY = "2031-07-19";
const ADDRESS = `innendienst-${run}`;
const TEMPLATES = `/workspaces/${ws.own}/templates`;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

type Omitted = { kind: string; name: string };
type Saved = Doc & {
  apps: number;
  files: number;
  omitted: Omitted[];
};
type Details = Saved & { appOutline: { name: string; description: string }[] };
type Made = { id: string; omitted: Omitted[] };
type Who = Name | { token: string };

const save = (body: object, who: Who = "member") =>
  call(who, "POST", TEMPLATES, { name: "Vertrieb", ...body });
const saved = (more: object = {}) =>
  ok<Saved>(save({ baseId: sales, ...more }), 201);
const made = (template: string, more: object = {}, who: Who = "member") =>
  ok<Made>(
    call(who, "POST", `/templates/${template}/use`, { name: "Süd", ...more }),
    201,
  );
const read = (template: string, who: Who = "member") =>
  ok<Details>(call(who, "GET", `/templates/${template}`));
const named = (omitted: Omitted[]) =>
  omitted.map(({ kind, name }) => `${kind} ${name}`).sort();
const tokenWith = (bases: string) => {
  const value = createApiTokenValue();
  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, bases_level)
  VALUES ('${ids.member}', 'Vorlagen', '${value.hash}', '${value.displayPrefix}', '${bases}');`);
  return { token: value.token };
};

const newBase = async (name: string) =>
  got(await createBase(member, ws.own, { name }), "created").base.id;
async function newTable(base: string, name: string) {
  const { id } = got(
    await createBaseTable(member, base, { name }),
    "created",
  ).table;
  const fields = await listBaseFields(member, base, id, ALL);
  return { id, first: fields!.items[0]!.id };
}
const addField = async (
  table: string,
  input: Parameters<typeof createBaseField>[3],
) =>
  got(await createBaseField(member, sales, table, input), "created").field.id;
async function addView(table: string, name: string, options: object) {
  const input = { name, presentation: "table" as const, options };
  const { view } = got(
    await createBaseView(member, sales, table, input),
    "created",
  );
  const change = { version: view.version, shared: true };
  got(await changeBaseView(member, sales, table, view.id, change), "changed");
  return view.id;
}
const where = (fieldId: string, comparison: string, value: unknown) => ({
  conditions: [{ fieldId, comparison, values: [value] }],
});

/** The ids of everything in a base that an app names, by its name. */
async function idsOf(who: Actor, base: string) {
  const { tables } = (await getBase(who, base))!;
  const found: Record<string, string> = {};
  for (const { id, name } of tables) {
    found[name] = id;
    for (const field of (await listBaseFields(who, base, id, ALL))!.items) {
      found[`${name}.${field.name}`] = field.id;
      const options = await listBaseFieldOptions(who, base, id, field.id, ALL);
      for (const it of options!.items) found[it.name] = it.id;
    }
    for (const view of (await listBaseViews(who, base, id, ALL))!.items) {
      found[`${name}: ${view.name}`] = view.id;
    }
    const entries = got(await listBaseEntries(who, base, id, ALL), "ok");
    for (const entry of entries.items) found[`${entry.name}`] = entry.id;
  }
  const rules = got(await listBaseAutomations(who, base), "ok");
  for (const rule of rules.items) found[rule.action!.type] = rule.id;
  return found;
}
const appsOf = async (who: Actor, base: string) =>
  (await listBaseApps(who, base, ALL))!.items;
const draftOf = async (who: Actor, base: string, app: string) =>
  got(await getBaseAppDraft(who, base, app), "ok").draft;
/** By their type, in the order of the document. */
const blocksIn = ({ pages }: AppDocument, name: string) =>
  pages
    .find((page) => page.name === name)!
    .blocks.map((block) => ("text" in block ? block.text : block.type));

let sales = "";
let app = "";
let picture = "";
let grant = "";

/** Heute: a view, a form and a button that stay, and others about a person or a day. Aufträge: a list. */
function cellar(at: Record<string, string>, held?: string): AppDocument {
  const blocks = (...some: object[]) =>
    some.map((block, y) => ({
      ...{ id: createBlockId(), x: 0, y, w: 12, h: 1 },
      ...block,
    }));
  const open = { type: "view", viewId: at["Aufträge: Offene"]! };
  const form = { type: "form", tableId: at["Aufträge"]! };
  const name = { fieldId: at["Aufträge.Name"]! };
  return {
    version: 1,
    pages: [
      {
        ...{ id: createBlockId(), name: "Heute", symbol: "wine", kind: "free" },
        blocks: blocks(
          {
            ...{ ...open, editable: [at["Aufträge.Betrag"]] },
            filter: where(at["Aufträge.Betrag"]!, "gte", 5),
          },
          {
            ...{ ...form, title: "Erfassen" },
            fields: [name, { fieldId: at["Aufträge.Kunde"], label: "Für" }],
            presets: [
              { fieldId: at["Aufträge.Fällig"], computed: "today" },
              { fieldId: at["Aufträge.Status"], value: at["Offen"] },
            ],
          },
          {
            ...{ type: "button", label: "Nullen", ruleId: at["set_field"] },
            entryId: at["Dach"],
          },
          {
            ...open,
            filter: where(at["Aufträge.Zuständig"]!, "eq", ids.colleague),
          },
          {
            ...{ ...form, fields: [name] },
            presets: [{ fieldId: at["Aufträge.Fällig"], value: DAY }],
          },
          { type: "view", viewId: at["Aufträge: Einer Person"] },
          {
            ...{ type: "text", text: "Intern" },
            ...(held && { visibleTo: [held] }),
          },
        ),
      },
      {
        ...{ id: createBlockId(), name: "Liste", kind: "list" },
        tableId: at["Aufträge"]!,
        blocks: blocks(
          { type: "field", fieldId: at["Aufträge.Status"], editable: true },
          { type: "linked", fieldId: at["Aufträge.Kunde"] },
          { type: "linked", fieldId: at["Aufträge.Ware"] },
        ),
      },
    ],
    ...(picture && {
      signIn: {
        ...{ layout: "left", showsSymbol: true, heading: "Willkommen" },
        background: { kind: "file", fileId: picture },
      },
    }),
  } as AppDocument;
}

beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  // What a token may do never changes, so others with their values take their place.
  admin(`DELETE FROM app.api_token WHERE user_id IN ('${ids.member}', '${ids.friend}');
INSERT INTO app.api_token (user_id, name, token_hash, prefix, can_automate) VALUES
  ('${ids.member}', 'privat', '${tokens.member.hash}', '${tokens.member.displayPrefix}', true),
  ('${ids.friend}', 'privat', '${tokens.friend.hash}', '${tokens.friend.displayPrefix}', true);`);
  const stock = await newBase("Lager Nord");
  const articles = await newTable(stock, "Artikel");

  sales = await newBase("Vertrieb");
  // Only somebody who sees the base can stand in a filter.
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${sales}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_viewer")});`);
  const customers = await newTable(sales, "Kunden");
  const orders = await newTable(sales, "Aufträge");
  const total = await addField(orders.id, { name: "Betrag", type: "number" });
  const status = await addField(orders.id, {
    ...{ name: "Status", type: "single_select" },
  });
  const open = got(
    await createBaseFieldOption(member, sales, orders.id, status, {
      ...{ name: "Offen", color: "blue" },
    }),
    "created",
  ).option.id;
  await addField(orders.id, { name: "Fällig", type: "date" });
  const person = await addField(orders.id, {
    ...{ name: "Zuständig", type: "person" },
  });
  await addField(orders.id, {
    ...{ name: "Kunde", type: "link" },
    link: { kind: "entry", tableId: customers.id, multiple: false },
  });
  await addField(orders.id, {
    ...{ name: "Ware", type: "link" },
    link: { kind: "entry", tableId: articles.id, multiple: true },
  });
  const button = await addField(orders.id, {
    ...{ name: "Knopf", type: "button", label: "Nullen" },
  });
  await addView(orders.id, "Offene", { filter: where(status, "eq", open) });
  await addView(orders.id, "Einer Person", {
    filter: where(person, "eq", ids.colleague),
  });
  got(
    await createBaseAutomation(member, sales, {
      trigger: {
        ...{ type: "entry.button_pressed", tableId: orders.id },
        fieldId: button,
      },
      action: { type: "set_field", fieldId: total, value: 0 },
    }),
    "created",
  );
  got(
    await createBaseEntry(member, sales, orders.id, {
      values: { [orders.first]: "Dach", [total]: 100, [status]: open },
    }),
    "created",
  );

  const at = await idsOf(member, sales);
  const first = got(
    await createBaseApp(member, sales, {
      ...{ name: "Innendienst", description: "Für das Büro" },
      ...{ icon: "wine", color: "#7a1f3d", document: cellar(at) },
    }),
    "created",
  ).app;
  app = first.id;
  got(await publishBaseApp(member, sales, app, { version: 1 }), "published");
  got(
    await changeBaseApp(member, sales, app, { version: 1, address: ADDRESS }),
    "changed",
  );
  grant = got(
    await giveAppAccess(member, sales, app, {
      ...{ holder: { accountId: ids.friend }, level: "view" },
    }),
    "granted",
  ).grant.id;
  got(
    await changeAppBotProtection(member, sales, app, {
      ...{ protection: "workspace", alwaysAtSignIn: true },
    }),
    "changed",
  );
  const { token } = got(
    await previewPublicApp(member, sales, app),
    "ok",
  ).preview;
  got(await makeAppPublic(member, sales, app, { token }), "public");

  // Only in the draft: the picture and the block that is held back.
  const answer = await fetch(
    new URL(`/api/v1/bases/${sales}/files?name=Keller.png`, baseUrl),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.member.token}`,
        "Idempotency-Key": randomUUID(),
      },
      body: new Uint8Array(PNG),
    },
  );
  expect(answer.status).toBe(201);
  picture = ((await answer.json()) as Doc).id;
  await filesScanned(ws.own);
  got(
    await saveBaseAppDraft(member, sales, app, {
      ...{ version: 1, document: cellar(at, grant) },
    }),
    "saved",
  );
  got(await createBaseApp(member, sales, { name: "Leer" }), "created");
  const old = got(
    await createBaseApp(member, sales, { name: "Verworfen" }),
    "created",
  ).app;
  got(await deleteBaseApp(member, sales, old.id, 1), "deleted");
}, 240_000);
beforeEach(() => {
  sql(
    `DELETE FROM app.rate_limit_counter WHERE split_part(key, ':', 2) IN
  (SELECT id::text FROM app.api_token WHERE user_id = ANY ('{${Object.values(ids).join(",")}}'))`,
  );
});
afterEach(() => {
  admin(`DELETE FROM app.template WHERE workspace_id = '${ws.own}';`);
});
afterAll(() => {
  tearDown();
  vi.unstubAllEnvs();
});

/** What stands in the template without what an app cannot take along. */
const LOST = [
  "app_block Innendienst: Heute: form",
  "app_block Innendienst: Heute: view",
  "app_block Innendienst: Heute: view",
  "view Aufträge: Einer Person",
];
const BUTTON = "app_block Innendienst: Heute: button";

describe("a template of a base with apps", () => {
  it("holds their drafts, but nobody, no day and nothing of where they were used", async () => {
    const template = await saved();
    expect(template).toMatchObject({ apps: 2, files: 1 });
    expect(named(template.omitted)).toEqual([BUTTON, ...LOST]);
    const held = sql(
      `SELECT string_agg(title || details::text || content::text, ' ') FROM app.template_part WHERE template_id = '${template.id}'`,
    );
    for (const gone of [
      ...[ids.colleague, ids.friend, ids.member, DAY, ADDRESS, grant],
      ...[sales, app, picture, "Dach", "Verworfen"],
      ...Object.values(await idsOf(member, sales)),
    ]) {
      expect(held, gone).not.toContain(gone);
    }
    expect(held).toContain("Willkommen");

    const seen = await read(template.id, "friend");
    expect(seen).toMatchObject({
      apps: 2,
      appOutline: [
        { name: "Innendienst", description: "Für das Büro" },
        { name: "Leer", description: "" },
      ],
    });
  });

  it("makes them drafts over the new base, which nobody has published", async () => {
    const { id: template } = await saved();
    const { id, omitted } = await made(template);
    expect(omitted).toEqual([]);
    const [copy, empty] = await appsOf(member, id);
    expect(copy).toMatchObject({
      ...{ name: "Innendienst", description: "Für das Büro" },
      ...{ icon: "wine", color: "#7a1f3d", address: null, publishedAt: null },
      management: { published: null, draftVersion: 1 },
    });
    expect(copy!.id).not.toBe(app);
    expect(empty).toMatchObject({ name: "Leer", publishedAt: null });

    const { document, gaps } = await draftOf(member, id, copy!.id);
    expect(gaps).toEqual([]);
    const at = await idsOf(member, id);
    const [today, list] = document.pages;
    const [view, form, text] = today!.blocks;
    expect(today).toMatchObject({ name: "Heute", symbol: "wine" });
    expect(today!.blocks).toHaveLength(3);
    expect(view).toMatchObject({
      ...{ type: "view", viewId: at["Aufträge: Offene"] },
      editable: [at["Aufträge.Betrag"]],
      filter: where(at["Aufträge.Betrag"]!, "gte", 5),
    });
    expect(form).toMatchObject({
      ...{ type: "form", tableId: at["Aufträge"], title: "Erfassen" },
      fields: [
        { fieldId: at["Aufträge.Name"] },
        { fieldId: at["Aufträge.Kunde"], label: "Für" },
      ],
      presets: [
        { fieldId: at["Aufträge.Fällig"], computed: "today" },
        { fieldId: at["Aufträge.Status"], value: at["Offen"] },
      ],
    });
    // Only some of those with access saw it.
    expect(text).toMatchObject({ text: "Intern", visibleTo: [] });
    expect(list).toMatchObject({
      ...{ kind: "list", tableId: at["Aufträge"] },
      blocks: [
        { type: "field", fieldId: at["Aufträge.Status"], editable: true },
        { type: "linked", fieldId: at["Aufträge.Kunde"] },
        { type: "linked", fieldId: at["Aufträge.Ware"] },
      ],
    });
    const background = document.signIn!.background as { fileId: string };
    expect(background.fileId).not.toBe(picture);
    expect(
      sql(
        `SELECT base_id || ' ' || name FROM app.file WHERE id = '${background.fileId}'`,
      ),
    ).toBe(`${id} Keller.png`);

    const rows = (table: string) =>
      sql(`SELECT count(*) FROM app.${table} WHERE base_id = '${id}'`);
    for (const table of [
      ...["base_app_version", "base_app_access", "base_app_public"],
      "base_app_bot_protection",
    ]) {
      expect(rows(table), table).toBe("0");
    }
    const published = got(
      await publishBaseApp(member, id, copy!.id, { version: 1 }),
      "published",
    );
    expect(published.gaps).toEqual([]);
    const shown = (await openBaseApp(member, id, copy!.id))!;
    expect(blocksIn(shown.app, "Heute")).toEqual(["view", "form", "Intern"]);
  }, 120_000);

  it("lets a button lead to its entry and rule as far as the entries come along", async () => {
    const template = await saved({ withEntries: true });
    expect(named(template.omitted)).toEqual(LOST);
    const { id, omitted } = await made(template.id);
    expect(omitted).toEqual([]);
    const [copy] = await appsOf(member, id);
    const { document, gaps } = await draftOf(member, id, copy!.id);
    expect(gaps).toEqual([]);
    const at = await idsOf(member, id);
    expect(document.pages[0]!.blocks[2]).toMatchObject({
      ...{ type: "button", label: "Nullen" },
      ...{ ruleId: at["set_field"], entryId: at["Dach"] },
    });
  }, 120_000);

  it("leaves out what needs a base that whoever makes it may not change", async () => {
    const { id: template } = await saved();
    const { id, omitted } = await made(template, {}, "friend");
    expect(named(omitted)).toEqual([
      "app_block Innendienst: Liste: linked",
      "field_as_text Aufträge: Ware",
    ]);
    const friend = actor("friend");
    const [copy] = await appsOf(friend, id);
    const { document, gaps } = await draftOf(friend, id, copy!.id);
    expect(gaps).toEqual([]);
    expect(blocksIn(document, "Liste")).toEqual(["field", "linked"]);
  }, 120_000);

  it("goes into the personal area and from there into a template", async () => {
    const { id: template } = await saved();
    const { id } = await made(template, { personal: true });
    expect(await appsOf(member, id)).toHaveLength(2);
    const again = await ok<Saved>(save({ baseId: id }), 201);
    expect(again.apps).toBe(2);
  }, 120_000);

  it("tells a token of them only with the level that it takes in the base", async () => {
    const { id } = await saved();
    expect(await read(id, tokenWith("read"))).toMatchObject({
      ...{ apps: 0, appOutline: [] },
    });
    expect(await read(id, tokenWith("manage"))).toMatchObject({ apps: 2 });
  });

  it("is in the export of the workspace with them", async () => {
    await saved();
    const { templates } = await ok<{
      templates: { apps: { title: string; document: AppDocument }[] }[];
    }>(
      // Again while other exports of the stack take the places.
      waitFor(
        () => call("friend", "GET", `/workspaces/${ws.own}/export`),
        (answer) => answer.status !== 429 && answer.status !== 503,
        60_000,
        500,
      ),
    );
    const { apps } = templates[0]!;
    expect(apps.map(({ title }) => title)).toEqual(["Innendienst", "Leer"]);
    expect(blocksIn(apps[0]!.document, "Heute")).toEqual([
      ...["view", "form", "Intern"],
    ]);
  }, 120_000);

  it("has at most so many", async () => {
    const base = await newBase("Voll");
    admin(`INSERT INTO app.base_app (id, workspace_id, base_id, name, position)
  SELECT gen_random_uuid(), '${ws.own}', '${base}', 'App ' || n, n FROM generate_series(1, 101) n;`);
    const answer = await save({ baseId: base });
    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain("100 apps");
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { appFormEndpoints } from "@/lib/api/endpoints/app-forms";
import {
  createBaseApp,
  endAppAccess,
  getAppButtonRun,
  getAppEditorDraft,
  getAppEditorOptions,
  getAppOrigin,
  giveAppAccess,
  listAppFormChoices,
  openApp,
  openAppAs,
  pressAppButton,
  previewAppPublication,
  publishBaseApp,
  saveBaseAppDraft,
  sendAppForm,
  type AppLevel,
  type OpenAppBlock,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import {
  createBaseAutomation,
  listBaseAutomationRuns,
} from "@/lib/automations";
import {
  createBase,
  createBaseEntry,
  createBaseFieldOption,
  deleteBaseEntry,
  getBaseEntry,
  restoreBaseEntry,
} from "@/lib/bases";
import { createBlockId } from "@/lib/pages/format/ids";
import { createApiTokenValue } from "@/lib/tokens/token";
import { got, type Table } from "./bases-papierkorb-daten";
import { addEntry, addField, newTable } from "./bases-persoenlich-daten";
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
import { psqlConnection, psqlSession, waitFor } from "./stack";

// Forms and buttons of an app. The operations run against the runtime role through psql-db.ts. The guest and the friend
// may edit in the app, the colleague may only read, the admin edits the base, the owner manages it, and the member has
// nothing. A list shows everybody the orders that are for them.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
const guest = actor("guest");
const friend = actor("friend");
const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };
/** Where a day begins fourteen hours before the one in London, so that it often is another one. */
const ZONE = "Pacific/Kiritimati";
const SECRET = `Vorgabe${run}`;

let base: string;
let orders: Table;
let wines: Table;
let cellars: Table;
const field = {} as Record<
  | "count"
  | "double"
  | "who"
  | "wine"
  | "cellar"
  | "page"
  | "file"
  | "day"
  | "state"
  | "hint"
  | "usual"
  | "note"
  | "seen"
  | "button"
  | "idle"
  | "bestOf",
  string
>;
const option = {} as Record<"open" | "old", string>;
const wine = {} as Record<"riesling" | "silvaner" | "gone", string>;
const cellar = {} as Record<"north" | "south", string>;
const order = {} as Record<"mine" | "theirs", string>;
const rule = {} as Record<"press" | "added", string>;
let app: string;
let version = 1;
const access = {} as Record<Name, { id: string; version: number }>;

const page = { free: createBlockId(), list: createBlockId() };
const block = {
  form: createBlockId(),
  hidden: createBlockId(),
  text: createBlockId(),
  button: createBlockId(),
  hiddenButton: createBlockId(),
  pageButton: createBlockId(),
  hiddenPageButton: createBlockId(),
};
const frame = (id: string, y: number) => ({ id, x: 0, y, w: 12, h: 1 });

/** The entry that the button of the free page acts on. The guest sees it nowhere in the app. */
function store(
  fields: object[] = [],
  entryId: string | undefined = order.theirs,
): AppDocument {
  return {
    version: 1,
    pages: [
      {
        ...{ id: page.free, name: "Heute", kind: "free" },
        blocks: [
          {
            ...{ ...frame(block.form, 0), type: "form", tableId: orders.id },
            ...{ title: "Neue Bestellung", thanks: "Eingetragen." },
            fields: [
              { fieldId: orders.name, label: "Titel", required: true },
              { fieldId: field.count },
              { fieldId: field.who },
              { fieldId: field.wine },
              { fieldId: field.cellar },
              ...fields,
            ],
            presets: [
              { fieldId: field.day, computed: "today" },
              { fieldId: field.state, value: option.open },
              { fieldId: field.hint, value: SECRET },
            ],
          },
          {
            ...{ ...frame(block.hidden, 1), type: "form", visibleTo: [] },
            ...{ tableId: orders.id, fields: [{ fieldId: orders.name }] },
          },
          { ...frame(block.text, 2), type: "text", text: "Hinweis" },
          {
            ...{ ...frame(block.pageButton, 3), type: "button" },
            ...{ ruleId: rule.press, label: "Inventur", entryId },
          },
          {
            ...{ ...frame(block.hiddenPageButton, 4), type: "button" },
            ...{ ruleId: rule.press, label: "Verborgen", visibleTo: [] },
            entryId: order.theirs,
          },
        ],
      },
      {
        ...{ id: page.list, name: "Meine Bestellungen", kind: "list" },
        ...{ tableId: orders.id, own: [field.who] },
        blocks: [
          {
            ...{ ...frame(block.button, 0), type: "button" },
            ...{ ruleId: rule.press, label: "Anstoßen" },
          },
          {
            ...{ ...frame(block.hiddenButton, 1), type: "button" },
            ...{ ruleId: rule.press, label: "Verborgen", visibleTo: [] },
          },
        ],
      },
    ],
  } as unknown as AppDocument;
}

const at = (blockId: string = block.form, pageId = page.free) => ({
  appId: app,
  pageId,
  blockId,
});
const send = (
  who: Actor,
  values: Record<string, unknown>,
  place: ReturnType<typeof at> = at(),
) => sendAppForm(who, place, values);
const choices = async (who: Actor, fieldId = field.wine, q?: string) =>
  got(await listAppFormChoices(who, at(), fieldId, { q }), "ok").choices.map(
    ({ name }) => name,
  );
type Stored = {
  id: string;
  doc: Record<string, unknown>;
  by: string;
  links: string[] | null;
};
/** The one of this name, for the form tells nothing of it. */
const stored = (title: string): Stored | null =>
  JSON.parse(
    sql(`SELECT COALESCE((SELECT json_build_object('id', e.id, 'doc', e.doc, 'by', e.created_by, 'links',
  (SELECT json_agg(l.target_entry_id ORDER BY l.position) FROM app.base_entry_link l WHERE l.entry_id = e.id))
  FROM app.base_entry e WHERE e.table_id = '${orders.id}' AND e.doc ->> '${orders.name}' = '${title}'), 'null')`),
  );
const count = () =>
  Number(
    sql(
      `SELECT count(*) FROM app.base_entry_with_trash WHERE table_id = '${orders.id}'`,
    ),
  );
/** Sends a form that is taken, and gives back what became of it. */
async function sent(who: Actor, title: string, values = {}) {
  expect(await send(who, { [orders.name]: title, ...values })).toEqual({
    status: "sent",
  });
  return stored(title)!;
}
async function publish(document: AppDocument) {
  got(await saveBaseAppDraft(owner, base, app, { version, document }), "saved");
  got(
    await publishBaseApp(owner, base, app, { version: version + 1 }),
    "published",
  );
  version += 1;
}
const give = async (n: Name, level: AppLevel) => {
  access[n] = got(
    await giveAppAccess(owner, base, app, {
      ...{ holder: { accountId: ids[n] }, level },
    }),
    "granted",
  ).grant;
};
const take = async (n: Name) =>
  got(
    await endAppAccess(owner, base, app, access[n].id, access[n].version),
    "ended",
  );
const formOf = async (who: Actor, blockId = block.form) =>
  (await openApp(who, app))!.pages
    .flatMap(({ blocks }) => blocks)
    .find(({ id }) => id === blockId) as Extract<
    OpenAppBlock,
    { type: "form" }
  >;
const newToken = (columns: string, values: string): Actor => {
  const token = createApiTokenValue();
  const tokenId = sql(
    `INSERT INTO app.api_token (user_id, name, token_hash, prefix, ${columns}) VALUES ('${ids.guest}', 't', '${token.hash}', '${token.displayPrefix}', ${values}) RETURNING id`,
  );
  return { ...guest, tokenId };
};
const readOnly = () => newToken("read_only", "true");
const inPlaces = () =>
  newToken("workspace_ids, project_ids", `'{}', ARRAY['${base}']::uuid[]`);
/** While the table demands a field that no form asks for. */
async function demanding(look: () => Promise<void>) {
  const set = (required: boolean) =>
    admin(
      `UPDATE app.base_field_with_trash SET required = ${required} WHERE id = '${field.note}';`,
    );
  set(true);
  try {
    await look();
  } finally {
    set(false);
  }
}

beforeAll(async () => {
  // Of the operations that run here. The app has its own.
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  base = got(await createBase(owner, ws.own, { name: "Lager" }), "created").base
    .id;
  admin(`UPDATE app.base SET time_zone = '${ZONE}' WHERE id = '${base}';
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_editor")});`);
  const elsewhere = got(
    await createBase(owner, ws.own, { name: "Anderswo" }),
    "created",
  ).base.id;
  wines = await newTable(owner, base, "Weine");
  cellars = await newTable(owner, base, "Keller");
  orders = await newTable(owner, base, "Bestellungen");
  const bottles = await newTable(owner, elsewhere, "Flaschen");
  const add = async (
    key: keyof typeof field,
    input: Omit<Parameters<typeof addField>[2], "name">,
  ) => {
    const made = await addField(owner, orders, {
      ...{ name: `Feld ${key}`, ...input },
    });
    field[key] = made.id;
    return made;
  };
  await add("count", {
    type: "number",
    format: { kind: "currency", currency: "EUR" },
    defaultValue: 6,
  });
  await add("double", {
    type: "formula",
    formula: { stored: `{#${field.count}} * 2` },
  });
  await add("who", { type: "person" });
  await add("wine", {
    type: "link",
    link: { kind: "entry", tableId: wines.id, multiple: true },
  });
  await add("cellar", {
    type: "link",
    link: {
      ...{ kind: "entry", tableId: cellars.id, multiple: false },
      otherSide: { name: "Bestellung", multiple: false },
    },
  });
  await add("bestOf", {
    type: "link",
    link: { kind: "entry", tableId: bottles.id, multiple: true },
  });
  await add("page", { type: "link", link: { kind: "page", multiple: true } });
  await add("file", { type: "file" });
  await add("day", { type: "date" });
  await add("state", { type: "single_select" });
  await add("hint", { type: "text" });
  await add("usual", { type: "text", defaultValue: "Aus der Tabelle" });
  await add("note", { type: "text" });
  await add("seen", { type: "text" });
  await add("button", { type: "button", label: "Los" });
  await add("idle", { type: "button", label: "Ohne Regel" });
  for (const name of ["open", "old"] as const) {
    option[name] = got(
      await createBaseFieldOption(owner, base, orders.id, field.state, {
        ...{ name: `Stand ${name}`, color: "red" },
      }),
      "created",
    ).option.id;
  }
  const named = (table: Table, name: string) =>
    addEntry(owner, table, { [table.name]: name });
  wine.riesling = await named(wines, "Riesling");
  wine.silvaner = await named(wines, "Silvaner");
  wine.gone = await named(wines, "Rieslaner");
  got(await deleteBaseEntry(owner, base, wines.id, wine.gone, 1), "deleted");
  cellar.north = await named(cellars, "Nord");
  cellar.south = await named(cellars, "Süd");
  await named(bottles, "Fremde Flasche");
  const addOrder = (name: string, who: string) =>
    addEntry(owner, orders, { [orders.name]: name, [field.who]: who });
  order.mine = await addOrder("Für den Gast", ids.guest);
  order.theirs = await addOrder("Für den Freund", ids.friend);
  const addRule = async (
    trigger: Parameters<typeof createBaseAutomation>[2]["trigger"],
    fieldId: string,
  ) =>
    got(
      await createBaseAutomation(owner, base, {
        ...{ trigger, action: { type: "set_field", fieldId, value: "Regel" } },
      }),
      "created",
    ).automation.id;
  rule.press = await addRule(
    {
      type: "entry.button_pressed",
      ...{ tableId: orders.id, fieldId: field.button },
    },
    field.note,
  );
  rule.added = await addRule(
    { type: "entry.created", tableId: orders.id },
    field.seen,
  );
  app = got(
    await createBaseApp(owner, base, { name: "Lager", document: store() }),
    "created",
  ).app.id;
  got(await publishBaseApp(owner, base, app, { version }), "published");
  await give("guest", "edit");
  await give("friend", "edit");
  await give("colleague", "view");
}, 120_000);
afterAll(tearDown);

describe("an open form", () => {
  it("tells what its fields take and nothing of what it writes besides", async () => {
    const form = await formOf(guest);
    expect(form).toEqual({
      ...{ ...frame(block.form, 0), type: "form" },
      ...{ title: "Neue Bestellung", thanks: "Eingetragen." },
      fields: [
        {
          ...{ fieldId: orders.name, name: "Titel", type: "text" },
          required: true,
        },
        {
          ...{ fieldId: field.count, name: "Feld count", type: "number" },
          format: { kind: "currency", currency: "EUR" },
        },
        { fieldId: field.who, name: "Feld who", type: "person" },
        {
          ...{ fieldId: field.wine, name: "Feld wine", type: "link" },
          multiple: true,
        },
        {
          ...{ fieldId: field.cellar, name: "Feld cellar", type: "link" },
          multiple: false,
        },
      ],
    });
    const opened = JSON.stringify([
      await openApp(guest, app),
      await openApp(actor("colleague"), app),
      await openAppAs(owner, app, ids.guest),
    ]);
    for (const secret of [
      ...[SECRET, "Aus der Tabelle", "today", "Verborgen"],
      ...[field.day, field.state, field.hint, field.usual, option.open],
      ...[orders.id, wines.id, rule.press, field.button, "Riesling"],
      ...[order.theirs, "Für den Freund", "entryId"],
    ]) {
      expect(opened, secret).not.toContain(secret);
    }
    expect(await formOf(guest, block.hidden)).toBeUndefined();
  });

  it("looks in the draft as it does once it is published", async () => {
    const drawn = (await getAppEditorDraft(owner, ws.own, app))!;
    const shown = (await openApp(owner, app))!;
    expect(drawn.pages[0]!.blocks).toEqual(shown.pages[0]!.blocks);
    expect(drawn.gaps).toEqual([]);
  });

  it("offers the choices of a select, and leaves out what it cannot take", async () => {
    admin(
      `UPDATE app.base_field_option SET active = false WHERE id = '${option.old}';`,
    );
    const document = store();
    const form = document.pages[0]!.blocks[0] as unknown as {
      fields: object[];
      presets: { fieldId: string }[];
    };
    form.presets = form.presets.filter(
      ({ fieldId }) => fieldId !== field.state,
    );
    form.fields.push({ fieldId: field.state });
    await publish(document);
    try {
      expect((await formOf(guest)).fields.at(-1)).toEqual({
        ...{ fieldId: field.state, name: "Feld state", type: "single_select" },
        options: [{ id: option.open, name: "Stand open", color: "red" }],
      });
      expect(
        await send(guest, { [orders.name]: "a", [field.state]: option.old }),
      ).toMatchObject({ status: "invalid_value", fieldId: field.state });
    } finally {
      await publish(store());
    }
    for (const fieldId of [
      ...[field.file, field.page, field.bestOf, field.button, field.double],
    ]) {
      const refused = await saveBaseAppDraft(owner, base, app, {
        ...{ version, document: store([{ fieldId }]) },
      });
      expect(got(refused, "invalid_bindings").gaps).toEqual([
        {
          ...{ pageId: page.free, blockId: block.form, part: "field" },
          ...{ id: fieldId, reason: "unfit" },
        },
      ]);
    }
  });
});

describe("whoever may edit in the app", () => {
  it("adds an entry with the fixed values and the defaults of the table", async () => {
    const today = () =>
      new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE }).format();
    const before = today();
    const entry = await sent(guest, "Erste", {
      ...{ [field.who]: ids.guest, [field.cellar]: [cellar.north] },
      [field.wine]: [wine.silvaner, wine.riesling],
    });
    expect(entry).toMatchObject({
      by: ids.guest,
      doc: {
        ...{ [field.who]: ids.guest, [field.count]: 6 },
        ...{ [field.state]: option.open, [field.hint]: SECRET },
        [field.usual]: "Aus der Tabelle",
        // Calculated in the same moment.
        [field.double]: 12,
      },
    });
    expect([before, today()]).toContain(entry.doc[field.day]);
    expect(entry.links!.toSorted()).toEqual(
      [wine.silvaner, wine.riesling, cellar.north].toSorted(),
    );
    // As the base tells it, with the other side of the link.
    const { values } = (await getBaseEntry(owner, base, orders.id, entry.id))!;
    expect(values[field.wine]).toEqual([wine.silvaner, wine.riesling]);
    expect(
      sql(
        `SELECT version || ' ' || updated_by FROM app.base_entry WHERE id = '${cellar.north}'`,
      ),
    ).toBe(`2 ${ids.guest}`);
    // null stays empty in place of the default.
    const empty = await sent(guest, "Leer", { [field.count]: null });
    expect(empty.doc).not.toHaveProperty(field.count);
    expect(empty.doc).not.toHaveProperty(field.who);
  });

  it("is noticed by rules, history, followers and search like in the base", async () => {
    const seq = sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    );
    const title = `Fagott${run}`;
    const { id } = await sent(guest, title);
    expect(
      sql(`SELECT l.created_by || ' ' || c.kind FROM app.base_history_change c
  JOIN app.base_history_line l ON l.id = c.line_id WHERE c.entry_id = '${id}' AND c.kind = 'created'`),
    ).toBe(`${ids.guest} created`);
    expect(
      sql(`SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${seq}
 AND object_type = 'base_entry' AND object_id = '${id}' AND project_id = '${base}'`),
    ).not.toBe("0");
    const seen = await waitFor(
      async () => stored(title)!.doc[field.seen],
      (value) => value === "Regel",
      30_000,
      200,
    );
    expect(seen).toBe("Regel");
    const query = new URLSearchParams({ workspace: ws.own, q: title });
    const found = await waitFor(
      async () =>
        (
          await ok<{ data: { id: string }[] }>(
            call("owner", "GET", `/search?${query}`),
          )
        ).data.map((hit) => hit.id),
      (hits) => hits.includes(id),
      30_000,
      500,
    );
    expect(found).toContain(id);
  });

  it("hears the same of a fixed value, another field and one that never was", async () => {
    const before = count();
    for (const fieldId of [
      ...[field.hint, field.day, field.state, field.usual, field.note],
      ...[field.double, field.file, wines.name, randomUUID(), "__proto__"],
    ]) {
      expect(
        await send(guest, { [orders.name]: "Fremd", [fieldId]: "x" }),
      ).toEqual({
        ...{ status: "invalid_value", fieldId },
        message: "Not a field of this form.",
      });
    }
    expect(count()).toBe(before);
  });

  it("fills in what form and table require, and names itself alone", async () => {
    const before = count();
    for (const values of [{}, { [orders.name]: null }, { [orders.name]: " " }])
      expect(await send(guest, values)).toMatchObject({
        ...{ status: "invalid_value", fieldId: orders.name },
      });
    const refused = [];
    for (const n of ["friend", "owner", "outsider"] as const) {
      refused.push(
        await send(guest, { [orders.name]: "a", [field.who]: ids[n] }),
      );
    }
    refused.push(
      await send(guest, { [orders.name]: "a", [field.who]: randomUUID() }),
    );
    expect(new Set(refused.map((it) => JSON.stringify(it))).size).toBe(1);
    expect(refused[0]).toMatchObject({ fieldId: field.who });
    expect(count()).toBe(before);
  });
});

describe("everybody else", () => {
  it("adds nothing, and hears no more than that there is nothing", async () => {
    const before = count();
    const values = { [orders.name]: "Nie" };
    // Whoever only reads, and who edits or manages the base, has no grant to edit.
    for (const n of ["colleague", "admin", "owner"] as const) {
      expect(await send(actor(n), values), n).toEqual(FORBIDDEN);
      expect(
        await listAppFormChoices(actor(n), at(), field.wine, {}),
        n,
      ).toEqual(FORBIDDEN);
      expect((await openApp(actor(n), app))!.canEdit, n).toBe(false);
      expect((await formOf(actor(n))).fields, n).toHaveLength(5);
    }
    for (const n of ["member", "outsider", "instance"] as const) {
      expect(await send(actor(n), values), n).toEqual(NOT_FOUND);
      expect(
        await listAppFormChoices(actor(n), at(), field.wine, {}),
        n,
      ).toEqual(NOT_FOUND);
    }
    for (const place of [
      ...[at(block.hidden), at(block.text), at(createBlockId())],
      ...[at(block.form, page.list), at(block.button, page.list)],
      { ...at(), appId: randomUUID() },
      { ...at(), appId: "keine" },
    ]) {
      expect(await send(guest, values, place)).toEqual(NOT_FOUND);
      expect(await send(actor("colleague"), values, place)).toEqual(NOT_FOUND);
      expect(await listAppFormChoices(guest, place, field.wine, {})).toEqual(
        NOT_FOUND,
      );
    }
    expect(await send(readOnly(), values)).toEqual(FORBIDDEN);
    expect(await send(inPlaces(), values)).toEqual(NOT_FOUND);
    // Not even whoever sees the app with the eyes of the guest.
    expect(
      acting(
        "owner",
        `SELECT 'opened ' || (app.open_app_as('${app}', '${ids.guest}') ->> 'name');
SELECT app.send_app_form('${app}', '${page.free}', '${block.form}', gen_random_uuid(), '{}', '{}');`,
      ),
    ).not.toContain("changes");
    expect(count()).toBe(before);
  });

  it("cannot call what decides on no access, nor write what the form does not", () => {
    expect(
      sql(`SELECT COALESCE(string_agg(p.proname, ','), '') FROM pg_proc p
 WHERE p.pronamespace = 'app'::regnamespace AND has_function_privilege('buketz_app', p.oid, 'EXECUTE')
   AND (p.proname IN ('app_block', 'app_form', 'hold_form', 'hold_form_of_app', 'create_entries', 'link_entries_within',
                      'press_rule', 'app_button_rule', 'app_page_button')
     OR p.proargtypes::oid[] && ARRAY['app.app_form'::regtype::oid, 'app.base_reach'::regtype::oid])`),
    ).toBe("");
    const written = (values: object, links = {}) =>
      acting(
        "guest",
        `SELECT app.send_app_form('${app}', '${page.free}', '${block.form}', gen_random_uuid(), '${JSON.stringify(values)}', '${JSON.stringify(links)}');`,
      );
    for (const values of [
      { [field.note]: "x" },
      { [field.usual]: "x" },
      { [field.who]: ids.friend },
    ]) {
      expect(written(values)).toContain("not a value that the form writes");
    }
    for (const links of [
      { [field.wine]: [order.mine] },
      { [field.bestOf]: [wine.riesling] },
    ]) {
      expect(written({}, links)).toMatch(/"refused": "link"/);
    }
  });
});

describe("a field that the table demands later", () => {
  it("closes the form, and who manages the base sees why", async () => {
    const before = count();
    await demanding(async () => {
      expect(await formOf(guest)).toMatchObject({ closed: true });
      expect(await send(guest, { [orders.name]: "Später" })).toEqual({
        status: "unavailable",
      });
      const gap = {
        ...{ pageId: page.free, blockId: block.form, part: "required" },
        ...{ id: field.note, reason: "missing" },
      };
      const drawn = (await getAppEditorDraft(owner, ws.own, app))!;
      expect(drawn.gaps).toContainEqual(gap);
      expect(drawn.pages[0]!.blocks[0]).toEqual(await formOf(guest));
      expect((await getAppOrigin(owner, app))!.published!.gaps).toContainEqual(
        gap,
      );
      expect((await getAppOrigin(actor("admin"), app))!.published).toBeNull();
      expect(count()).toBe(before);
      // It may be stored and published like that, and asks for the field once somebody adds it.
      await publish(store([{ fieldId: field.note }]));
      const form = await formOf(guest);
      expect(form).not.toHaveProperty("closed");
      expect(form.fields.at(-1)).toMatchObject({ required: true });
      expect(await send(guest, { [orders.name]: "a" })).toMatchObject({
        ...{ status: "invalid_value", fieldId: field.note },
      });
      await sent(guest, "Mit Pflicht", { [field.note]: "da" });
    });
    await publish(store());
    expect(await formOf(guest)).not.toHaveProperty("closed");
  });
});

describe("a link", () => {
  it("offers the names of the other table alone, found by a text", async () => {
    const all = got(
      await listAppFormChoices(guest, at(), field.wine, {}),
      "ok",
    );
    expect(all).toEqual({
      ...{ status: "ok", more: false },
      choices: [
        { id: wine.riesling, name: "Riesling" },
        { id: wine.silvaner, name: "Silvaner" },
      ],
    });
    expect(await choices(guest, field.wine, "RIES")).toEqual(["Riesling"]);
    expect(await choices(guest, field.wine, "%")).toEqual([]);
    expect(
      await listAppFormChoices(guest, at(), field.wine, { limit: 1 }),
    ).toMatchObject({ choices: [{ id: wine.riesling }], more: true });
    for (const fieldId of [
      ...[field.count, field.bestOf, field.page, field.hint, randomUUID()],
      "keine",
    ]) {
      expect(await listAppFormChoices(guest, at(), fieldId, {})).toEqual(
        NOT_FOUND,
      );
    }
  });

  it("takes only what it offers", async () => {
    const before = count();
    const refused = [];
    for (const id of [wine.gone, cellar.south, order.mine, randomUUID()]) {
      refused.push(
        await send(guest, {
          ...{ [orders.name]: "a", [field.wine]: [wine.riesling, id] },
        }),
      );
    }
    expect(new Set(refused.map((it) => JSON.stringify(it))).size).toBe(1);
    expect(refused[0]).toMatchObject({
      ...{ status: "invalid_value", fieldId: field.wine },
    });
    expect(
      await send(guest, {
        [orders.name]: "a",
        [field.cellar]: [cellar.north, cellar.south],
      }),
    ).toMatchObject({ status: "invalid_value", fieldId: field.cellar });
    expect(count()).toBe(before);
  });

  it("offers an entry that takes one link only until it has it", async () => {
    await createBaseEntry(owner, base, orders.id, {
      values: { [orders.name]: "Belegt", [field.cellar]: [cellar.south] },
    });
    expect(await choices(guest, field.cellar)).not.toContain("Süd");
    expect(
      await send(friend, {
        ...{ [orders.name]: "a", [field.cellar]: [cellar.south] },
      }),
    ).toMatchObject({ status: "invalid_value", fieldId: field.cellar });
  });

  it("is told as newly readable before it is published", async () => {
    const other = got(
      await createBaseApp(owner, base, { name: "Neu", document: store() }),
      "created",
    ).app.id;
    const { visible, entries } = got(
      await previewAppPublication(owner, ws.own, other, 1),
      "ok",
    ).preview;
    const names = visible.find(({ tableId }) => tableId === wines.id)!;
    expect(names.fields).toMatchObject([
      { fieldId: wines.name, ways: [{ kind: "name" }], audience: "all" },
    ]);
    expect(entries).toContainEqual(
      expect.objectContaining({
        ...{ tableId: wines.id, blockId: block.form, reason: "table" },
      }),
    );
  });
});

describe("a button", () => {
  const press = (who: Actor, entryId: string, blockId = block.button) =>
    pressAppButton(who, at(blockId, page.list), entryId);
  const outcome = (who: Actor, entryId: string, runId: string) =>
    getAppButtonRun(who, at(block.button, page.list), entryId, runId);
  const runs = async () =>
    got(
      await listBaseAutomationRuns(owner, base, rule.press, {
        ...{ limit: 50, after: null },
      }),
      "ok",
    ).items;

  it("sets off its rule once for an entry that the page shows", async () => {
    const [one, two] = await Promise.all([
      press(guest, order.mine),
      press(guest, order.mine),
    ]);
    const { run: first } = got(one!, "pressed");
    expect(got(two!, "pressed").run.id).toBe(first.id);
    const done = await waitFor(
      () => outcome(guest, order.mine, first.id),
      (it) => it?.status !== "waiting",
      60_000,
      200,
    );
    // It acts for its own account, in a field that the app shows nobody.
    expect(done).toEqual({ id: first.id, status: "done", reason: null });
    expect(
      sql(
        `SELECT (doc ->> '${field.note}') || ' ' || updated_by FROM app.base_entry WHERE id = '${order.mine}'`,
      ),
    ).toBe(`Regel ${ids.owner}`);
    expect(await runs()).toMatchObject([
      { id: first.id, pressedBy: { id: ids.guest } },
    ]);
    // Only whoever pressed learns what became of it, and only where the page shows the entry.
    for (const who of [friend, owner, actor("outsider")]) {
      expect(await outcome(who, order.mine, first.id)).toBeNull();
    }
    expect(await outcome(guest, order.theirs, first.id)).toBeNull();
    expect(await outcome(guest, order.mine, randomUUID())).toBeNull();
  });

  it("does nothing for anybody else or at any other entry", async () => {
    const before = await runs();
    // The colleague only reads, and has no order. What is asked for does not matter then.
    for (const n of ["colleague", "admin", "owner"] as const) {
      for (const id of [order.mine, randomUUID()]) {
        expect(await press(actor(n), id), n).toEqual(FORBIDDEN);
      }
    }
    for (const n of ["member", "outsider", "instance"] as const) {
      expect(await press(actor(n), order.mine), n).toEqual(NOT_FOUND);
    }
    for (const id of [order.theirs, wine.riesling, randomUUID(), "keine"]) {
      expect(await press(guest, id), id).toEqual(NOT_FOUND);
    }
    expect(await press(friend, order.mine)).toEqual(NOT_FOUND);
    for (const id of [block.hiddenButton, block.form, createBlockId()]) {
      expect(await press(guest, order.mine, id)).toEqual(NOT_FOUND);
      expect(await press(actor("colleague"), order.mine, id)).toEqual(
        NOT_FOUND,
      );
    }
    expect(await press(readOnly(), order.mine)).toEqual(FORBIDDEN);
    expect(await press(inPlaces(), order.mine)).toEqual(NOT_FOUND);
    expect(await runs()).toEqual(before);
  });

  it("only refuses while its rule is halted, and is gone with it", async () => {
    const set = (paused: string) =>
      admin(
        `UPDATE app.automation SET ${paused} WHERE id = '${rule.press}' AND place_id = '${base}';`,
      );
    set("paused_at = now(), pause_reason = 'manual'");
    try {
      expect(await press(guest, order.mine)).toEqual({ status: "unavailable" });
      expect(await formOf(guest, block.button)).toMatchObject({
        label: "Anstoßen",
      });
    } finally {
      set("paused_at = NULL, pause_reason = NULL");
    }
    const before = sql(
      `SELECT published FROM app.automation WHERE id = '${rule.press}'`,
    );
    const publish = (workflow: string) =>
      admin(
        `UPDATE app.automation SET published = '${workflow.replaceAll("'", "''")}' WHERE id = '${rule.press}';`,
      );
    const other = JSON.parse(before);
    other.steps[0].type = "entry.created";
    delete other.steps[0].settings.fieldId;
    publish(JSON.stringify(other));
    try {
      expect(await press(guest, order.mine)).toEqual(NOT_FOUND);
    } finally {
      publish(before);
    }
  });
});

describe("a button with an entry of its own", () => {
  const press = (who: Actor, blockId = block.pageButton) =>
    pressAppButton(who, at(blockId), null);
  const outcome = (who: Actor, runId: string) =>
    getAppButtonRun(who, at(block.pageButton), null, runId);
  const count = () =>
    sql(
      `SELECT count(*) FROM app.automation_run WHERE automation_id = '${rule.press}'`,
    );
  const theirs = () =>
    sql(
      `SELECT COALESCE(doc ->> '${field.note}', '') || ' ' || version FROM app.base_entry WHERE id = '${order.theirs}'`,
    );

  it("sets off its rule once, for an entry that whoever presses does not see", async () => {
    const [one, two] = await Promise.all([press(guest), press(guest)]);
    const { run: first } = got(one!, "pressed");
    expect(got(two!, "pressed").run.id).toBe(first.id);
    const done = await waitFor(
      () => outcome(guest, first.id),
      (it) => it?.status !== "waiting",
      60_000,
      200,
    );
    expect(done).toEqual({ id: first.id, status: "done", reason: null });
    expect(theirs()).toContain("Regel ");
    for (const who of [friend, owner, actor("outsider")]) {
      expect(await outcome(who, first.id)).toBeNull();
    }
    expect(await outcome(guest, randomUUID())).toBeNull();
    // The one way is not the other, not even with the right entry.
    expect(
      await pressAppButton(guest, at(block.pageButton), order.theirs),
    ).toEqual(NOT_FOUND);
    expect(
      await getAppButtonRun(
        guest,
        at(block.pageButton),
        order.theirs,
        first.id,
      ),
    ).toBeNull();
    expect(
      await pressAppButton(guest, at(block.button, page.list), null),
    ).toEqual(NOT_FOUND);
    expect(
      await getAppButtonRun(guest, at(block.button, page.list), null, first.id),
    ).toBeNull();
  });

  it("does nothing for anybody else", async () => {
    const before = count();
    for (const n of ["colleague", "admin", "owner"] as const) {
      expect(await press(actor(n)), n).toEqual(FORBIDDEN);
    }
    for (const n of ["member", "outsider", "instance"] as const) {
      expect(await press(actor(n)), n).toEqual(NOT_FOUND);
    }
    for (const id of [
      ...[block.hiddenPageButton, block.form, createBlockId()],
    ]) {
      expect(await press(guest, id)).toEqual(NOT_FOUND);
      expect(await press(actor("colleague"), id)).toEqual(NOT_FOUND);
    }
    expect(await press(readOnly())).toEqual(FORBIDDEN);
    expect(await press(inPlaces())).toEqual(NOT_FOUND);
    expect(count()).toBe(before);
  });

  it("is gone with its entry, and back with it", async () => {
    const [, known] = theirs().split(" ");
    const gone = got(
      await deleteBaseEntry(
        ...([owner, base, orders.id, order.theirs] as const),
        Number(known),
      ),
      "deleted",
    ).entry;
    const gap = {
      ...{ pageId: page.free, blockId: block.pageButton, part: "entry" },
      ...{ id: order.theirs, reason: "missing" },
    };
    try {
      const before = count();
      expect(await press(guest)).toEqual(NOT_FOUND);
      // As for a button that never was.
      expect(await press(actor("colleague"))).toEqual(NOT_FOUND);
      expect(count()).toBe(before);
      expect(await formOf(guest, block.pageButton)).toBeUndefined();
      const drawn = (await getAppEditorDraft(owner, ws.own, app))!;
      expect(drawn.gaps).toContainEqual(gap);
      expect(drawn.pages[0]!.blocks).toEqual(
        (await openApp(owner, app))!.pages[0]!.blocks,
      );
      expect((await getAppOrigin(owner, app))!.published!.gaps).toContainEqual(
        gap,
      );
    } finally {
      got(
        await restoreBaseEntry(
          ...([owner, base, orders.id, order.theirs] as const),
          gone.version,
        ),
        "restored",
      );
    }
    expect(await formOf(guest, block.pageButton)).toEqual({
      ...{ ...frame(block.pageButton, 3), type: "button", label: "Inventur" },
    });
    got(await press(guest), "pressed");
  });

  it("is not stored without an entry of the table of its rule", async () => {
    const refused = async (document: AppDocument) =>
      got(
        await saveBaseAppDraft(owner, base, app, { version, document }),
        "invalid_bindings",
      ).gaps;
    const at = { pageId: page.free, blockId: block.pageButton, part: "entry" };
    for (const [entryId, reason] of [
      [wine.riesling, "unfit"],
      [randomUUID(), "missing"],
    ] as const) {
      expect(await refused(store([], entryId))).toEqual([
        { ...at, id: entryId, reason },
      ]);
    }
    const none = store();
    const id = createBlockId();
    none.pages[0]!.blocks.push({
      ...{ ...frame(id, 9), type: "button", ruleId: rule.press, label: "Neu" },
    });
    expect(await refused(none)).toEqual([
      { ...at, blockId: id, id, reason: "missing" },
    ]);
  });
});

describe("what ends in the meantime", () => {
  it("ends the way to send: access, its level, version and archive", async () => {
    const before = count();
    const tried = () => send(guest, { [orders.name]: "Zu spät" });
    await take("guest");
    expect(await tried()).toEqual(NOT_FOUND);
    await give("guest", "view");
    expect(await tried()).toEqual(FORBIDDEN);
    await take("guest");
    await give("guest", "edit");
    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${base}';`);
    try {
      expect(await tried()).toEqual(FORBIDDEN);
    } finally {
      admin(`UPDATE app.base SET archived_at = NULL WHERE id = '${base}';`);
    }
    const document = store();
    document.pages[0]!.blocks.shift();
    await publish(document);
    expect(await tried()).toEqual(NOT_FOUND);
    await publish(store());
    expect(count()).toBe(before);
  });

  it("waits for a form that has been judged already", async () => {
    const session = psqlConnection();
    let said = "";
    session.stdout!.setEncoding("utf8");
    session.stdout!.on("data", (chunk: string) => (said += chunk));
    session.stdin!.write(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.guest}', true);
SELECT 'held ' || (app.hold_app_form('${app}', '${page.free}', '${block.form}', ARRAY['${cellar.north}']::uuid[]) ? 'fields');\n`);
    try {
      await waitFor(
        async () => said,
        (text) => text.includes("held true"),
        20_000,
        100,
      );
      for (const statement of [
        `DELETE FROM app.base_app_access WHERE id = '${access.guest.id}'`,
        `SELECT 1 FROM app.base_app_draft WHERE id = '${app}' FOR UPDATE`,
        `UPDATE app.base SET archived_at = now() WHERE id = '${base}'`,
        `SELECT 1 FROM app.base_entry WHERE id = '${cellar.north}' FOR UPDATE`,
      ]) {
        expect(
          psqlSession(
            "postgres",
            `BEGIN; SET LOCAL lock_timeout = '300ms'; ${statement}; ROLLBACK;`,
          ),
          statement,
        ).toContain("lock timeout");
      }
    } finally {
      session.stdin!.end("ROLLBACK;\n");
    }
  });
});

describe("over the API", () => {
  const FORM = () => `/apps/${app}/pages/${page.free}/blocks/${block.form}`;
  const BUTTON = (entryId: string) =>
    `/apps/${app}/pages/${page.list}/blocks/${block.button}/entries/${entryId}`;
  const answerOf = (part: string) =>
    appFormEndpoints.find(({ path }) => path.endsWith(part))!
      .responses[200] as z.ZodType;

  it("adds one entry per key and says nothing of it, also to a repetition", async () => {
    const key = { "Idempotency-Key": randomUUID() };
    const body = { values: { [orders.name]: "Einmal", [field.count]: 3 } };
    const path = `${FORM()}/submissions`;
    const before = count();
    // At once, as after a broken connection, and once more later.
    const answers = await Promise.all([
      call("guest", "POST", path, body, key),
      call("guest", "POST", path, body, key),
    ]);
    answers.push(await call("guest", "POST", path, body, key));
    for (const answer of answers) {
      expect([answer.status, await answer.text()]).toEqual([204, ""]);
    }
    expect(count()).toBe(before + 1);
    expect(stored("Einmal")!.doc).toMatchObject({ [field.double]: 6 });
    const other = { values: { [orders.name]: "Zweimal" } };
    await ok(call("guest", "POST", path, other, key), 422);
    expect(count()).toBe(before + 1);
  });

  it("refuses with the same words whatever is behind it, and stores nothing of that", async () => {
    const path = `${FORM()}/submissions`;
    const keys: string[] = [];
    const said = async (fieldId: string) => {
      const key = randomUUID();
      keys.push(key);
      const values = { [orders.name]: "a", [fieldId]: "x" };
      const answer = await call(
        "guest",
        "POST",
        path,
        { values },
        {
          ...{ "Idempotency-Key": key },
        },
      );
      const text = await answer.text();
      return JSON.stringify([answer.status, text.replaceAll(fieldId, "")]);
    };
    const answers = [];
    for (const id of [field.hint, field.day, field.note, randomUUID()]) {
      answers.push(await said(id));
    }
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toContain("400");
    await demanding(async () => {
      const key = randomUUID();
      keys.push(key);
      const closed = await call(
        ...(["guest", "POST", path] as const),
        { values: { [orders.name]: "a" } },
        { "Idempotency-Key": key },
      );
      const text = await closed.text();
      expect([closed.status, JSON.parse(text).error.code]).toEqual([
        ...[409, "form_unavailable"],
      ]);
      expect(text).not.toContain(field.note);
    });
    const kept = sql(
      `SELECT string_agg(COALESCE(response_body, ''), '') FROM app.idempotency_key WHERE key IN ('${keys.join("','")}')`,
    );
    for (const secret of [SECRET, option.open, "Aus der Tabelle", orders.id]) {
      expect(kept).not.toContain(secret);
    }
    const refused = async (who: Name) =>
      (await call(who, "POST", path, { values: { [orders.name]: "a" } }))
        .status;
    expect(await refused("colleague")).toBe(403);
    for (const who of ["member", "outsider"] as const) {
      expect(await refused(who)).toBe(404);
    }
  });

  it("finds choices and presses as described", async () => {
    const path = `${FORM()}/fields/${field.wine}/choices`;
    const found = await ok(call("guest", "GET", `${path}?q=ries&limit=5`));
    expect(answerOf("/choices").parse(found)).toEqual(found);
    expect(found).toEqual({
      ...{ data: [{ id: wine.riesling, name: "Riesling" }], more: false },
    });
    await ok(call("colleague", "GET", path), 403);
    await ok(call("outsider", "GET", path), 404);
    await ok(call("guest", "GET", `${path}?limit=51`), 400);
    const pressed = await ok<{ id: string }>(
      call("guest", "POST", `${BUTTON(order.mine)}/press`),
    );
    expect(answerOf("/press").parse(pressed)).toEqual(pressed);
    const run = await ok(
      call("guest", "GET", `${BUTTON(order.mine)}/runs/${pressed.id}`),
    );
    expect(answerOf("/runs/{runId}").parse(run)).toEqual(run);
    await ok(call("colleague", "POST", `${BUTTON(order.mine)}/press`), 403);
    await ok(call("guest", "POST", `${BUTTON(order.theirs)}/press`), 404);
  });

  it("presses a button with an entry of its own, and tells nothing of that", async () => {
    const blocks = (pageId: string) => `/apps/${app}/pages/${pageId}/blocks`;
    const path = `${blocks(page.free)}/${block.pageButton}`;
    const pressed = await ok<{ id: string }>(
      call("guest", "POST", `${path}/press`),
    );
    expect(answerOf("{blockId}/press").parse(pressed)).toEqual(pressed);
    const run = await ok(call("guest", "GET", `${path}/runs/${pressed.id}`));
    expect(answerOf("{blockId}/runs/{runId}").parse(run)).toEqual(run);
    expect(JSON.stringify([pressed, run])).not.toContain(order.theirs);
    await ok(call("colleague", "POST", `${path}/press`), 403);
    await ok(call("outsider", "POST", `${path}/press`), 404);
    await ok(call("friend", "GET", `${path}/runs/${pressed.id}`), 404);
    // Each way is for one kind of page alone.
    const entry = `${path}/entries/${order.theirs}`;
    await ok(call("guest", "POST", `${entry}/press`), 404);
    await ok(call("guest", "GET", `${entry}/runs/${pressed.id}`), 404);
    const chosen = `${blocks(page.list)}/${block.button}`;
    await ok(call("guest", "POST", `${chosen}/press`), 404);
  });
});

describe("the editor", () => {
  it("offers what a form can ask for and the rules of buttons", async () => {
    const { tables, rules, entries } = (await getAppEditorOptions(
      ...([owner, ws.own, app] as const),
    ))!;
    const all = new Map(
      tables.flatMap(({ fields }) => fields.map((one) => [one.id, one])),
    );
    const of = (key: keyof typeof field) => all.get(field[key]);
    expect(of("wine")).toMatchObject({ asked: true, preset: false });
    expect(of("who")).toMatchObject({ asked: true, preset: false });
    expect(of("day")).toMatchObject({ asked: true, preset: true });
    for (const key of ["file", "page", "bestOf", "double", "idle"] as const) {
      expect(of(key), key).toMatchObject({ asked: false, preset: false });
    }
    expect(rules).toEqual([
      {
        ...{ id: rule.press, label: "Los", usable: true },
        ...{ tableId: orders.id, fieldId: field.button },
      },
    ]);
    // The first one of the table, and the one that a button names.
    expect(entries).toEqual([
      { id: order.mine, tableId: orders.id, name: "Für den Gast" },
      { id: order.theirs, tableId: orders.id, name: "Für den Freund" },
    ]);
    await demanding(async () => {
      const again = (await getAppEditorOptions(owner, ws.own, app))!;
      const fields = again.tables.flatMap((table) => table.fields);
      expect(
        fields.flatMap(({ id, demanded }) => (demanded ? id : [])),
      ).toEqual([field.note]);
    });
  });
});

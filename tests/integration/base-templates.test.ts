import { randomUUID } from "node:crypto";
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
import type { Actor } from "@/lib/auth/actor";
import { createBaseAutomation, listBaseAutomations } from "@/lib/automations";
import {
  arrangeBaseDiagram,
  changeBase,
  changeBaseField,
  changeBaseFieldOption,
  changeBaseView,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  createBaseView,
  deleteBaseTable,
  getBase,
  getBaseDiagram,
  getBaseEntry,
  getBaseField,
  getBaseTable,
  listBaseEntries,
  listBaseFieldOptions,
  listBaseFields,
  listBaseViews,
  type BaseFieldChange,
  type BaseView,
} from "@/lib/bases";
import { listTemplatesForExport } from "@/lib/templates/export";
import { createApiTokenValue } from "@/lib/tokens/token";
import { got } from "./bases-papierkorb-daten";
import {
  createWorkflow,
  listStoredWorkflows,
} from "@/lib/workflows/operations";
import type { Workflow } from "@/lib/workflows/schema";
import {
  actor,
  admin,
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
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, waitFor } from "./stack";
import { withoutBuiltInTemplates } from "./without-built-in-templates";

// Templates of whole bases over HTTP. The member manages the original, which links to a base of its own that the friend
// does not see, and to one of the colleague that the member does not see any more. The operations that build the original
// and look at what was made run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const member = actor("member");
const colleague = actor("colleague");
const ALL = { limit: 100, after: null };
const DAY = "2031-07-19";
const HIDDEN = "Tresor Quitte";
const TEMPLATES = `/workspaces/${ws.own}/templates`;

type Omitted = { kind: string; name: string };
type Field = { id: string; name: string; type: string };
type Saved = Doc & {
  kind: string;
  parts: number;
  tables: number;
  omitted: Omitted[];
};
type Details = Saved & { structure: { name: string; fields: Field[] }[] };
type Made = { kind: string; id: string; omitted: Omitted[] };
type Order = Doc & {
  status: string;
  personal: boolean;
  result: Omit<Made, "kind"> | null;
};
type Who = Name | { token: string };

const refused = async (answer: Promise<Response>, expected: number) => {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(expected);
};
const save = (body: object, who: Who = "member") =>
  call(who, "POST", TEMPLATES, { name: "Vertrieb", ...body });
const saved = (baseId: string, who: Who = "member") =>
  ok<Saved>(save({ baseId }, who), 201);
const apply = (template: string, body: object, who: Who = "member") =>
  call(who, "POST", `/templates/${template}/use`, body);
const made = (template: string, name: string, who: Who = "member") =>
  ok<Made>(apply(template, { name }, who), 201);
const read = (template: string, who: Who = "member") =>
  ok<Details>(call(who, "GET", `/templates/${template}`));
const byName = (omitted: Omitted[]) =>
  omitted.map(({ kind, name }) => `${kind} ${name}`).sort();
const tokenWith = (columns: Record<string, string>) => {
  const value = createApiTokenValue();
  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, ${Object.keys(columns).join(", ")})
  VALUES ('${ids.member}', 'Vorlagen', '${value.hash}', '${value.displayPrefix}', ${Object.values(columns).join(", ")});`);
  return { token: value.token };
};
const levels = (bases: string, others: string) => ({
  ...{ bases_level: `'${bases}'` },
  ...{ projects_level: `'${others}'`, knowledge_level: `'${others}'` },
});

type Table = { base: string; id: string; first: string };
async function newBase(who: Actor, name: string): Promise<string> {
  return got(await createBase(who, ws.own, { name }), "created").base.id;
}
async function newTable(
  who: Actor,
  base: string,
  name: string,
): Promise<Table> {
  const { id } = got(
    await createBaseTable(who, base, { name }),
    "created",
  ).table;
  const fields = await listBaseFields(who, base, id, ALL);
  return { base, id, first: fields!.items[0]!.id };
}
const addField = async (
  { base, id }: Table,
  input: Parameters<typeof createBaseField>[3],
  who = member,
) => got(await createBaseField(who, base, id, input), "created").field;
async function changeField(
  { base, id }: Table,
  field: string,
  change: Omit<BaseFieldChange, "version">,
) {
  const { version } = (await getBaseField(member, base, id, field))!;
  const input = { version, ...change };
  got(await changeBaseField(member, base, id, field, input), "changed");
}
const addOption = async ({ base, id }: Table, field: string, name: string) =>
  got(
    await createBaseFieldOption(member, base, id, field, {
      ...{ name, color: "blue" },
    }),
    "created",
  ).option;
async function addView(
  { base, id }: Table,
  name: string,
  options: object,
  { shared = true, presentation = "table" as BaseView["presentation"] } = {},
) {
  const input = { name, presentation, options };
  const { view } = got(
    await createBaseView(member, base, id, input),
    "created",
  );
  if (!shared) return;
  const { version } = view;
  got(
    await changeBaseView(member, base, id, view.id, { version, shared }),
    "changed",
  );
}
const where = (fieldId: string, comparison: string, value: unknown) => ({
  filter: { conditions: [{ fieldId, comparison, values: [value] }] },
});

/** What the actor sees of a base, with names in the place of all its ids, so that a copy is equal. */
async function shapeOf(who: Actor, baseId: string) {
  const base = (await getBase(who, baseId))!;
  const names = new Map([[baseId, "BASE"]]);
  const tables = [];
  for (const table of base.tables) {
    names.set(table.id, table.name);
    const { items } = (await listBaseFields(who, baseId, table.id, ALL))!;
    const fields = [];
    for (const field of items) {
      names.set(field.id, `${table.name}.${field.name}`);
      const { name, description, type, format, link, lookup, label } = field;
      const { formula, required, defaultValue } = field;
      const options = await listBaseFieldOptions(
        ...([who, baseId, table.id, field.id, ALL] as const),
      );
      for (const option of options!.items) names.set(option.id, option.name);
      fields.push({
        ...{ name, description, type, format, link, lookup, label },
        ...{ formula, required, defaultValue },
        options: options!.items.map(({ name, color, active }) => ({
          ...{ name, color, active },
        })),
      });
    }
    const views = (await listBaseViews(who, baseId, table.id, ALL))!.items;
    tables.push({
      ...{ name: table.name, fields },
      views: views.map(({ name, shared, presentation, options }) => ({
        ...{ name, shared, presentation, options },
      })),
    });
  }
  const { positions } = (await getBaseDiagram(who, baseId))!;
  const rules = await listBaseAutomations(who, baseId);
  const shape = {
    ...{ description: base.description, timeZone: base.timeZone, tables },
    diagram: positions,
    // Those of a new base were all made at the same time.
    rules: (rules.status === "ok" ? rules.items : [])
      .map(({ trigger, action, active }) => ({ trigger, action, active }))
      .toSorted((a, b) => (a.trigger!.type < b.trigger!.type ? -1 : 1)),
  };
  return JSON.parse(
    JSON.stringify(shape).replace(
      /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
      (id) => names.get(id) ?? id,
    ),
  ) as typeof shape;
}
type Shape = Awaited<ReturnType<typeof shapeOf>>;
const fieldIn = (shape: Shape, name: string) =>
  shape.tables
    .flatMap(({ fields }) => fields)
    .find((field) => field.name === name)!;
const text = (name: string) => ({
  ...{ name, type: "text", format: null, link: null, lookup: null },
  ...{ formula: null, label: null, required: false, defaultValue: null },
});
/** The ids of the tables and fields of a base by their name. */
async function idsOf(who: Actor, baseId: string) {
  const { tables } = (await getBase(who, baseId))!;
  const found: Record<string, string> = {};
  for (const table of tables) {
    found[table.name] = table.id;
    const { items } = (await listBaseFields(who, baseId, table.id, ALL))!;
    for (const field of items) found[`${table.name}.${field.name}`] = field.id;
  }
  return found;
}

let sales = "";
let stock = "";
let vault = "";
let customers: Table;
let orders: Table;
let articles: Table;
let secret: Table;
let open = "";

beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  withoutBuiltInTemplates();
  // What a token may do never changes, so others with their values take their place.
  admin(`DELETE FROM app.api_token WHERE user_id IN ('${ids.member}', '${ids.friend}');
INSERT INTO app.api_token (user_id, name, token_hash, prefix, can_automate) VALUES
  ('${ids.member}', 'privat', '${tokens.member.hash}', '${tokens.member.displayPrefix}', true),
  ('${ids.friend}', 'privat', '${tokens.friend.hash}', '${tokens.friend.displayPrefix}', true);`);
  stock = await newBase(member, "Lager Nord");
  articles = await newTable(member, stock, "Artikel");
  const price = await addField(articles, { name: "Preis", type: "number" });
  const twice = await addField(articles, {
    ...{ name: "Mit Aufschlag", type: "formula", formula: "{Preis} * 2" },
  });

  vault = await newBase(colleague, HIDDEN);
  secret = await newTable(colleague, vault, `${HIDDEN} Tabelle`);
  const amount = await addField(
    secret,
    { name: `${HIDDEN} Wert`, type: "number" },
    colleague,
  );
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${vault}', '${ws.own}', 'base', '${ids.member}', ${role("project_viewer")});`);

  sales = await newBase(member, "Vertrieb");
  const { version } = (await getBase(member, sales))!;
  got(
    await changeBase(member, sales, {
      ...{
        version,
        description: "Kunden und Aufträge",
        timeZone: "Asia/Tokyo",
      },
    }),
    "changed",
  );
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${sales}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_viewer")});`);
  customers = await newTable(member, sales, "Kunden");
  orders = await newTable(member, sales, "Aufträge");

  const total = await addField(orders, {
    ...{ name: "Betrag", type: "number", defaultValue: 10 },
    format: { kind: "currency", currency: "EUR" },
  });
  await addField(orders, {
    ...{ name: "Brutto", type: "formula", formula: "{Betrag} * 2" },
  });
  const gross = (await idsOf(member, sales))["Aufträge.Brutto"]!;
  const status = await addField(orders, {
    ...{ name: "Status", type: "single_select" },
  });
  open = (await addOption(orders, status.id, "Offen")).id;
  const done = await addOption(orders, status.id, "Erledigt");
  const old = await addOption(orders, status.id, "Früher");
  got(
    await changeBaseFieldOption(
      ...([member, sales, orders.id, status.id, old.id] as const),
      { version: old.version, active: false },
    ),
    "changed",
  );
  await changeField(orders, status.id, { defaultValue: open });
  const due = await addField(orders, {
    ...{ name: "Fällig", type: "date", defaultValue: DAY },
  });
  // Both tables read each other.
  const { id: made } = await addField(customers, {
    ...{ name: "Bestellungen", type: "link", description: "Alle" },
    link: {
      ...{ kind: "entry", tableId: orders.id, multiple: true },
      otherSide: { name: "Kunde", multiple: false },
    },
  });
  const other = (await idsOf(member, sales))["Aufträge.Kunde"]!;
  await changeField(orders, other, { description: "Wer bestellt hat" });
  await addField(customers, {
    ...{ name: "Umsatz", type: "lookup" },
    lookup: { linkFieldId: made, aggregation: "sum", fieldId: gross },
  });
  await addField(customers, {
    ...{ name: "Doppelt", type: "formula", formula: "{Umsatz} * 2" },
  });
  await addField(orders, {
    ...{ name: "Kundenname", type: "formula", formula: "{Kunde.Name}" },
  });
  await addField(customers, {
    ...{ name: "Gehört zu", type: "link" },
    link: {
      ...{ kind: "entry", tableId: customers.id, multiple: false },
      otherSide: { name: "Töchter", multiple: true },
    },
  });
  await addField(customers, {
    ...{ name: "Aufgaben", type: "link" },
    link: { kind: "task", multiple: true },
  });
  const person = await addField(customers, {
    ...{ name: "Betreuer", type: "person", required: true },
    defaultValue: ids.colleague,
  });
  const button = await addField(customers, {
    ...{ name: "Knopf", type: "button", label: "Anrufen" },
  });
  // Into a base that the member manages.
  const article = await addField(orders, {
    ...{ name: "Ware", type: "link" },
    link: {
      ...{ kind: "entry", tableId: articles.id, multiple: true },
      otherSide: { name: "Verkauft", multiple: true },
    },
  });
  const cost = await addField(orders, {
    ...{ name: "Kosten", type: "lookup" },
    lookup: {
      ...{ linkFieldId: article.id, aggregation: "sum", fieldId: twice.id },
    },
  });
  const margin = await addField(orders, {
    ...{ name: "Rest", type: "formula", formula: "{Betrag} - {Kosten}" },
  });
  // In front of what it reads.
  await changeField(orders, margin.id, { after: orders.first });
  await changeField(orders, orders.first, { name: "Titel", required: true });
  // Into one that it does not see any more later on.
  const hidden = await addField(customers, {
    ...{ name: "Akte", type: "link" },
    link: { kind: "entry", tableId: secret.id, multiple: true },
  });
  await addField(customers, {
    ...{ name: "Aktenwert", type: "lookup" },
    lookup: {
      ...{ linkFieldId: hidden.id, aggregation: "sum", fieldId: amount.id },
    },
  });
  const beyond = await addField(customers, {
    ...{ name: "Aktenzeichen", type: "formula", formula: "{Aktenwert} + 1" },
  });

  await addView(orders, "Offene", {
    ...where(status.id, "eq", open),
    ...{ sort: [{ fieldId: total.id, descending: true }] },
    ...{ fields: [total.id, margin.id], widths: { [total.id]: 240 } },
    summaries: { [total.id]: "sum" },
  });
  await addView(
    orders,
    "Nach Status",
    { group: { fieldId: status.id } },
    { presentation: "board" },
  );
  await addView(orders, "Teure Ware", where(cost.id, "gte", 1));
  await addView(orders, "Ab Stichtag", where(due.id, "gte", DAY));
  await addView(orders, "Nur für mich", {}, { shared: false });
  await addView(customers, "Meine", where(person.id, "eq", "ich"));
  await addView(
    customers,
    "Einer Person",
    where(person.id, "eq", ids.colleague),
  );
  await addView(customers, "Mit Akte", where(beyond.id, "gte", 2));
  got(
    await arrangeBaseDiagram(member, sales, {
      moved: [
        { node: customers.id, x: 40, y: 80 },
        { node: articles.id, x: 900, y: 80 },
        { node: "task", x: 40, y: 700 },
        { node: "hidden", x: 900, y: 700 },
      ],
    }),
    "arranged",
  );
  const addRule = async (
    ...[trigger, action]: [
      Parameters<typeof createBaseAutomation>[2]["trigger"],
      Parameters<typeof createBaseAutomation>[2]["action"],
    ]
  ) =>
    got(
      await createBaseAutomation(member, sales, { trigger, action }),
      "created",
    );
  await addRule(
    {
      ...{ type: "entry.button_pressed", tableId: customers.id },
      fieldId: button.id,
    },
    {
      ...{ type: "create_task", projectId: team.project },
      title: "Anrufen: {Name}",
    },
  );
  await addRule(
    {
      ...{ type: "entry.choice_changed", tableId: orders.id },
      ...{ fieldId: status.id, value: done.id },
    },
    { type: "set_field", fieldId: total.id, value: 0 },
  );
  await addRule(
    { type: "entry.created", tableId: orders.id },
    { type: "notify", accountId: ids.colleague },
  );
  got(
    await createBaseEntry(member, sales, customers.id, {
      values: { [customers.first]: "Bestandskunde", [person.id]: ids.member },
    }),
    "created",
  );
  got(
    await createBaseEntry(member, stock, articles.id, {
      values: { [articles.first]: "Ziegel", [price.id]: 5 },
    }),
    "created",
  );
  admin(
    `DELETE FROM app.place_member WHERE place_id = '${vault}' AND user_id = '${ids.member}';`,
  );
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

const HIDDEN_FIELDS = ["Akte", "Aktenwert", "Aktenzeichen"];

describe("a template of a base", () => {
  it("holds the structure, but nobody, no day, no entry and nothing that was hidden", async () => {
    const template = await saved(sales);
    expect(template).toMatchObject({
      ...{ kind: "base", parts: 0, tasks: 0, tables: 2, files: 0 },
    });
    expect(byName(template.omitted)).toEqual(
      [
        ...HIDDEN_FIELDS.map((name) => `field_as_text Kunden: ${name}`),
        ...["view Kunden: Einer Person", "view Kunden: Mit Akte"],
        "view Aufträge: Ab Stichtag",
        "rule entry.created, notify",
      ].sort(),
    );
    const held = sql(
      `SELECT string_agg(title || details::text || content::text, ' ') FROM app.template_part WHERE template_id = '${template.id}'`,
    );
    for (const gone of [
      ...[ids.colleague, ids.member, DAY, HIDDEN, "Nur für mich"],
      ...["Bestandskunde", "Verkauft", "Lager Nord"],
      // What it was saved from, and what the member does not see.
      ...[sales, vault, secret.id, customers.id, orders.id, open],
      ...[customers.first, orders.first],
    ]) {
      expect(held, gone).not.toContain(gone);
    }
    // A table of another base is known by its id alone.
    expect(held).toContain(articles.id);

    const seen = await read(template.id, "friend");
    expect(seen.structure.map(({ name }) => name)).toEqual([
      ...["Kunden", "Aufträge"],
    ]);
    expect(
      seen.structure[1]!.fields.map(({ name, type }) => `${name} ${type}`),
    ).toEqual([
      ...["Titel text", "Rest formula", "Betrag number", "Brutto formula"],
      ...["Status single_select", "Fällig date", "Kunde link"],
      ...["Kundenname formula", "Ware link", "Kosten lookup"],
    ]);
    expect(seen).not.toHaveProperty("omitted");
  });

  it("makes one like it, that calculates and filters", async () => {
    const { id: template } = await saved(sales);
    const before = await shapeOf(member, sales);
    const { id, kind, omitted } = await made(template, " Vertrieb  Süd ");
    expect({ kind, omitted }).toEqual({ kind: "base", omitted: [] });
    const after = await shapeOf(member, id);

    const [customerTable, orderTable] = before.tables as [
      Shape["tables"][number],
      Shape["tables"][number],
    ];
    const isKept =
      (...lost: string[]) =>
      ({ name, shared }: { name: string; shared: boolean }) =>
        shared && !lost.includes(name);
    expect(after).toMatchObject({
      ...{ description: before.description, timeZone: "Asia/Tokyo" },
      tables: [
        {
          name: "Kunden",
          fields: customerTable.fields.map((field) =>
            HIDDEN_FIELDS.includes(field.name)
              ? text(field.name)
              : field.name === "Betreuer"
                ? { ...field, defaultValue: null }
                : field,
          ),
          views: customerTable.views.filter(isKept("Einer Person", "Mit Akte")),
        },
        {
          name: "Aufträge",
          fields: orderTable.fields.map((field) =>
            field.name === "Fällig"
              ? { ...field, defaultValue: null }
              : field.name === "Ware"
                ? // The field on the other side belongs to the original.
                  {
                    ...field,
                    link: {
                      ...field.link!,
                      target: { ...field.link!.target!, fieldId: null },
                    },
                  }
                : field,
          ),
          views: orderTable.views.filter(isKept("Ab Stichtag")),
        },
      ],
      rules: before.rules
        .filter(({ action }) => action!.type !== "notify")
        .map((rule) => ({
          ...{ ...rule, active: false },
        })),
    });
    const byNode = (shape: Shape) =>
      shape.diagram.toSorted((a, b) => (a.node < b.node ? -1 : 1));
    expect(byNode(after)).toEqual(
      byNode(before).filter(({ node }) => node !== "hidden"),
    );
    expect(after.tables.map(({ views }) => views.length)).toEqual([1, 3]);
    expect(
      sql(`SELECT string_agg(concat_ws(' ', user_id, r.key), ',') FROM app.place_member m JOIN app.role r ON r.id = m.role_id
            WHERE m.place_id = '${id}'`),
    ).toBe(`${ids.member} project_manager`);
    expect(
      sql(`SELECT count(*) FROM app.base_entry WHERE base_id = '${id}'`),
    ).toBe("0");

    const at = await idsOf(member, id);
    const add = async (table: string, values: Record<string, unknown>) =>
      got(
        await createBaseEntry(member, id, at[table]!, {
          values: Object.fromEntries(
            Object.entries(values).map(([name, value]) => [
              at[`${table}.${name}`]!,
              value,
            ]),
          ),
        }),
        "created",
      ).entry.id;
    const values = async (table: string, entry: string) => {
      const found = (await getBaseEntry(member, id, at[table]!, entry))!;
      return (name: string) => found.values[at[`${table}.${name}`]!];
    };
    const brick = sql(
      `SELECT id FROM app.base_entry WHERE table_id = '${articles.id}'`,
    );
    const eagle = await add("Kunden", {
      ...{ Name: "Adler", Betreuer: ids.member },
    });
    const roof = await add("Aufträge", {
      ...{ Titel: "Dach", Betrag: 100, Kunde: [eagle], Ware: [brick] },
    });
    const small = await add("Aufträge", { Titel: "Kleines", Kunde: [eagle] });
    const order = await values("Aufträge", roof);
    expect(order("Brutto")).toBe(200);
    expect(order("Kosten")).toBe(10);
    expect(order("Rest")).toBe(90);
    expect(String(order("Kundenname"))).toBe("Adler");
    expect((await values("Aufträge", small))("Betrag")).toBe(10);
    const customer = await values("Kunden", eagle);
    expect(customer("Umsatz")).toBe(220);
    expect(customer("Doppelt")).toBe(440);
    expect(customer("Bestellungen")).toHaveLength(2);

    const views = (await listBaseViews(member, id, at["Aufträge"]!, ALL))!;
    const shown = async (name: string) => {
      const { options } = views.items.find((view) => view.name === name)!;
      const { filter, sort } = options;
      const query = { ...ALL, filter, sort };
      const page = await listBaseEntries(member, id, at["Aufträge"]!, query);
      return got(page, "ok").items.map((entry) => entry.name);
    };
    expect(await shown("Offene")).toEqual(["Dach", "Kleines"]);
    expect(await shown("Teure Ware")).toEqual(["Dach"]);
  }, 120_000);

  it("takes a draft of several steps along, but none for a certain person", async () => {
    const at = await idsOf(member, sales);
    const option = sql(
      `SELECT id FROM app.base_field_option WHERE field_id = '${at["Aufträge.Status"]}' ORDER BY position LIMIT 1`,
    );
    const draft = (to: unknown): Workflow => ({
      version: 1,
      steps: [
        {
          id: "start",
          type: "entry.field_changed",
          settings: {
            ...{ tableId: orders.id, fieldId: at["Aufträge.Betrag"] },
            ...{ comparison: "gt", value: 100 },
          },
        },
        {
          id: "open",
          type: "flow.if",
          settings: {
            match: "any",
            conditions: [
              {
                data: `start.entry.values.${at["Aufträge.Status"]}`,
                ...{ comparison: "eq", values: [option] },
              },
            ],
          },
        },
        {
          id: "reset",
          type: "entry.set_field",
          settings: {
            ...{ entry: "start.entry", fieldId: at["Aufträge.Betrag"] },
            value: { data: `start.entry.values.${at["Aufträge.Betrag"]}` },
          },
        },
        {
          id: "order",
          type: "task.create",
          settings: {
            projectId: team.project,
            title: `{{start.entry.name}} {{start.entry.values.${at["Aufträge.Betrag"]}}}`,
          },
        },
        {
          id: "tell",
          type: "notification.send",
          settings: { to, about: "order.task" },
        },
      ],
      connections: [
        { from: "start", outlet: "next", to: "open" },
        { from: "open", outlet: "otherwise", to: "reset" },
        { from: "reset", outlet: "next", to: "order" },
        { from: "order", outlet: "next", to: "tell" },
      ],
    });
    const place = { kind: "base", id: sales } as const;
    const kept = draft({ data: "order.task.assignee" });
    for (const [name, document] of [
      ["Großaufträge", kept],
      ["Für Erika", draft(ids.colleague)],
    ] as const) {
      got(await createWorkflow(member, place, { name, document }), "created");
    }
    try {
      const template = await saved(sales);
      expect(template.omitted).toContainEqual({
        ...{ kind: "workflow_draft", name: "Für Erika" },
      });
      const { items } = await listTemplatesForExport(member, ws.own, null);
      const { rules, workflows } = items[0]!.base!;
      expect(rules.map((rule) => Object.keys(rule).sort())).toEqual(
        Array(2).fill(["action", "id", "trigger"]),
      );
      expect(workflows.map(({ id }) => id)).toEqual(
        expect.arrayContaining(rules.map(({ id }) => id)),
      );
      expect(workflows[2]).toMatchObject({ name: "Großaufträge" });
      const { id, omitted } = await made(template.id, "Mit Entwurf");
      expect(omitted).toEqual([]);
      const now = await idsOf(member, id);
      const moved = new Map(
        Object.entries(at).map(([name, was]) => [was, now[name]!]),
      );
      moved.set(
        option,
        sql(
          `SELECT id FROM app.base_field_option WHERE field_id = '${now["Aufträge.Status"]}' ORDER BY position LIMIT 1`,
        ),
      );
      const found = (await listStoredWorkflows(member, { kind: "base", id }))!;
      expect(found.filter(({ name }) => name !== "")).toMatchObject([
        {
          ...{ name: "Großaufträge", active: false, published: null },
          draft: JSON.parse(
            JSON.stringify(kept).replace(
              /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
              (it) => moved.get(it) ?? it,
            ),
          ),
        },
      ]);
    } finally {
      admin(
        `DELETE FROM app.automation WHERE place_id = '${sales}' AND name <> '';`,
      );
    }
  }, 120_000);

  it("turns links into a base that whoever makes it may not change into texts", async () => {
    const { id: template } = await saved(sales);
    const lost = [
      ...["Rest", "Ware", "Kosten"].map(
        (name) => `field_as_text Aufträge: ${name}`,
      ),
      "view Aufträge: Teure Ware",
    ];
    const fields = () =>
      sql(
        `SELECT count(*) FROM app.base_field WHERE base_id IN ('${stock}', '${sales}')`,
      );
    const before = fields();
    const { id, omitted } = await made(template, "Ohne Lager", "friend");
    expect(byName(omitted)).toEqual(
      // Nor does the friend create tasks in that project.
      [...lost, "rule entry.button_pressed, create_task"].sort(),
    );
    const shape = await shapeOf(actor("friend"), id);
    for (const name of ["Rest", "Ware", "Kosten"]) {
      expect(fieldIn(shape, name)).toMatchObject(text(name));
    }
    expect(fieldIn(shape, "Umsatz").type).toBe("lookup");
    expect(shape.tables[1]!.views.map(({ name }) => name)).toEqual([
      ...["Offene", "Nach Status"],
    ]);
    expect(shape.rules).toMatchObject([
      { trigger: { type: "entry.choice_changed" }, active: false },
    ]);
    expect(shape.diagram.map(({ node }) => node).sort()).toEqual([
      ...["Kunden", "task"],
    ]);

    // The same for whoever may, while the base is locked.
    admin(`UPDATE app.base SET protection = 'locked' WHERE id = '${stock}';`);
    try {
      const again = await made(template, "Lager gesperrt");
      expect(byName(again.omitted)).toEqual(lost.toSorted());
    } finally {
      admin(`UPDATE app.base SET protection = 'none' WHERE id = '${stock}';`);
    }
    expect(fields()).toBe(before);
  }, 120_000);

  it("takes the current structure once it is saved anew", async () => {
    const template = await saved(sales);
    const first = await made(template.id, "Vorher");
    const added = await newTable(member, sales, "Notizen");
    try {
      const anew = await ok<Saved>(
        call("member", "POST", `/templates/${template.id}/replace`, {
          version: template.version,
        }),
      );
      expect(anew).toMatchObject({ tables: 3, version: 2 });
      expect(anew.omitted).toEqual(template.omitted);
      const { structure } = await read(template.id);
      expect(structure.map(({ name }) => name)).toEqual([
        ...["Kunden", "Aufträge", "Notizen"],
      ]);
      expect((await getBase(member, first.id))!.tables).toHaveLength(2);
    } finally {
      const { version } = (await getBaseTable(member, sales, added.id))!;
      got(await deleteBaseTable(member, sales, added.id, version), "deleted");
    }
  }, 120_000);

  it("goes into the personal area on demand", async () => {
    const { id: template } = await saved(sales);
    const own = await ok<Made>(
      apply(template, { name: "Privat", personal: true }),
      201,
    );
    expect(own.omitted).toEqual([]);
    expect(
      sql(
        `SELECT pe.owner_id FROM app.place pl JOIN app.personal pe ON pe.id = pl.area_id WHERE pl.id = '${own.id}'`,
      ),
    ).toBe(ids.member);
    expect((await getBase(member, own.id))!.tables).toHaveLength(2);
    // One from there can be saved by its owner, and everybody sees the template.
    const again = await saved(own.id);
    await read(again.id, "friend");
    await refused(save({ baseId: own.id }, "owner"), 404);
  }, 120_000);
});

describe("the rights", () => {
  const bases = () =>
    sql(`SELECT count(*) FROM app.base WHERE workspace_id = '${ws.own}'`);

  it("save only what somebody manages and create only where somebody may", async () => {
    await refused(save({ baseId: sales }, "colleague"), 403);
    await refused(save({ baseId: sales }, "friend"), 404);
    await refused(save({ baseId: vault }), 404);
    await refused(save({ baseId: randomUUID() }), 404);
    await refused(save({ baseId: sales, projectId: team.project }), 400);
    await refused(save({ baseId: sales, leaveOut: ["files"] }), 400);

    const { id } = await saved(sales);
    const before = bases();
    for (const who of ["guest", "outsider", "instance"] as const) {
      await refused(call(who, "GET", `/templates/${id}`), 404);
      await refused(apply(id, { name: "X" }, who), 404);
    }
    await refused(apply(id, { name: " " }), 400);
    await refused(apply(id, { personal: true }), 400);
    await refused(apply(id, { projectId: team.project }), 400);
    await refused(
      call("friend", "POST", `/templates/${id}/replace`, { version: 1 }),
      403,
    );
    admin(
      `UPDATE app.workspace_member SET role_id = ${role("guest")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`,
    );
    try {
      await refused(apply(id, { name: "X" }, "friend"), 404);
    } finally {
      admin(
        `UPDATE app.workspace_member SET role_id = ${role("member")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`,
      );
    }
    expect(bases()).toBe(before);
  });

  it("of a token end with its level for bases", async () => {
    const { id } = await saved(sales);
    const none = tokenWith(levels("none", "manage"));
    await refused(call(none, "GET", `/templates/${id}`), 404);
    expect(await ok(call(none, "GET", `${TEMPLATES}?kind=base`))).toMatchObject(
      { data: [] },
    );
    await refused(apply(id, { name: "X" }, none), 404);
    await refused(save({ baseId: sales }, none), 404);
    const editing = tokenWith(levels("edit", "none"));
    await read(id, editing);
    await refused(apply(id, { name: "X" }, editing), 403);
    await refused(save({ baseId: sales }, editing), 403);
    // One for bases alone needs nothing else, but it may not automate.
    const managing = tokenWith(levels("manage", "none"));
    const { omitted } = await made(id, "Vom Agenten", managing);
    expect(omitted.map(({ kind }) => kind)).toEqual(["rule", "rule"]);
    await saved(sales, managing);
    const elsewhere = tokenWith({
      ...levels("manage", "manage"),
      excludes_personal: "true",
    });
    await refused(apply(id, { name: "X", personal: true }, elsewhere), 403);
  }, 120_000);
});

describe("a large template", () => {
  it("is made by the worker", async () => {
    const large = await newBase(member, "Breit");
    const table = await newTable(member, large, "Viele Felder");
    admin(`INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
  SELECT gen_random_uuid(), '${ws.own}', '${large}', '${table.id}', 'Feld ' || n, 'text', n + 1 FROM generate_series(1, 90) n;`);
    const { id: template } = await saved(large);
    const order = await ok<Order>(
      apply(template, { name: "Auch breit", personal: true }),
      202,
    );
    expect(order).toMatchObject({
      ...{ kind: "base", status: "pending", personal: true, result: null },
    });
    const end = await waitFor(
      () => ok<Order>(call("member", "GET", `/template-uses/${order.id}`)),
      ({ status }) => status !== "pending",
      240_000,
      1000,
    );
    expect(end).toMatchObject({ status: "done", result: { omitted: [] } });
    const { id } = end.result!;
    expect((await getBase(member, id))!.personalAreaId).not.toBeNull();
    const names = (base: string) =>
      sql(
        `SELECT string_agg(name, ',' ORDER BY position) FROM app.base_field WHERE base_id = '${base}'`,
      );
    expect(names(id)).toBe(names(large));
  }, 300_000);
});

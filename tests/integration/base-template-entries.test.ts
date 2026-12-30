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
import {
  addBaseComment,
  attachEntryFile,
  changeBaseEntry,
  changeBaseField,
  changeBaseFieldOption,
  changeBaseView,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  createBaseView,
  getBase,
  getBaseField,
  listBaseEntries,
  listBaseFieldOptions,
  listBaseFields,
  listBaseViews,
} from "@/lib/bases";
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
  team,
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, filesScanned, waitFor } from "./stack";

// The entries of a base in its template over HTTP. The member manages the original, whose entries lead to a base of its
// own, to a task that the friend does not see and to one that the member does not see any more. The operations that build
// the original and look at what was made run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const member = actor("member");
const ALL = { limit: 100, after: null };
const DAY = "2031-07-19";
const HIDDEN = "Tresor Quitte";
const TEMPLATES = `/workspaces/${ws.own}/templates`;
const secret = { project: randomUUID(), task: randomUUID() };

type Omitted = { kind: string; name: string };
type Saved = Doc & {
  withEntries: boolean;
  tables: number;
  entries: number;
  files: number;
  omitted: Omitted[];
};
type Made = {
  id: string;
  entries: number;
  files: number;
  omitted: Omitted[];
};
type Order = Doc & { status: string; result: Omit<Made, "kind"> | null };
type Who = Name | { token: string };

const refused = async (answer: Promise<Response>, expected: number) => {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(expected);
  return text;
};
const save = (body: object, who: Who = "member") =>
  call(who, "POST", TEMPLATES, { name: "Vertrieb", ...body });
const saved = (baseId: string, more: object = { withEntries: true }) =>
  ok<Saved>(save({ baseId, ...more }), 201);
const apply = (template: string, name: string, who: Who = "member") =>
  call(who, "POST", `/templates/${template}/use`, { name });
const made = (template: string, name: string, who: Who = "member") =>
  ok<Made>(apply(template, name, who), 201);
const read = (template: string, who: Who = "member") =>
  ok<Saved>(call(who, "GET", `/templates/${template}`));
const named = (omitted: Omitted[]) =>
  omitted.map(({ kind, name }) => `${kind} ${name}`).sort();
/** Everything that the database holds of a template. */
const stored = (template: string) =>
  sql(
    `SELECT string_agg(title || details::text || content::text, ' ' ORDER BY position) FROM app.template_part WHERE template_id = '${template}'`,
  );
const tokenWith = (columns: Record<string, string>) => {
  const value = createApiTokenValue();
  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, ${Object.keys(columns).join(", ")})
  VALUES ('${ids.member}', 'Vorlagen', '${value.hash}', '${value.displayPrefix}', ${Object.values(columns).join(", ")});`);
  return { token: value.token };
};

type Table = { base: string; id: string; first: string };
const newBase = async (name: string) =>
  got(await createBase(member, ws.own, { name }), "created").base.id;
async function newTable(base: string, name: string): Promise<Table> {
  const { id } = got(
    await createBaseTable(member, base, { name }),
    "created",
  ).table;
  const fields = await listBaseFields(member, base, id, ALL);
  return { base, id, first: fields!.items[0]!.id };
}
const addField = async (
  { base, id }: Table,
  input: Parameters<typeof createBaseField>[3],
) => got(await createBaseField(member, base, id, input), "created").field.id;
const addOption = async ({ base, id }: Table, field: string, name: string) =>
  got(
    await createBaseFieldOption(member, base, id, field, {
      ...{ name, color: "blue" },
    }),
    "created",
  ).option;
const addEntry = async (
  { base, id }: Table,
  values: Record<string, unknown>,
  description?: string,
) =>
  got(
    await createBaseEntry(member, base, id, { values, description }),
    "created",
  ).entry.id;
async function addView({ base, id }: Table, name: string, options: object) {
  const input = { name, presentation: "table" as const, options };
  const { view } = got(
    await createBaseView(member, base, id, input),
    "created",
  );
  const { version } = view;
  got(
    await changeBaseView(member, base, id, view.id, { version, shared: true }),
    "changed",
  );
}
const where = (fieldId: string, value: unknown) => ({
  filter: { conditions: [{ fieldId, comparison: "eq", values: [value] }] },
});

/** The entries of a table in their order as the actor sees them, by the names of fields, options and linked entries. */
async function entriesOf(
  who: Actor,
  base: string,
  table: string,
  filter?: Parameters<typeof listBaseEntries>[3]["filter"],
) {
  const { tables } = (await getBase(who, base))!;
  const { id } = tables.find(({ name }) => name === table)!;
  const { items: fields } = (await listBaseFields(who, base, id, ALL))!;
  const options = new Map<unknown, string>();
  for (const field of fields) {
    const found = await listBaseFieldOptions(who, base, id, field.id, ALL);
    for (const it of found!.items) options.set(it.id, it.name);
  }
  const query = { ...ALL, filter, descriptions: true };
  const page = got(await listBaseEntries(who, base, id, query), "ok");
  return page.items.map((entry) => ({
    ...{ id: entry.id, name: entry.name, description: entry.description! },
    values: Object.fromEntries(
      fields.flatMap((field) => {
        const value = entry.values[field.id];
        if (value === undefined) return [];
        const links = entry.links?.[field.id]?.targets.map((it) => it.name);
        const files = entry.files?.[field.id]?.files.map((it) => it.name);
        const shown = Array.isArray(value)
          ? value.map((it) => options.get(it) ?? it)
          : (options.get(value) ?? value);
        return [[field.name, links ?? files ?? shown]];
      }),
    ),
  }));
}
const filesOf = (entry: string) =>
  sql(
    `SELECT string_agg(f.id || ' ' || f.name || ' ' || COALESCE(f.base_id::text, '-'), ',') FROM app.base_entry_file r
       JOIN app.file f ON f.id = r.file_id WHERE r.entry_id = '${entry}'`,
  );

let sales = "";
let stock = "";
let customers: Table;
let orders: Table;
let eagle = "";
let brick = "";
let picture = "";
let contract = "";

beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${secret.project}', '${ws.own}', '${HIDDEN}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${secret.project}', '${ws.own}', 'project', '${ids.member}', ${role("project_viewer")});
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${secret.task}', '${secret.project}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', '${HIDDEN}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1) FROM assigned;`);
  stock = await newBase("Lager Nord");
  const articles = await newTable(stock, "Artikel");
  brick = await addEntry(articles, { [articles.first]: "Ziegel" });

  sales = await newBase("Vertrieb");
  customers = await newTable(sales, "Kunden");
  orders = await newTable(sales, "Aufträge");
  const upload = async (name: string, path: string) =>
    (
      await ok(
        call("member", "POST", `${path}/files?name=${name}`, `Inhalt ${name}`),
        201,
      )
    ).id;
  picture = await upload("Plan.png", `/bases/${sales}`);
  // Entries can have files of any place.
  contract = await upload("Vertrag.txt", `/projects/${team.project}`);
  await filesScanned(ws.own);

  const total = await addField(orders, {
    ...{ name: "Betrag", type: "number", defaultValue: 10 },
  });
  const gross = await addField(orders, {
    ...{ name: "Brutto", type: "formula", formula: "{Betrag} * 2" },
  });
  const status = await addField(orders, {
    ...{ name: "Status", type: "single_select" },
  });
  const old = await addOption(orders, status, "Früher");
  const bought = await addField(customers, {
    ...{ name: "Bestellungen", type: "link" },
    link: {
      ...{ kind: "entry", tableId: orders.id, multiple: true },
      otherSide: { name: "Kunde", multiple: false },
    },
  });
  await addField(customers, {
    ...{ name: "Umsatz", type: "lookup" },
    lookup: { linkFieldId: bought, aggregation: "sum", fieldId: gross },
  });
  await addField(orders, {
    ...{ name: "Kundenname", type: "formula", formula: "{Kunde.Name}" },
  });
  const parent = await addField(customers, {
    ...{ name: "Gehört zu", type: "link" },
    link: {
      ...{ kind: "entry", tableId: customers.id, multiple: false },
      otherSide: { name: "Töchter", multiple: true },
    },
  });
  const tasks = await addField(customers, {
    ...{ name: "Aufgaben", type: "link" },
    link: { kind: "task", multiple: true },
  });
  const article = await addField(orders, {
    ...{ name: "Ware", type: "link" },
    link: { kind: "entry", tableId: articles.id, multiple: true },
  });
  const person = await addField(customers, {
    name: "Betreuer",
    type: "person",
  });
  const since = await addField(customers, { name: "Seit", type: "date" });
  const kinds = await addField(customers, {
    ...{ name: "Art", type: "multi_select" },
  });
  const [good, large] = [
    await addOption(customers, kinds, "Gut"),
    await addOption(customers, kinds, "Groß"),
  ];
  const papers = await addField(customers, {
    ...{ name: "Unterlagen", type: "file" },
  });

  const roof = await addEntry(orders, {
    ...{ [orders.first]: "Dach", [total]: 100, [status]: old.id },
    [article]: [brick],
  });
  await addEntry(orders, {
    ...{ [orders.first]: "Wand", [total]: null },
  });
  const door = await addEntry(orders, { [orders.first]: "Tür", [total]: 5 });
  eagle = await addEntry(
    customers,
    {
      ...{ [customers.first]: "Adler", [person]: ids.colleague, [since]: DAY },
      // Not in the order in which they were made.
      ...{ [bought]: [door, roof], [kinds]: [large.id, good.id] },
      ...{ [tasks]: [team.task, secret.task], [papers]: [picture, contract] },
    },
    [
      `Von :mention[Erika]{account="${ids.colleague}"}`,
      `siehe :ref[${HIDDEN}]{task="${secret.task}"}`,
      `und ![Plan](/api/v1/files/${picture}/content)`,
    ].join(", "),
  );
  const falcon = await addEntry(customers, {
    ...{ [customers.first]: "Falke", [parent]: [eagle] },
  });
  await addEntry(customers, { [customers.first]: "Habicht" });
  // The last one comes first.
  const { version } = got(
    await listBaseEntries(member, sales, customers.id, ALL),
    "ok",
  ).items.find(({ id }) => id === falcon)!;
  got(
    await changeBaseEntry(member, sales, customers.id, falcon, {
      ...{ version, after: null },
    }),
    "changed",
  );
  const ref = { baseId: sales, tableId: customers.id, entryId: eagle };
  got(await attachEntryFile(member, ref, picture), "attached");
  expect(await addBaseComment(member, ref, "Nur unter uns")).toHaveProperty(
    "status",
    "created",
  );
  got(
    await changeBaseFieldOption(
      ...([member, sales, orders.id, status, old.id] as const),
      { version: old.version, active: false },
    ),
    "changed",
  );
  // Demanded only now, and two of the entries have none.
  const { version: ofPerson } = (await getBaseField(
    ...([member, sales, customers.id, person] as const),
  ))!;
  got(
    await changeBaseField(member, sales, customers.id, person, {
      ...{ version: ofPerson, required: true },
    }),
    "changed",
  );
  const { items } = (await listBaseFields(member, sales, orders.id, ALL))!;
  const customer = items.find(({ name }) => name === "Kunde")!.id;
  await addView(orders, "Von Adler", where(customer, eagle));
  await addView(orders, "Mit Ziegeln", where(article, brick));
  admin(
    `DELETE FROM app.place_member WHERE place_id = '${secret.project}' AND user_id = '${ids.member}';`,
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

const text = (value: unknown) => String(value);

describe("a template of a base", () => {
  it("has no entries unless somebody asks for them", async () => {
    for (const more of [{}, { withEntries: false }]) {
      const template = await saved(sales, more);
      expect(template).toMatchObject({
        ...{ withEntries: false, tables: 2, entries: 0, files: 0 },
      });
      expect(named(template.omitted)).toEqual(["view Aufträge: Von Adler"]);
      expect(stored(template.id)).not.toContain("Adler");
      const { id, entries } = await made(template.id, "Leer");
      expect(entries).toBe(0);
      expect(await entriesOf(member, id, "Kunden")).toEqual([]);
    }
    await refused(save({ projectId: team.project, withEntries: true }), 400);
  }, 120_000);

  it("holds them without anybody, a day and anything hidden", async () => {
    const template = await saved(sales);
    expect(template).toMatchObject({
      ...{ withEntries: true, entries: 6, files: 2, omitted: [] },
    });
    const held = stored(template.id);
    for (const gone of [
      ...[ids.colleague, ids.member, DAY, "Erika", "Nur unter uns"],
      ...[HIDDEN, secret.task, secret.project],
      // What they were saved from.
      ...[sales, customers.id, orders.id, eagle, picture, contract],
    ]) {
      expect(held, gone).not.toContain(gone);
    }
    for (const kept of ["Adler", "Falke", team.task, brick]) {
      expect(held, kept).toContain(kept);
    }
    const seen = await read(template.id, "friend");
    expect(seen).toMatchObject({ withEntries: true, entries: 6 });
    expect(JSON.stringify(seen)).not.toContain("Adler");
  });

  it("makes them again, linked and calculated", async () => {
    const { id: template } = await saved(sales);
    const { id, entries, files, omitted } = await made(template, "Süd");
    expect({ entries, files, omitted }).toEqual({
      ...{ entries: 6, files: 2, omitted: [] },
    });
    const found = await entriesOf(member, id, "Kunden");
    expect(found.map(({ name }) => name)).toEqual([
      ...["Falke", "Adler", "Habicht"],
    ]);
    const [falcon, copy, hawk] = found as [
      (typeof found)[number],
      (typeof found)[number],
      (typeof found)[number],
    ];
    expect(copy.values).toEqual({
      ...{ Name: "Adler", Bestellungen: ["Tür", "Dach"], Umsatz: 210 },
      ...{ Töchter: ["Falke"], Aufgaben: ["Aufgabe"], Art: ["Groß", "Gut"] },
      Unterlagen: ["Plan.png", "Vertrag.txt"],
    });
    expect(falcon.values).toMatchObject({ "Gehört zu": ["Adler"] });
    expect(hawk.values).toMatchObject({ Name: "Habicht" });
    expect(hawk.values).not.toHaveProperty("Betreuer");
    const bought = await entriesOf(member, id, "Aufträge");
    expect(bought.map(({ values }) => values)).toMatchObject([
      {
        ...{ Betrag: 100, Brutto: 200, Status: "Früher" },
        ...{ Kunde: ["Adler"], Ware: ["Ziegel"] },
      },
      {},
      { Betrag: 5, Brutto: 10, Kunde: ["Adler"] },
    ]);
    expect(text(bought[0]!.values["Kundenname"])).toBe("Adler");
    // Empty, although the field has a default.
    expect(bought[1]!.values).not.toHaveProperty("Betrag");

    for (const gone of [HIDDEN, "Erika", ids.colleague, secret.task, picture]) {
      expect(copy.description, gone).not.toContain(gone);
    }
    const shown = /files\/([0-9a-f-]{36})\/content/.exec(copy.description)![1]!;
    const own = filesOf(copy.id).split(",");
    // In its field and attached the picture is the same copy, and all of them lie in the new base.
    expect(
      own.filter((file) => file === `${shown} Plan.png ${id}`),
    ).toHaveLength(2);
    expect(own).toHaveLength(3);
    expect(own.every((file) => file.endsWith(id))).toBe(true);
    expect(filesOf(copy.id)).not.toContain(contract);
    const content = await call("member", "GET", `/files/${shown}/content`);
    expect(await content.text()).toBe("Inhalt Plan.png");

    const { tables } = (await getBase(member, id))!;
    const views = (await listBaseViews(member, id, tables[1]!.id, ALL))!.items;
    expect(views.map(({ name }) => name)).toEqual(["Von Adler", "Mit Ziegeln"]);
    for (const [i, names] of [["Dach", "Tür"], ["Dach"]].entries()) {
      const { filter } = views[i]!.options;
      const some = await entriesOf(member, id, "Aufträge", filter);
      expect(some.map(({ name }) => name)).toEqual(names);
    }
    // Nobody is told, and nothing of the original has changed.
    const entriesIn = `(SELECT id FROM app.base_entry WHERE base_id = '${id}')`;
    expect(
      sql(`SELECT concat_ws(' ',
  (SELECT count(*) FROM app.notification WHERE base_entry_id IN ${entriesIn}),
  (SELECT count(*) FROM app.job WHERE payload ->> 'baseEntryId' IN (SELECT id::text FROM ${entriesIn} e)),
  (SELECT count(*) FROM app.automation_run WHERE object_id IN ${entriesIn}),
  (SELECT count(*) FROM app.base_comment WHERE entry_id IN ${entriesIn}),
  (SELECT count(*) FROM app.base_history_line WHERE base_id = '${id}'))`),
    ).toBe("0 0 0 0 0");
    expect(
      (await entriesOf(member, sales, "Kunden")).map(({ name }) => name),
    ).toEqual(["Falke", "Adler", "Habicht"]);
  }, 120_000);

  it("leaves out what whoever makes it does not see, without a name", async () => {
    const { id: template } = await saved(sales);
    const { id, entries, omitted } = await made(template, "Nord", "friend");
    expect(entries).toBe(6);
    expect(named(omitted)).toEqual([
      ...["field_as_text Aufträge: Ware", "view Aufträge: Mit Ziegeln"],
    ]);
    const friend = actor("friend");
    const [, copy] = await entriesOf(friend, id, "Kunden");
    expect(copy!.values).toMatchObject({ Name: "Adler", Umsatz: 210 });
    expect(copy!.values).not.toHaveProperty("Aufgaben");
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry_link WHERE base_id = '${id}' AND (target_task_id IS NOT NULL OR target_base_id <> '${id}')`,
      ),
    ).toBe("0");
    const [roof] = await entriesOf(friend, id, "Aufträge");
    expect(roof!.values).not.toHaveProperty("Ware");
  }, 120_000);

  it("keeps the choice when it is saved anew", async () => {
    const template = await saved(sales);
    const added = await addEntry(customers, {
      ...{ [customers.first]: "Milan" },
      [(await listBaseFields(member, sales, customers.id, ALL))!.items.find(
        ({ name }) => name === "Betreuer",
      )!.id]: ids.member,
    });
    try {
      const anew = await ok<Saved>(
        call("member", "POST", `/templates/${template.id}/replace`, {
          version: template.version,
        }),
      );
      expect(anew).toMatchObject({ withEntries: true, entries: 7, files: 2 });
      expect(stored(template.id)).toContain("Milan");
    } finally {
      admin(`DELETE FROM app.base_entry_with_trash WHERE id = '${added}';`);
    }
  });

  it("is only for a token that reaches all places that the files can be in", async () => {
    const { id } = await saved(sales);
    const bases = tokenWith({
      ...{ bases_level: "'manage'", projects_level: "'none'" },
      knowledge_level: "'none'",
    });
    await refused(call(bases, "GET", `/templates/${id}`), 404);
    await refused(apply(id, "X", bases), 404);
    await refused(save({ baseId: sales, withEntries: true }, bases), 403);
    await ok(save({ baseId: sales }, bases), 201);
    const reading = tokenWith({
      ...{ bases_level: "'manage'", projects_level: "'read'" },
      knowledge_level: "'read'",
    });
    expect((await made(id, "Vom Agenten", reading)).entries).toBe(6);
  }, 120_000);

  it("is in the export of the workspace with its entries", async () => {
    const template = await saved(sales);
    const { templates } = await ok<{
      templates: { id: string; entries: { values: object }[] }[];
    }>(
      // Again while other exports of the stack take the places.
      waitFor(
        () => call("friend", "GET", `/workspaces/${ws.own}/export`),
        (answer) => answer.status !== 429 && answer.status !== 503,
        60_000,
        500,
      ),
    );
    expect(templates).toMatchObject([{ id: template.id, withEntries: true }]);
    const { entries } = templates[0]!;
    expect(entries).toHaveLength(6);
    expect(JSON.stringify(entries)).toContain("Habicht");
  }, 120_000);
});

describe("many entries", () => {
  it("are refused above the limit, and made by the worker in their order below it", async () => {
    const base = await newBase("Voll");
    const table = await newTable(base, "Viele");
    const number = await addField(table, { name: "Zahl", type: "number" });
    await addField(table, {
      ...{ name: "Doppelt", type: "formula", formula: "{Zahl} * 2" },
    });
    admin(`INSERT INTO app.base_entry_with_trash (workspace_id, base_id, table_id, doc, position)
  SELECT '${ws.own}', '${base}', '${table.id}', jsonb_build_object('${table.first}', 'Eintrag ' || n, '${number}', n), n
    FROM generate_series(1, 5001) n;`);
    const answer = await refused(
      save({ baseId: base, withEntries: true }),
      409,
    );
    expect(answer).toContain("5000");
    expect(
      sql(`SELECT count(*) FROM app.template WHERE source_id = '${base}'`),
    ).toBe("0");
    admin(
      `DELETE FROM app.base_entry_with_trash WHERE table_id = '${table.id}' AND position = 5001;`,
    );
    const template = await saved(base);
    expect(template.entries).toBe(5000);
    expect(
      Number(
        sql(
          `SELECT max(octet_length(content::text)) FROM app.template_part WHERE template_id = '${template.id}'`,
        ),
      ),
    ).toBeLessThan(300_000);

    const order = await ok<Order>(apply(template.id, "Auch voll"), 202);
    const end = await waitFor(
      () => ok<Order>(call("member", "GET", `/template-uses/${order.id}`)),
      ({ status }) => status !== "pending",
      240_000,
      1000,
    );
    expect(end).toMatchObject({ status: "done", result: { entries: 5000 } });
    const { id } = end.result!;
    expect(
      sql(`SELECT count(*) || ' ' || count(*) FILTER (WHERE value = 'Eintrag ' || n) FROM (
  SELECT row_number() OVER (ORDER BY e.position, e.id) AS n,
         e.doc ->> (SELECT f.id::text FROM app.base_field f WHERE f.table_id = e.table_id ORDER BY f.position LIMIT 1) AS value
    FROM app.base_entry e WHERE e.base_id = '${id}') x`),
    ).toBe("5000 5000");
    const { items } = got(
      await listBaseEntries(
        ...([member, id, (await getBase(member, id))!.tables[0]!.id] as const),
        { ...ALL, limit: 1 },
      ),
      "ok",
    );
    expect(Object.values(items[0]!.values)).toEqual(
      expect.arrayContaining(["Eintrag 1", 1, 2]),
    );
  }, 300_000);
});

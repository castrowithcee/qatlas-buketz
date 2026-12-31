import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  compose,
  killWorker,
  psql,
  psqlSession,
  startWorker,
  waitFor,
} from "./stack";

// Executing imports into bases and comparing them with the source, through the API and the worker of
// the stack. Every test has a base of its own.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the bases
  "editor", // edits them
  "colleague", // likewise
  "reader", // reads them
  "member", // member of the workspace without a role in a base
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const ws = { own: randomUUID(), other: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const json = <T>(text: string): T => JSON.parse(sql(text)) as T;
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

const send = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  who: Name = "manager",
  body?: object | string,
  version?: number,
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
    },
    body: typeof body === "object" ? JSON.stringify(body) : body,
  });
async function ok<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}

type Both = { source: number; base: number };
type Counted = {
  entries: Both & { different: number; missing: number; skipped: number };
  values: Both;
  links: Both;
  exceptions: number;
  absentEntries: number;
};
type Import = {
  id: string;
  status: string;
  errorCode: string | null;
  version: number;
  expiresAt: string | null;
  summary: (Record<string, number> & { needsManage: boolean }) | null;
  execution: Record<string, number> | null;
  reconciliation:
    | (Counted & {
        structure: { kind: string; source: string; reason: string }[];
        tables: (Counted & {
          table: string;
          fields: (Both & { field: string })[];
        })[];
      })
    | null;
};
type Listed<T> = { data: T[]; nextCursor: string | null };
type Executed = {
  table: string;
  id: string;
  result: string | null;
  entryId: string | null;
  problems: { code: string; field: string | null; references: string[] }[];
};

const path = (id: string) => `/api/v1/base-imports/${id}`;
const get = async (id: string, who?: Name): Promise<Import> =>
  ok(await send("GET", path(id), who));
/** Waits until the worker is done with the import. */
async function settled(id: string, who?: Name): Promise<Import> {
  await waitFor(
    async () => sql(`SELECT status FROM app.base_import WHERE id = '${id}'`),
    (status) => !["reading", "previewing", "executing"].includes(status),
    100_000,
    200,
  );
  return get(id, who);
}
async function step(
  { id, version }: Pick<Import, "id" | "version">,
  name: "reading" | "preview",
  who?: Name,
  body?: object,
): Promise<Import> {
  await ok(await send("POST", `${path(id)}/${name}`, who, body, version));
  return settled(id, who);
}
/** Uploads a file into the base and makes its preview. */
async function prepare(
  base: string,
  file: object,
  who?: Name,
): Promise<Import> {
  const own = await ok<Import>(
    await send("POST", `/api/v1/bases/${base}/imports`, who, {
      format: "qatlas-one-base",
    }),
    201,
  );
  await ok(await send("POST", `${path(own.id)}/content`, who, file), 201);
  const read = await step(own, "reading", who);
  expect(read).toMatchObject({ status: "read", errorCode: null });
  return step(read, "preview", who);
}
type Overwrite = "different" | { table: string; id: string }[];
const request = (
  { id, version }: Pick<Import, "id" | "version">,
  overwrite?: Overwrite,
  who?: Name,
) =>
  send(
    "POST",
    `${path(id)}/execution`,
    who,
    overwrite && { overwrite },
    version,
  );
async function execute(
  own: Pick<Import, "id" | "version">,
  overwrite?: Overwrite,
  who?: Name,
): Promise<Import> {
  await ok(await request(own, overwrite, who));
  const done = await settled(own.id, who);
  expect(done).toMatchObject({ status: "executed", errorCode: null });
  return done;
}
const executed = async (id: string, query = "", who?: Name) =>
  new Map(
    (
      await ok<Listed<Executed>>(
        await send("GET", `${path(id)}/execution?limit=100${query}`, who),
      )
    ).data.map((item) => [item.id, item]),
  );

/** Both sides are the same everywhere, which is what makes a complete import. */
function expectComplete({ reconciliation }: Import, entries: number) {
  const total = reconciliation!;
  expect(total).toMatchObject({
    entries: { source: entries, base: entries, different: 0, missing: 0 },
    exceptions: 0,
    structure: [],
  });
  for (const counted of [total, ...total.tables]) {
    expect(counted.values.base).toBe(counted.values.source);
    expect(counted.links.base).toBe(counted.links.source);
  }
  for (const { table, fields } of total.tables) {
    for (const { field, source, base } of fields) {
      if (base !== null)
        expect([table, field, base]).toEqual([table, field, source]);
    }
  }
}

function newBase(): string {
  const id = randomUUID();
  admin(`BEGIN;
INSERT INTO app.base (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'B');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${(
    [
      ["manager", "project_manager"],
      ["editor", "project_editor"],
      ["colleague", "project_editor"],
      ["reader", "project_viewer"],
    ] as const
  )
    .map(
      ([n, key]) => `('${id}', '${ws.own}', 'base', '${ids[n]}', ${role(key)})`,
    )
    .join(",")};
COMMIT;`);
  return id;
}
/** Everything in the base with its versions, and how far the changes of the workspace are. */
const stateOf = (base: string) =>
  sql(`SELECT string_agg(x, ';' ORDER BY x) FROM (
    SELECT t::text FROM app.base_table t WHERE base_id = '${base}'
    UNION ALL SELECT f::text FROM app.base_field f WHERE base_id = '${base}'
    UNION ALL SELECT o::text FROM app.base_field_option o WHERE base_id = '${base}'
    UNION ALL SELECT e::text FROM app.base_entry e WHERE base_id = '${base}'
    UNION ALL SELECT l::text FROM app.base_entry_link l WHERE base_id = '${base}'
    UNION ALL SELECT o::text FROM app.base_import_origin o WHERE base_id = '${base}'
    UNION ALL SELECT max(c.seq)::text FROM app.change c WHERE c.workspace_id = '${ws.own}') s(x)`);
const tablesOf = (base: string) =>
  json<Record<string, string>>(
    `SELECT json_object_agg(name, id) FROM app.base_table WHERE base_id = '${base}'`,
  );
const fieldsOf = (table: string) =>
  json<{ id: string; name: string; type: string; required: boolean }[]>(
    `SELECT json_agg(json_build_object('id', id, 'name', name, 'type', type, 'required', required) ORDER BY position, id)
       FROM app.base_field WHERE table_id = '${table}'`,
  );
/** The values of the entries by the name of the field, in the order of the table. */
const entriesOf = (table: string) =>
  json<Record<string, unknown>[]>(
    `SELECT COALESCE(json_agg(x.doc ORDER BY x.position, x.id), '[]') FROM (
       SELECT e.id, e.position, (SELECT json_object_agg(f.name, e.doc -> f.id::text) FROM app.base_field f
                                  WHERE f.table_id = e.table_id AND e.doc ? f.id::text) AS doc
         FROM app.base_entry e WHERE e.table_id = '${table}') x`,
  );
const nameSql = (entry: string) =>
  `(SELECT app.base_entry_name(n.id, n.type, ${entry}.doc) #>> '{}' FROM app.base_field n
     WHERE n.table_id = ${entry}.table_id ORDER BY n.position, n.id LIMIT 1)`;
/** The links of the base as "field: from > to", as the end that holds the row has them. */
const linksOf = (base: string) =>
  json<string[]>(
    `SELECT COALESCE(json_agg(x.link), '[]') FROM (
       SELECT f.name || ': ' || ${nameSql("a")} || ' > ' || ${nameSql("b")} AS link
         FROM app.base_entry_link l JOIN app.base_field f ON f.id = l.field_id
         JOIN app.base_entry a ON a.id = l.entry_id JOIN app.base_entry b ON b.id = l.target_entry_id
        WHERE l.base_id = '${base}') x`,
  ).sort();
/** Runs fn while no worker is at work, and lets another one take over at once what it was at. */
async function withoutWorker(end: "kill" | "stop", fn: () => Promise<void>) {
  if (end === "kill") await killWorker();
  else compose(["stop", "worker"]);
  try {
    await fn();
    sql(
      `UPDATE app.job SET locked_at = now() - interval '1 hour' WHERE type = 'base-imports.run' AND status = 'running'`,
    );
  } finally {
    await startWorker();
  }
}
const setRole = (base: string, n: Name, key: string) =>
  admin(
    `UPDATE app.place_member SET role_id = ${role(key)} WHERE place_id = '${base}' AND user_id = '${ids[n]}';`,
  );
async function changeEntry(
  base: string,
  table: string,
  entry: string,
  values: Record<string, unknown>,
) {
  const url = `/api/v1/bases/${base}/tables/${table}/entries/${entry}`;
  const { version } = await ok<{ version: number }>(await send("GET", url));
  await ok(await send("PATCH", url, "editor", { values }, version));
}

const text = (id: string, more: object = {}) => ({
  id,
  name: id,
  type: "text",
  ...more,
});
const link = (
  id: string,
  table: string,
  multiple: boolean,
  otherSide?: string,
) => ({
  id,
  name: id,
  type: "link",
  link: { kind: "entry", multiple, table, otherSide },
});
const fileOf = (source: string, tables: object[], more: object = {}) => ({
  format: "qatlas-one-base",
  formatVersion: 1,
  source: `${source}:${run}`,
  base: { name: source },
  tables,
  ...more,
});

beforeAll(() =>
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-ausfuehren-${run}@example.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Basen 1 ${run}'), ('${ws.other}', 'Basen 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => (n === "outsider" ? `('${ws.other}', '${ids[n]}', ${role("admin")})` : `('${ws.own}', '${ids[n]}', ${role("member")})`)).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'ausfuehren ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`),
);
const forgetRequests = () =>
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
beforeEach(() => {
  forgetRequests();
});
afterAll(() => {
  forgetRequests();
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`);
});

/** Five tables: links with both sides, with one, into the own table, and values read through them. */
const workshop = () =>
  fileOf(
    "werkstatt",
    [
      {
        id: "k",
        name: "Kunden",
        description: "Alle, die beauftragen",
        fields: [
          text("Name", { required: true }),
          // Only the projects name these links.
          link("Projekte", "p", true, "Kunde"),
          {
            id: "Umsatz",
            name: "Umsatz",
            type: "lookup",
            lookup: { link: "Projekte", aggregation: "sum", field: "Budget" },
          },
          {
            id: "Art",
            name: "Art",
            type: "single_select",
            required: true,
            defaultValue: "1",
            options: [
              { id: "1", name: "Privat", color: "green" },
              { id: "2", name: "Firma", color: "blue" },
              { id: "3", name: "Früher", active: false },
            ],
          },
          { id: "Mail", name: "Mail", type: "email" },
        ],
        entries: [
          { id: "k1", values: { Name: "Verein", Art: "2", Umsatz: 500 } },
          {
            id: "k2",
            description: "Zahlt bar",
            values: { Name: "Nachbar", Art: "3", Mail: "nachbar@example.test" },
          },
          // Empty in the source, although the field is required and has a default.
          { id: "k3", values: { Name: "Laufkunde", Art: null } },
        ],
      },
      {
        id: "p",
        name: "Projekte",
        fields: [
          text("Name"),
          link("Kunde", "k", false, "Projekte"),
          {
            id: "Budget",
            name: "Budget",
            type: "number",
            format: { kind: "currency", currency: "EUR" },
            defaultValue: 100,
          },
          { id: "Beginn", name: "Beginn", type: "date" },
          link("Leute", "t", true, "Projekte"),
          {
            id: "Netto",
            name: "Netto",
            type: "number",
            formula: "{Budget} / 1.19",
          },
        ],
        entries: [
          {
            id: "p1",
            values: {
              Name: "Dach",
              Kunde: ["k1"],
              Budget: 300,
              Beginn: "2026-12-31",
              Leute: ["t2", "t1"],
              Netto: 252.1,
            },
          },
          {
            id: "p2",
            values: { Name: "Tor", Kunde: ["k1"], Budget: 200, Leute: ["t1"] },
          },
          { id: "p3", values: { Name: "Zaun", Budget: null, Kunde: [] } },
        ],
      },
      {
        id: "t",
        name: "Team",
        fields: [
          // Cannot name an entry, so the next one stands in front.
          { id: "Notiz", name: "Notiz", type: "long_text" },
          text("Kürzel"),
          {
            id: "Kann",
            name: "Kann",
            type: "multi_select",
            options: [
              { id: "h", name: "Holz" },
              { id: "m", name: "Metall" },
            ],
          },
          link("Projekte", "p", true, "Leute"),
          link("Leitung", "t", false, "Geleitete"),
          link("Geleitete", "t", true, "Leitung"),
          { id: "Konto", name: "Konto", type: "person" },
        ],
        entries: [
          {
            id: "t1",
            values: {
              Kürzel: "AB",
              Notiz: "eins\nzwei",
              Kann: ["m", "h"],
              Konto: "x1",
            },
          },
          // Each end names one of the two links.
          { id: "t2", values: { Kürzel: "CD", Leitung: ["t1"] } },
          { id: "t3", values: { Kürzel: "EF", Projekte: ["p3"] } },
          { id: "t4", values: { Kürzel: "GH", Geleitete: ["t3"] } },
        ],
      },
      {
        id: "g",
        name: "Geräte",
        fields: [
          { id: "Nummer", name: "Nummer", type: "number" },
          { id: "Bild", name: "Bild", type: "file" },
          link("Teile", "g", true),
          { id: "Sterne", name: "Sterne", type: "rate", sourceType: "rate" },
          { id: "Seit", name: "Seit", type: "created_at" },
        ],
        entries: [
          {
            id: "g1",
            createdAt: "2026-01-31T23:30:00Z",
            values: { Nummer: 1, Bild: ["d1"], Teile: ["g2", "g3"], Sterne: 4 },
          },
          { id: "g2", values: { Nummer: 2, Teile: ["g1"] } },
          { id: "g3", values: { Nummer: 3 } },
        ],
      },
      {
        id: "a",
        name: "Ausleihen",
        fields: [
          text("Titel", { description: "Kurz" }),
          link("Gerät", "g", false),
          link("Für", "p", true),
          { id: "Offen", name: "Offen", type: "checkbox", defaultValue: true },
          { id: "Seite", name: "Seite", type: "url" },
          {
            id: "Budgets",
            name: "Budgets",
            type: "lookup",
            lookup: { link: "Für", aggregation: "list", field: "Budget" },
          },
        ],
        entries: [
          {
            id: "a1",
            values: {
              Titel: "Bohrer",
              Gerät: ["g1"],
              Für: ["p2", "p1"],
              Offen: false,
              Seite: "https://quelle.test/1",
            },
          },
          { id: "a2", values: { Titel: "Säge", Gerät: ["g1"] } },
        ],
      },
    ],
    {
      persons: [{ id: "x1", name: "colleague" }],
      files: [
        { id: "d1", name: "Bild.jpg", address: "https://quelle.test/bild" },
      ],
    },
  );
const ENTRIES = 15;

describe("five linked tables", () => {
  let base: string;
  let tables: Record<string, string>;
  beforeAll(() => {
    base = newBase();
  });

  it("arrive completely, as the reconciliation shows", async () => {
    const own = await prepare(base, workshop());
    expect(own.summary).toMatchObject({
      new: ENTRIES,
      newTables: 5,
      needsManage: true,
      exceptions: 0,
    });
    await refusal(
      await send("GET", `${path(own.id)}/reconciliation`),
      409,
      "conflict",
    );
    const done = await execute(own);
    expect(done.execution).toMatchObject({
      remaining: 0,
      created: ENTRIES,
      problems: 0,
    });
    expect(done.expiresAt).toBeNull();
    expectComplete(done, ENTRIES);
    expect(
      (
        await ok<Listed<object>>(
          await send("GET", `${path(own.id)}/reconciliation?outcome=complete`),
        )
      ).data,
    ).toHaveLength(ENTRIES);

    tables = tablesOf(base);
    expect(
      json(
        `SELECT json_agg(name ORDER BY position) FROM app.base_table WHERE base_id = '${base}'`,
      ),
    ).toEqual(["Kunden", "Projekte", "Team", "Geräte", "Ausleihen"]);
    const shown = (table: string) =>
      fieldsOf(tables[table]!).map(({ name, type }) => `${name} ${type}`);
    // In the order of the source and without a field that nobody asked for.
    expect(shown("Kunden")).toEqual([
      "Name text",
      "Projekte link",
      "Umsatz lookup",
      "Art single_select",
      "Mail email",
    ]);
    expect(shown("Team")).toEqual([
      "Kürzel text",
      "Notiz long_text",
      "Kann multi_select",
      "Projekte link",
      "Leitung link",
      "Geleitete link",
      "Konto person",
    ]);
    expect(shown("Geräte")).toEqual([
      "Nummer number",
      "Bild text",
      "Teile link",
      "Sterne text",
      "Seit date",
    ]);
    expect(
      sql(
        `SELECT string_agg(name || COALESCE(':' || description, ''), ',' ORDER BY name) FROM app.base_field
          WHERE base_id = '${base}' AND description <> ''`,
      ),
    ).toBe(
      "Netto:Formel in der Quelle: {Budget} / 1.19,Sterne:Typ in der Quelle: rate,Titel:Kurz",
    );
    expect(
      json(
        `SELECT json_agg(o.name || ' ' || o.active ORDER BY o.position) FROM app.base_field_option o
           JOIN app.base_field f ON f.id = o.field_id WHERE f.base_id = '${base}' AND f.name = 'Art'`,
      ),
    ).toEqual(["Privat true", "Firma true", "Früher false"]);
    expect(
      json(
        `SELECT json_agg(name ORDER BY name) FROM app.base_field WHERE base_id = '${base}' AND required`,
      ),
    ).toEqual(["Art", "Name"]);
    expect(
      json(
        `SELECT json_agg(name ORDER BY name) FROM app.base_field WHERE base_id = '${base}' AND default_value IS NOT NULL`,
      ),
    ).toEqual(["Art", "Budget", "Offen"]);

    // No default where the source has nothing.
    expect(entriesOf(tables.Projekte!)).toEqual([
      { Name: "Dach", Budget: 300, Beginn: "2026-12-31", Netto: "252,1" },
      { Name: "Tor", Budget: 200 },
      { Name: "Zaun" },
    ]);
    expect(entriesOf(tables.Ausleihen!)).toEqual([
      { Titel: "Bohrer", Offen: false, Seite: "https://quelle.test/1" },
      { Titel: "Säge" },
    ]);
    expect(entriesOf(tables.Geräte!)[0]).toEqual({
      Nummer: 1,
      Bild: "Bild.jpg (https://quelle.test/bild)",
      Sterne: "4",
      Seit: "2026-01-31",
    });
    expect(linksOf(base)).toEqual(
      [
        "Projekte: Verein > Dach",
        "Projekte: Verein > Tor",
        "Leute: Dach > CD",
        "Leute: Dach > AB",
        "Leute: Tor > AB",
        "Leute: Zaun > EF",
        "Leitung: CD > AB",
        "Leitung: EF > GH",
        "Teile: 1 > 2",
        "Teile: 1 > 3",
        "Teile: 2 > 1",
        "Gerät: Bohrer > 1",
        "Gerät: Säge > 1",
        "Für: Bohrer > Tor",
        "Für: Bohrer > Dach",
      ].sort(),
    );

    // What is read through links, and the order of the links.
    const read = async (table: string, field: string) => {
      const { id } = fieldsOf(tables[table]!).find((f) => f.name === field)!;
      const { data } = await ok<
        Listed<{ name: string; values: Record<string, unknown> }>
      >(
        await send(
          "GET",
          `/api/v1/bases/${base}/tables/${tables[table]}/entries?fields=name,values.${id}`,
        ),
      );
      return data.map(({ values }) => values?.[id] ?? null);
    };
    expect((await read("Kunden", "Umsatz"))[0]).toBe(500);
    expect((await read("Ausleihen", "Budgets"))[0]).toEqual([200, 300]);
  });

  it("change nothing when they are imported once more", async () => {
    const own = await prepare(base, workshop());
    expect(own.summary).toMatchObject({
      same: ENTRIES,
      new: 0,
      different: 0,
      invalid: 0,
      newTables: 0,
      newFields: 0,
      newOptions: 0,
      needsManage: false,
    });
    const before = stateOf(base);
    const done = await execute(own);
    expect(done.execution).toMatchObject({ unchanged: ENTRIES, created: 0 });
    expectComplete(done, ENTRIES);
    expect(stateOf(base)).toBe(before);
  });

  it("show what somebody changed since then and keep it", async () => {
    const field = fieldsOf(tables.Projekte!).find((f) => f.name === "Budget")!;
    const entry = sql(
      `SELECT entry_id FROM app.base_import_origin WHERE base_id = '${base}' AND origin_table = 'p' AND origin_id = 'p2'`,
    );
    await changeEntry(base, tables.Projekte!, entry, { [field.id]: 999 });
    const own = await prepare(base, workshop());
    expect(own.summary).toMatchObject({ same: ENTRIES - 1, different: 1 });
    const before = stateOf(base);
    const done = await execute(own);
    expect(stateOf(base)).toBe(before);
    expect(done.reconciliation).toMatchObject({
      entries: { different: 1, base: ENTRIES },
    });
    const { data } = await ok<
      Listed<{ id: string; changes: { field: string; oldValue: unknown }[] }>
    >(
      await send(
        "GET",
        `${path(own.id)}/reconciliation?outcome=different&fields=id,changes`,
      ),
    );
    expect(data).toMatchObject([
      {
        id: "p2",
        changes: [{ field: "Budget", oldValue: 999, newValue: 200 }],
      },
    ]);
  });
});

describe("an entry that somebody deleted", () => {
  const source = () =>
    fileOf("geloescht", [
      {
        id: "g",
        name: "Geräte",
        fields: [text("Name"), link("Teile", "g", true)],
        entries: [
          { id: "g1", values: { Name: "Bohrer", Teile: ["g2"] } },
          { id: "g2", values: { Name: "Akku" } },
        ],
      },
    ]);

  it("neither comes back nor a second time, and is told", async () => {
    const base = newBase();
    expectComplete(await execute(await prepare(base, source())), 2);
    const entries = `/api/v1/bases/${base}/tables/${tablesOf(base).Geräte!}/entries`;
    const id = sql(
      `SELECT entry_id FROM app.base_import_origin WHERE base_id = '${base}' AND origin_id = 'g2'`,
    );
    const remove = async () => {
      const { version } = await ok<{ version: number }>(
        await send("GET", `${entries}/${id}`),
      );
      const { results } = await ok<{ results: { version: number }[] }>(
        await send("POST", `${entries}/delete`, "editor", {
          entries: [{ id, version }],
        }),
      );
      return results[0]!.version;
    };
    // Deleted after the preview, which had found it.
    const seen = await prepare(base, source());
    expect(seen.summary).toMatchObject({ same: 2, new: 0 });
    const version = await remove();
    const before = stateOf(base);
    const late = await execute(seen);
    expect(late.execution).toMatchObject({ skipped: 1, created: 0 });
    // And deleted before.
    const own = await prepare(base, source());
    expect(own.summary).toMatchObject({ skipped: 1, new: 0 });
    const done = await execute(own, "different");
    expect((await executed(own.id)).get("g2")).toMatchObject({
      result: "skipped",
      problems: [{ code: "in_trash", field: null }],
    });
    expect(done.reconciliation).toMatchObject({
      entries: { source: 2, base: 1, missing: 0, skipped: 1 },
      absentEntries: 0,
    });
    expect(stateOf(base)).toBe(before);
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry_with_trash WHERE base_id = '${base}'`,
      ),
    ).toBe("2");

    // Back, it is the one that the import knows.
    await ok(
      await send("POST", `${entries}/restore`, "editor", {
        entries: [{ id, version }],
      }),
    );
    expectComplete(await execute(await prepare(base, source())), 2);
  });
});

describe("overwriting", () => {
  /** Devices that each lend to one, so that a loan can move from one to another. */
  const devices = (
    source: string,
    values: Record<string, { note: string; loans: string[] }>,
  ) =>
    fileOf(source, [
      {
        id: "g",
        name: "Geräte",
        fields: [
          text("Name"),
          text("Notiz"),
          link("Leihen", "a", true, "Gerät"),
        ],
        entries: Object.entries(values).map(([id, { note, loans }]) => ({
          id,
          values: { Name: id, Notiz: note, Leihen: loans },
        })),
      },
      {
        id: "a",
        name: "Leihen",
        fields: [text("Name"), link("Gerät", "g", false, "Leihen")],
        entries: ["a1", "a2"].map((id) => ({ id, values: { Name: id } })),
      },
    ]);

  it("needs the right to manage and an entry that nobody changed", async () => {
    const base = newBase();
    const first = await execute(
      await prepare(
        base,
        devices("ueber", {
          g1: { note: "alt", loans: ["a1"] },
          g2: { note: "alt", loans: ["a2"] },
          g3: { note: "alt", loans: [] },
        }),
      ),
    );
    expect(first.reconciliation!.entries.different).toBe(0);
    const next = devices("ueber", {
      // a1 goes from the first to the second one.
      g1: { note: "neu", loans: [] },
      g2: { note: "neu", loans: ["a1", "a2"] },
      g3: { note: "neu", loans: [] },
    });
    const theirs = await prepare(base, next, "editor");
    await refusal(
      await request(theirs, "different", "editor"),
      403,
      "forbidden",
    );
    // Without it the import only creates, so there is nothing to do.
    const before = stateOf(base);
    expect(
      (await execute(theirs, undefined, "editor")).execution,
    ).toMatchObject({ unchanged: 5 });
    expect(stateOf(base)).toBe(before);

    const own = await prepare(base, next);
    expect(own.summary).toMatchObject({ different: 3, same: 2 });
    const wrong = await refusal(
      await request(own, [
        { table: "g", id: "g1" },
        { table: "a", id: "a1" },
      ]),
      400,
      "invalid_request",
    );
    expect(wrong.field).toBe("overwrite.1");
    const tables = tablesOf(base);
    const name = fieldsOf(tables.Geräte!)[0]!.id;
    const g3 = (await executed(theirs.id, "", "editor")).get("g3")!.entryId!;
    // Not a value that the import would change, and still the entry stays as it is.
    await changeEntry(base, tables.Geräte!, g3, { [name]: "G3" });
    const done = await execute(own, "different");
    expect(done.execution).toMatchObject({
      overwritten: 2,
      unchanged: 3,
      problems: 1,
    });
    const items = await executed(done.id);
    expect(items.get("g3")).toMatchObject({
      result: "unchanged",
      problems: [{ code: "conflict" }],
    });
    expect(entriesOf(tables.Geräte!)).toEqual([
      { Name: "g1", Notiz: "neu" },
      { Name: "g2", Notiz: "neu" },
      { Name: "G3", Notiz: "alt" },
    ]);
    expect(linksOf(base)).toEqual(["Leihen: g2 > a1", "Leihen: g2 > a2"]);
    await refusal(await request(done), 409, "conflict");
  });

  it("leaves a link alone that another entry has", async () => {
    const base = newBase();
    await execute(
      await prepare(
        base,
        devices("vergeben", {
          g1: { note: "", loans: ["a1"] },
          g2: { note: "", loans: [] },
        }),
      ),
    );
    const own = await prepare(
      base,
      devices("vergeben", {
        g1: { note: "", loans: [] },
        g2: { note: "", loans: ["a1", "a2"] },
      }),
    );
    // Only the one that gets it, so the other one keeps it.
    const done = await execute(own, [{ table: "g", id: "g2" }]);
    expect((await executed(done.id, "&problems=true")).get("g2")).toMatchObject(
      {
        result: "overwritten",
        problems: [{ code: "link_taken", field: "Leihen", references: ["a1"] }],
      },
    );
    expect(linksOf(base)).toEqual(["Leihen: g1 > a1", "Leihen: g2 > a2"]);
  });
});

describe("an execution that is interrupted", () => {
  it("goes on after a kill without doubles and gaps", async () => {
    const base = newBase();
    const total = 5000;
    const own = await prepare(
      base,
      fileOf("abbruch", [
        {
          id: "e",
          name: "Einträge",
          fields: [
            text("Name"),
            link("Vorher", "e", false, "Danach"),
            link("Danach", "e", true, "Vorher"),
          ],
          entries: Array.from({ length: total }, (_, i) => ({
            id: `e${i}`,
            values: { Name: `e${i}`, Vorher: i > 0 ? [`e${i - 1}`] : [] },
          })),
        },
      ]),
    );
    await ok(await request(own));
    await waitFor(
      async () =>
        Number(
          sql(`SELECT count(*) FROM app.base_entry WHERE base_id = '${base}'`),
        ),
      (count) => count > 0,
      60_000,
      20,
    );
    let open = 0;
    await withoutWorker("kill", async () => {
      open = Number(
        sql(
          `SELECT count(*) FROM app.base_import_item WHERE import_id = '${own.id}' AND step <> 'done'`,
        ),
      );
      // The same job twice.
      sql(
        `INSERT INTO app.job (type, payload, max_attempts)
         SELECT type, payload, 3 FROM app.job WHERE type = 'base-imports.run' AND status = 'running'`,
      );
    });
    expect(open).toBeGreaterThan(0);
    const done = await settled(own.id);
    expect(done).toMatchObject({
      status: "executed",
      execution: { remaining: 0, created: total, problems: 0 },
      reconciliation: {
        links: { source: total - 1, base: total - 1 },
      },
    });
    expectComplete(done, total);
    const count = (table: string) =>
      sql(`SELECT count(*) FROM app.${table} WHERE base_id = '${base}'`);
    expect(count("base_table")).toBe("1");
    expect(count("base_field")).toBe("3");
    expect(count("base_entry")).toBe(String(total));
    expect(count("base_entry_link")).toBe(String(total - 1));
    expect(
      sql(
        `SELECT count(*) FROM (SELECT o.origin_id, row_number() OVER (ORDER BY e.position) AS n
           FROM app.base_entry e JOIN app.base_import_origin o ON o.entry_id = e.id
          WHERE e.base_id = '${base}') x WHERE x.origin_id <> 'e' || (x.n - 1)`,
      ),
    ).toBe("0");
  });

  it("adds nothing twice when two imports of the same file are executed", async () => {
    const base = newBase();
    const both = [
      await prepare(base, workshop()),
      await prepare(base, workshop()),
    ];
    for (const own of both) await ok(await request(own));
    const [one, two] = [await settled(both[0]!.id), await settled(both[1]!.id)];
    expect(one.execution!.created! + two.execution!.created!).toBe(ENTRIES);
    expectComplete(two, ENTRIES);
    expect(Object.keys(tablesOf(base))).toHaveLength(5);
    expect(
      sql(`SELECT count(*) FROM app.base_entry WHERE base_id = '${base}'`),
    ).toBe(String(ENTRIES));
  });

  it("goes on with what is new when the right to manage is gone", async () => {
    const base = newBase();
    const table = (fields: object[], entries: object[]) => ({
      id: "a",
      name: "A",
      fields: [text("Name"), ...fields],
      entries,
    });
    await execute(
      await prepare(
        base,
        fileOf("rechte", [table([], [{ id: "1", values: { Name: "eins" } }])]),
      ),
    );
    const own = await prepare(
      base,
      fileOf("rechte", [
        table(
          [text("Neu")],
          [
            { id: "1", values: { Name: "anders" } },
            { id: "2", values: { Name: "zwei", Neu: "x" } },
          ],
        ),
        {
          id: "b",
          name: "B",
          fields: [text("Name")],
          entries: [{ id: "1", values: { Name: "b" } }],
        },
      ]),
    );
    await withoutWorker("stop", async () => {
      await ok(await request(own, "different"));
      // A base keeps its last manager.
      setRole(base, "colleague", "project_manager");
      setRole(base, "manager", "project_editor");
    });
    const done = await settled(own.id);
    expect(done).toMatchObject({
      status: "executed",
      execution: { created: 1, unchanged: 1, rejected: 1 },
    });
    expect(
      done.reconciliation!.structure.map((x) => [x.kind, x.source, x.reason]),
    ).toEqual([
      ["field", "Neu", "missing"],
      ["table", "b", "missing"],
      ["field", "Name", "missing"],
    ]);
    const items = await executed(done.id, "&table=a");
    expect(items.get("1")!.problems).toMatchObject([{ code: "forbidden" }]);
    expect(items.get("2")).toMatchObject({
      result: "created",
      problems: [{ code: "not_created", field: "Neu" }],
    });
    const tables = tablesOf(base);
    expect(Object.keys(tables)).toEqual(["A"]);
    expect(entriesOf(tables.A!)).toEqual([{ Name: "eins" }, { Name: "zwei" }]);

    // Who may manage the base again gets the rest with the next import.
    setRole(base, "manager", "project_manager");
    const rest = await execute(
      await prepare(
        base,
        fileOf("rechte", [
          table(
            [text("Neu")],
            [{ id: "2", values: { Name: "zwei", Neu: "x" } }],
          ),
        ]),
      ),
      "different",
    );
    expectComplete(rest, 1);
    // The first one is not in this file any more, and nothing happens to it.
    expect(rest.reconciliation!.absentEntries).toBe(1);
    const absent = await ok<Listed<object>>(
      await send("GET", `${path(rest.id)}/absent-entries`),
    );
    expect(absent.data).toEqual([
      { table: "a", id: "1", entryId: items.get("1")!.entryId },
    ]);
    expect(entriesOf(tables.A!)).toEqual([
      { Name: "eins" },
      { Name: "zwei", Neu: "x" },
    ]);
  });
});

describe("a CSV file", () => {
  const CSV = [
    "Nr;Name;Preis;Gekauft",
    "1;Bohrer;1.234,56;31.12.2026",
    "2;Säge;0,5;1.2.2027",
    "3;Hammer;;",
  ].join("\r\n");
  async function importCsv(base: string, tableName: string): Promise<Import> {
    const own = await ok<Import>(
      await send("POST", `/api/v1/bases/${base}/imports`, "manager", {
        format: "csv",
        source: `csv ${run}`,
      }),
      201,
    );
    await ok(
      await send("POST", `${path(own.id)}/content`, "manager", CSV),
      201,
    );
    const looked = await step(own, "reading");
    const read = await step(looked, "reading", "manager", {
      csv: {
        tableName,
        columns: [
          { column: 1, to: "originId" },
          { column: 2, to: "field" },
          { column: 3, to: "field", type: "number" },
          { column: 4, to: "field", type: "date" },
        ],
      },
    });
    return step(read, "preview");
  }
  const VALUES = [
    { Name: "Bohrer", Preis: 1234.56, Gekauft: "2026-12-31" },
    { Name: "Säge", Preis: 0.5, Gekauft: "2027-02-01" },
    { Name: "Hammer" },
  ];

  it("becomes a new table, once", async () => {
    const base = newBase();
    expectComplete(await execute(await importCsv(base, "Werkzeug")), 3);
    const tables = tablesOf(base);
    expect(entriesOf(tables.Werkzeug!)).toEqual(VALUES);
    expect(
      fieldsOf(tables.Werkzeug!).map(({ name, type }) => `${name} ${type}`),
    ).toEqual(["Name text", "Preis number", "Gekauft date"]);
    const again = await importCsv(base, "Werkzeug");
    const before = stateOf(base);
    await execute(again);
    expect(stateOf(base)).toBe(before);
  });

  it("goes into a table that is there, without its defaults", async () => {
    const base = newBase();
    const table = randomUUID();
    admin(`INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${ws.own}', '${base}', 'Lager', 1);
INSERT INTO app.base_field (workspace_id, base_id, table_id, name, type, position, number_format, default_value) VALUES
  ('${ws.own}', '${base}', '${table}', 'Name', 'text', 1, NULL, NULL),
  ('${ws.own}', '${base}', '${table}', 'Preis', 'number', 2, 'plain', '7'),
  ('${ws.own}', '${base}', '${table}', 'Ort', 'text', 3, NULL, '"Halle"'),
  ('${ws.own}', '${base}', '${table}', 'Gekauft', 'date', 4, NULL, NULL);`);
    const own = await importCsv(base, "Lager");
    expect(own.summary).toMatchObject({ new: 3, needsManage: false });
    expectComplete(await execute(own), 3);
    expect(tablesOf(base)).toEqual({ Lager: table });
    expect(entriesOf(table)).toEqual(VALUES);
  });
});

describe("rights", () => {
  it("gives the execution to whoever made the import alone", async () => {
    const base = newBase();
    const file = fileOf("eigen", [
      {
        id: "a",
        name: "A",
        fields: [text("Name")],
        entries: [{ id: "1", values: { Name: "eins" } }],
      },
    ]);
    // Adding a table needs more than editing.
    const theirs = await prepare(base, file, "editor");
    await refusal(await request(theirs, undefined, "editor"), 403, "forbidden");
    expect((await get(theirs.id, "editor")).status).toBe("previewed");

    const own = await prepare(base, file);
    const refused = async (who: Name) => {
      forgetRequests();
      for (const response of [
        await request(own, undefined, who),
        await request(own, "different", who),
        await send("GET", `${path(own.id)}/execution`, who),
        await send("GET", `${path(own.id)}/reconciliation`, who),
        await send("GET", `${path(own.id)}/absent-entries`, who),
      ]) {
        await refusal(response, 404, "not_found");
      }
    };
    for (const who of names) if (who !== "manager") await refused(who);
    expect(
      sql(`SELECT count(*) FROM app.base_table WHERE base_id = '${base}'`),
    ).toBe("0");
    await refusal(
      await request({ id: own.id, version: own.version - 1 }),
      409,
      "version_conflict",
    );
    await execute(own);
    for (const who of names) if (who !== "manager") await refused(who);

    // One who edits goes on from what the manager imported, because it counts for the base.
    const more = structuredClone(file);
    (more.tables[0] as { entries: object[] }).entries.push({
      id: "2",
      values: { Name: "zwei" },
    });
    const next = await prepare(base, more, "colleague");
    expect(next.summary).toMatchObject({ same: 1, new: 1, needsManage: false });
    expect(
      (await execute(next, undefined, "colleague")).execution,
    ).toMatchObject({ created: 1, unchanged: 1 });
  });

  it("stops in an archived base and goes on when it is back", async () => {
    const base = newBase();
    const own = await prepare(
      base,
      fileOf("archiv", [
        {
          id: "a",
          name: "A",
          fields: [text("Name")],
          entries: [{ id: "1", values: { Name: "eins" } }],
        },
      ]),
    );
    const archive = (at: string) =>
      sql(`UPDATE app.base SET archived_at = ${at} WHERE id = '${base}'`);
    archive("now()");
    await refusal(await request(own), 409, "base_archived");
    archive("NULL");
    await withoutWorker("stop", async () => {
      await ok(await request(own));
      archive("now()");
    });
    const stopped = await settled(own.id);
    expect(stopped).toMatchObject({
      status: "failed",
      errorCode: "base_archived",
      execution: { remaining: 1 },
    });
    archive("NULL");
    expectComplete(await execute(stopped), 1);
  });
});

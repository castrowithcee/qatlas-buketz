import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Imports into bases, from the upload to the preview: through the API and the worker of the stack,
// and the policies of their tables. Everything else is created and removed with SQL, so the stack
// stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the base
  "editor", // edits it
  "colleague", // likewise
  "reader", // reads it
  "member", // member of the workspace without a role in the base
  "outsider", // manages a base of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const newToken = () => ({ id: randomUUID(), ...createApiTokenValue() });
const tokens = byName(newToken);
// All three of the editor.
const second = newToken();
const limited = newToken(); // for the other base only
const readOnly = newToken();
const ws = { own: randomUUID(), other: randomUUID() };
const base = randomUUID();
const otherBase = randomUUID(); // the editor edits it as well
const archived = randomUUID();
const foreignBase = randomUUID();
const tables = { devices: randomUUID(), foreign: randomUUID() };
const fields = {
  name: randomUUID(),
  price: randomUUID(),
  state: randomUUID(),
  parts: randomUUID(),
};
const options = { good: randomUUID(), old: randomUUID() };
const entries = {
  drill: randomUUID(),
  saw: randomUUID(),
  battery: randomUUID(),
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
/** Must appear in no log and in no stored answer. */
const SECRET = `Vertraulich ${run}`;
const SOURCE = `quelle:${run}`;

type Who = Name | { token: string };
const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who: Who = "editor",
  body?: object | string,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${typeof who === "string" ? tokens[who].token : who.token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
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

type Import = {
  id: string;
  status: string;
  errorCode: string | null;
  error: { path: string; message: string } | null;
  source: string | null;
  tableCount: number | null;
  entryCount: number | null;
  linkCount: number | null;
  version: number;
  ignored: string[] | null;
  notImported: string[] | null;
  csv: {
    delimiter: string;
    decimalSeparator: string;
    columns: { name: string; to: string; type: string }[];
    missingOriginId: boolean | null;
    skippedRows: number | null;
  } | null;
  summary: (Record<string, number> & { needsManage: boolean }) | null;
};
type Item = {
  table: string;
  id: string;
  title: string;
  outcome: string;
  entryId: string | null;
  changes: { field: string; oldValue: unknown; newValue: unknown }[];
  exceptions: { field: string; reason: string; value: unknown }[];
};
type Mapped = {
  kind: string;
  table: string | null;
  source: string;
  action: string;
  target: string | null;
  because: string;
  notices: string[];
  newDescription: string | null;
};
type Listed<T> = { data: T[]; nextCursor: string | null; version: number };

const importsOf = (id: string = base) => `/api/v1/bases/${id}/imports`;
const path = (id: string) => `/api/v1/base-imports/${id}`;
const against = (version: number) => ({ "If-Match": `"${version}"` });
const begin = async (
  body: object = { format: "qatlas-one-base" },
  who?: Who,
  to?: string,
): Promise<Import> => ok(await send("POST", importsOf(to), who, body), 201);
const upload = (id: string, content: object | string, who?: Who) =>
  send("POST", `${path(id)}/content`, who, content);
const get = async (id: string, who?: Who): Promise<Import> =>
  ok(await send("GET", path(id), who));
/** Requests a step of the worker and waits for its end. */
async function work(
  { id, version }: { id: string; version: number },
  step: "reading" | "preview",
  body?: object,
  who: Who = "editor",
): Promise<Import> {
  await ok(
    await send("POST", `${path(id)}/${step}`, who, body, against(version)),
  );
  await waitFor(
    async () => sql(`SELECT status FROM app.base_import WHERE id = '${id}'`),
    (status) => !["reading", "previewing"].includes(status),
    90_000,
    500,
  );
  return get(id, who);
}
async function read(content: object | string, who?: Who): Promise<Import> {
  const own = await begin(undefined, who);
  await ok(await upload(own.id, content, who), 201);
  return work(own, "reading", undefined, who);
}
const preview = async (id: string, query = "", who?: Who) =>
  ok<Listed<Item>>(
    await send(
      "GET",
      `${path(id)}/preview?limit=100&fields=table,id,title,outcome,entryId,changes,exceptions${query}`,
      who,
    ),
  );
const mapping = async (id: string, query = "", who?: Who) =>
  ok<Listed<Mapped>>(
    await send("GET", `${path(id)}/mapping?limit=100${query}`, who),
  );

/** Runs statements of the runtime role as the account, or for no account at all. */
const acting = (who: Name | null, statements: string, token = "") =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${who ? ids[who] : ""}', true) \\g /dev/null
SELECT set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${statements}
COMMIT;`,
  );
/** Everything in the base, to see that nothing changed. */
const stateOfBase = () =>
  sql(`SELECT string_agg(x, ';' ORDER BY x) FROM (
    SELECT t::text FROM app.base_table t WHERE base_id = '${base}'
    UNION ALL SELECT f::text FROM app.base_field f WHERE base_id = '${base}'
    UNION ALL SELECT o::text FROM app.base_field_option o WHERE base_id = '${base}'
    UNION ALL SELECT e::text FROM app.base_entry e WHERE base_id = '${base}'
    UNION ALL SELECT l::text FROM app.base_entry_link l WHERE base_id = '${base}') s(x)`);

/** A base with two tables that link to each other, of which "Geräte" is there already. */
const file = () => ({
  format: "qatlas-one-base",
  formatVersion: 1,
  source: SOURCE,
  base: { name: "Werkstatt" },
  persons: [
    { id: "p1", name: "colleague" },
    { id: "p2", name: "Niemand" },
  ],
  tables: [
    {
      id: "g",
      name: "Geräte",
      views: [{ id: "v" }],
      width: 3,
      fields: [
        { id: "n", name: "Bezeichnung", type: "text" },
        { id: "p", name: "Preis", type: "number" },
        {
          id: "z",
          name: "Zustand",
          type: "single_select",
          options: [
            { id: "1", name: "Gut" },
            { id: "2", name: "Neu" },
          ],
        },
        {
          id: "t",
          name: "Teile",
          type: "link",
          link: { kind: "entry", multiple: true, table: "g" },
        },
        {
          id: "l",
          name: "Ausleihen",
          type: "link",
          link: { kind: "entry", multiple: true, table: "a", otherSide: "g" },
        },
        { id: "w", name: "Wer", type: "person" },
        { id: "f", name: "Summe", type: "number", formula: "{Preis} * 2" },
      ],
      entries: [
        {
          id: "g1",
          values: {
            n: "Bohrer",
            p: 10,
            z: "1",
            t: ["g3"],
            l: ["a1"],
            w: "p1",
            f: 20,
          },
        },
        { id: "g2", values: { n: "Säge", p: 20 } },
        { id: "g3", values: { n: "Akku" } },
        {
          id: "g4",
          values: { n: SECRET, p: "viel", z: "2", t: ["weg", "g2"], w: "p2" },
        },
      ],
    },
    {
      id: "a",
      name: "Ausleihen",
      fields: [
        { id: "n", name: "Wer", type: "text" },
        {
          id: "g",
          name: "Gerät",
          type: "link",
          link: { kind: "entry", multiple: false, table: "g", otherSide: "l" },
        },
      ],
      entries: [
        { id: "a1", values: { n: "Verein" } },
        { id: "a2", values: { n: "Nachbar", g: ["g2"] } },
      ],
    },
  ],
});

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const inBase = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', 'base', '${ids[n]}', ${role(key)})`;
  const field = (
    id: string,
    name: string,
    type: string,
    position: number,
    more = "NULL, NULL",
  ) =>
    `('${id}', '${ws.own}', '${base}', '${tables.devices}', '${name}', '${type}', ${position}, ${more})`;
  const entry = (id: string, position: number, doc: object) =>
    `('${id}', '${ws.own}', '${base}', '${tables.devices}', '${JSON.stringify(doc)}', ${position})`;
  const origin = (
    kind: string,
    table: string,
    ofField: string,
    id: string,
    column: string,
    target: string,
  ) =>
    `INSERT INTO app.base_import_origin (workspace_id, base_id, source, kind, origin_table, origin_field, origin_id, ${column})
  VALUES ('${ws.own}', '${base}', '${SOURCE}', '${kind}', '${table}', '${ofField}', '${id}', '${target}');`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-basenimport-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Basenimport 1 ${run}'), ('${ws.other}', 'Basenimport 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .map(
      (n) =>
        `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`,
    )
    .join(",")};
BEGIN;
INSERT INTO app.base (id, workspace_id, name) VALUES
  ('${base}', '${ws.own}', 'B'), ('${otherBase}', '${ws.own}', 'O'), ('${archived}', '${ws.own}', 'A'),
  ('${foreignBase}', '${ws.other}', 'F');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    inBase(base, ws.own, "manager", "project_manager"),
    inBase(base, ws.own, "editor", "project_editor"),
    inBase(base, ws.own, "colleague", "project_editor"),
    inBase(base, ws.own, "reader", "project_viewer"),
    inBase(otherBase, ws.own, "editor", "project_editor"),
    inBase(archived, ws.own, "editor", "project_editor"),
    inBase(foreignBase, ws.other, "outsider", "project_manager"),
  ].join(",")};
COMMIT;
UPDATE app.base SET archived_at = now() WHERE id = '${archived}';
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES
  ('${tables.devices}', '${ws.own}', '${base}', 'Werkzeug', 1),
  ('${tables.foreign}', '${ws.other}', '${foreignBase}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format, multiple) VALUES
  ${[
    field(fields.name, "Bezeichnung", "text", 1),
    field(fields.price, "Preis", "number", 2, "'plain', NULL"),
    field(fields.state, "Zustand", "single_select", 3),
    field(fields.parts, "Teile", "link", 4, "NULL, true"),
  ].join(",")};
INSERT INTO app.base_link (field_id, workspace_id, base_id, table_id, target_base_id, target_table_id)
  VALUES ('${fields.parts}', '${ws.own}', '${base}', '${tables.devices}', '${base}', '${tables.devices}');
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position) VALUES
  ('${options.good}', '${ws.own}', '${base}', '${tables.devices}', '${fields.state}', 'Gut', 'green', 1),
  ('${options.old}', '${ws.own}', '${base}', '${tables.devices}', '${fields.state}', 'Alt', 'gray', 2);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ${[
    entry(entries.drill, 1, {
      [fields.name]: "Bohrer",
      [fields.price]: 10,
      [fields.state]: options.good,
    }),
    entry(entries.saw, 2, { [fields.name]: "Säge", [fields.price]: 15 }),
    entry(entries.battery, 3, { [fields.name]: "Akku" }),
  ].join(",")};
INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_base_id, target_entry_id, position, target_position)
  VALUES ('${fields.parts}', '${base}', '${entries.drill}', '${base}', '${entries.battery}', 1, 1);
${origin("table", "", "", "g", "table_id", tables.devices)}
${origin("field", "g", "", "n", "field_id", fields.name)}
${origin("option", "g", "z", "1", "option_id", options.good)}
${origin("entry", "g", "", "g1", "entry_id", entries.drill)}
${origin("entry", "g", "", "g2", "entry_id", entries.saw)}
${origin("entry", "g", "", "g3", "entry_id", entries.battery)}
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${[
    ...names.map((n) => [ids[n], tokens[n], "false, NULL, NULL"] as const),
    [ids.editor, second, "false, NULL, NULL"] as const,
    [ids.editor, limited, `false, '{}', '{${otherBase}}'`] as const,
    [ids.editor, readOnly, "true, NULL, NULL"] as const,
  ]
    .map(
      ([user, token, scope]) =>
        `('${token.id}', '${user}', 'basenimport ${run}', '${token.hash}', '${token.displayPrefix}', ${scope})`,
    )
    .join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

const forgetRequests = () =>
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
beforeEach(() => {
  forgetRequests();
});

const cleanStorage = async () => {
  sql("UPDATE app.file_removal SET due_at = now()");
  psql("buketz_app", "INSERT INTO job (type) VALUES ('files.cleanup')");
  await waitFor(
    async () => sql("SELECT count(*) FROM app.file_removal"),
    (count) => count === "0",
    30_000,
    500,
  );
};
afterAll(async () => {
  forgetRequests();
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
  // Leaves no content behind for the tests that count the storage.
  await cleanStorage();
});

describe("a file in the open format", () => {
  it("is read and previewed without a change in the base", async () => {
    const before = stateOfBase();
    const own = await read(file());
    expect(own).toMatchObject({
      status: "read",
      source: SOURCE,
      tableCount: 2,
      entryCount: 6,
      // a1 is only named from the other end.
      linkCount: 5,
      ignored: ["tables.width"],
      notImported: ["tables.views"],
      summary: null,
    });
    expect(
      sql(
        `SELECT count(*) FROM app.base_import_content WHERE import_id = '${own.id}'`,
      ),
    ).toBe("0");

    const { data: mapped } = await mapping(own.id);
    const of = (kind: string, table: string | null, source: string) =>
      mapped.find(
        (one) =>
          one.kind === kind && one.table === table && one.source === source,
      )!;
    // By origin, although the table has another name.
    expect(of("table", null, "g")).toMatchObject({
      action: "existing",
      target: tables.devices,
      because: "origin",
    });
    expect(of("field", "g", "p")).toMatchObject({
      target: fields.price,
      because: "name",
    });
    expect(of("field", "g", "t").target).toBe(fields.parts);
    expect(of("option", "g", "1")).toMatchObject({
      target: options.good,
      because: "origin",
    });
    expect(of("option", "g", "2").action).toBe("new");
    expect(of("field", "g", "f")).toMatchObject({
      action: "new",
      notices: ["formula"],
      newDescription: "Formel in der Quelle: {Preis} * 2",
    });
    expect(of("person", null, "p1").target).toBe(ids.colleague);
    expect(of("person", null, "p2").action).toBe("skip");
    expect((await mapping(own.id, "&kind=table&action=new")).data).toHaveLength(
      1,
    );

    const done = await work(own, "preview");
    expect(done).toMatchObject({
      status: "previewed",
      summary: {
        new: 3,
        different: 2,
        same: 1,
        invalid: 0,
        newTables: 1,
        newOptions: 1,
        needsManage: true,
      },
    });
    const { data } = await preview(own.id);
    const items = new Map(data.map((item) => [item.id, item]));
    expect(items.get("g1")).toMatchObject({
      outcome: "different",
      entryId: entries.drill,
      changes: [
        // From the one side alone, and the other one says nothing.
        { field: "l", oldValue: null, newValue: [{ originId: "a1" }] },
        { field: "w", oldValue: null, newValue: ids.colleague },
        { field: "f", oldValue: null, newValue: "20" },
      ],
      exceptions: [],
    });
    expect(items.get("g2")).toMatchObject({
      changes: [{ field: "p", oldValue: 15, newValue: 20 }],
    });
    expect(items.get("g3")!.outcome).toBe("same");
    expect(items.get("g4")).toMatchObject({
      title: SECRET,
      outcome: "new",
      exceptions: [
        { field: "p", reason: "invalid_value", value: "viel" },
        { field: "t", reason: "missing_link", value: "weg" },
        { field: "w", reason: "not_mapped", value: "Niemand" },
      ],
    });
    expect((await preview(own.id, "&exceptions=true")).data).toHaveLength(1);
    expect((await preview(own.id, "&table=a&outcome=new")).data).toHaveLength(
      2,
    );
    const first = await ok<Listed<Item>>(
      await send("GET", `${path(own.id)}/preview?limit=5`),
    );
    const next = await ok<Listed<Item>>(
      await send(
        "GET",
        `${path(own.id)}/preview?limit=5&cursor=${first.nextCursor}`,
      ),
    );
    expect([...first.data, ...next.data].map(({ id }) => id)).toEqual(
      data.map(({ id }) => id),
    );
    expect(next.nextCursor).toBeNull();
    expect(stateOfBase()).toBe(before);
  });

  it("follows the decisions, and one ends the preview", async () => {
    const own = await work(await read(file()), "preview");
    const decided = await ok<Import>(
      await send("PATCH", `${path(own.id)}/mapping`, "editor", {
        version: own.version,
        entries: [
          { kind: "table", source: "a", action: "skip" },
          { kind: "field", table: "g", source: "f", action: "skip" },
          { kind: "field", table: "g", source: "w", action: "skip" },
          {
            kind: "option",
            table: "g",
            field: "z",
            source: "2",
            action: "existing",
            target: options.old,
          },
        ],
      }),
    );
    expect(decided.status).toBe("read");
    // The answer is kept for repetitions.
    expect(decided).not.toHaveProperty("source");
    await refusal(
      await send("GET", `${path(own.id)}/preview`),
      409,
      "conflict",
    );
    await refusal(
      await send("PATCH", `${path(own.id)}/mapping`, "editor", {
        version: own.version,
        entries: [{ kind: "table", source: "a", action: "new" }],
      }),
      409,
      "version_conflict",
    );
    const wrong = await refusal(
      await send("PATCH", `${path(own.id)}/mapping`, "editor", {
        version: decided.version,
        entries: [
          {
            kind: "table",
            source: "g",
            action: "existing",
            // The same as for one that does not exist.
            target: tables.foreign,
          },
        ],
      }),
      400,
      "invalid_request",
    );
    expect(wrong.field).toBe("entries.0.target");
    const done = await work(decided, "preview");
    expect(done.summary).toMatchObject({
      new: 1,
      same: 2,
      different: 1,
      skipped: 2,
      newTables: 0,
      newFields: 0,
      newOptions: 0,
      needsManage: false,
    });
  });

  it("is refused where it is wrong, without a word in the logs", async () => {
    const failed = async (content: object | string) => {
      const { status, errorCode, error, entryCount } = await read(content);
      expect(status).toBe("failed");
      expect(entryCount).toBeNull();
      return [errorCode, error?.path];
    };
    expect(await failed(`{"a": "${SECRET}`)).toEqual(["invalid_json", ""]);
    expect(await failed({ format: SECRET })).toEqual([
      "invalid_format",
      "format",
    ]);
    expect(await failed({ ...file(), formatVersion: 2 })).toEqual([
      "format_newer",
      undefined,
    ]);
    const twice = file();
    twice.tables[0]!.entries[3]!.id = "g1";
    expect(await failed(twice)).toEqual([
      "invalid_format",
      "tables.0.entries.3.id",
    ]);
    const logs = compose(["logs", "--no-color", "app", "worker"]);
    expect(logs).not.toContain(SECRET);
    expect(
      sql(
        `SELECT count(*) FROM app.idempotency_key WHERE response_body::text LIKE '%${SECRET}%'`,
      ),
    ).toBe("0");
  });
});

describe("a CSV file", () => {
  const CSV = [
    "ID;Name;Preis;Gekauft;Aktiv;Rest",
    "1;Bohrer;1.234,56;31.12.2026;Ja;y",
    "2;Säge;0,5;1.2.2027;Nein;y",
    "3;Hammer",
    "2;Zange;3;;;y",
    "4;Feile;5;;;y",
  ].join("\r\n");

  it("is looked at, read with chosen columns and read again in another way", async () => {
    const own = await begin({ format: "csv", source: `csv ${run}` });
    await refusal(
      await send(
        "POST",
        `${path(own.id)}/reading`,
        "editor",
        undefined,
        against(own.version),
      ),
      409,
      "conflict",
    );
    await ok(await upload(own.id, `\ufeff${CSV}`), 201);
    const looked = await work(own, "reading");
    expect(looked).toMatchObject({
      status: "analyzed",
      csv: { delimiter: ";", decimalSeparator: ",", skippedRows: null },
    });
    expect(looked.csv!.columns.map(({ to, type }) => `${to} ${type}`)).toEqual([
      // Two rows have the same, so it is no id by itself.
      "field number",
      "field text",
      "field number",
      "field date",
      "field checkbox",
      "field single_select",
    ]);
    await refusal(
      await send("GET", `${path(own.id)}/mapping`),
      409,
      "conflict",
    );

    const columns = [
      { column: 1, to: "originId" },
      { column: 2, to: "field" },
      { column: 3, to: "field", type: "number" },
      { column: 4, to: "field", type: "date" },
    ];
    const was = await work(looked, "reading", {
      csv: { tableName: "Werkzeug", columns },
    });
    expect(was).toMatchObject({
      status: "read",
      entryCount: 3,
      csv: { missingOriginId: false, skippedRows: 2 },
    });
    const { data: skipped } = await ok<Listed<{ line: number }>>(
      await send("GET", `${path(own.id)}/skipped-rows`),
    );
    expect(skipped.map(({ line }) => line)).toEqual([4, 5]);
    // Nothing of this source is there, so the table goes by its name.
    expect((await mapping(own.id, "&kind=table")).data).toMatchObject([
      { source: "csv", target: tables.devices, because: "name" },
    ]);
    const done = await work(was, "preview");
    expect(done.summary).toMatchObject({ new: 3, newFields: 2 });

    const again = await work(done, "reading", {
      csv: { columns: columns.slice(1) },
    });
    expect(again).toMatchObject({
      status: "read",
      entryCount: 4,
      summary: null,
      csv: { missingOriginId: true, skippedRows: 1 },
    });
  });

  it("is refused with its place when it cannot be read", async () => {
    const own = await begin({ format: "csv", source: `kaputt ${run}` });
    await ok(await upload(own.id, 'a;b\n1;"offen'), 201);
    expect(await work(own, "reading")).toMatchObject({
      status: "failed",
      errorCode: "invalid_csv",
      error: { path: "file" },
    });
  });
});

describe("rights", () => {
  it("needs the right to edit in the base, and hides it from everybody else", async () => {
    const body = { format: "qatlas-one-base" };
    for (const [who, status, code] of [
      ["reader", 403, "forbidden"],
      ["member", 404, "not_found"],
      ["outsider", 404, "not_found"],
      [{ token: limited.token }, 404, "not_found"],
    ] as const) {
      await refusal(await send("POST", importsOf(), who, body), status, code);
      await refusal(await send("GET", importsOf(), who), status, code);
    }
    await refusal(
      await send("POST", importsOf(), { token: readOnly.token }, body),
      403,
      "token_read_only",
    );
    await refusal(
      await send("POST", importsOf(archived), "editor", body),
      409,
      "base_archived",
    );
  });

  it("belongs to the account with the token alone", async () => {
    const own = await work(await read(file()), "preview");
    const listed = await ok<{ data: Import[] }>(
      await send("GET", importsOf(), "editor"),
    );
    expect(listed.data.map(({ id }) => id)).toContain(own.id);
    const others: Who[] = [
      "manager",
      "colleague",
      "reader",
      "member",
      "outsider",
      { token: second.token },
      { token: limited.token },
    ];
    for (const who of others) {
      forgetRequests();
      const version = against(own.version);
      for (const response of [
        await send("GET", path(own.id), who),
        await send("GET", `${path(own.id)}/mapping`, who),
        await send("GET", `${path(own.id)}/preview`, who),
        await send("GET", `${path(own.id)}/skipped-rows`, who),
        await upload(own.id, file(), who),
        await send("POST", `${path(own.id)}/reading`, who, undefined, version),
        await send("POST", `${path(own.id)}/preview`, who, undefined, version),
        await send(
          "PATCH",
          `${path(own.id)}/mapping`,
          who,
          { entries: [{ kind: "table", source: "g", action: "skip" }] },
          version,
        ),
        await send("DELETE", path(own.id), who, undefined, version),
      ]) {
        await refusal(response, 404, "not_found");
      }
    }
    const theirs = await ok<{ data: Import[] }>(
      await send("GET", importsOf(), "colleague"),
    );
    expect(theirs.data).toEqual([]);
    expect((await get(own.id)).version).toBe(own.version);
  });

  it("holds in the database for the runtime role", async () => {
    const own = await read(file());
    const counted = ["base_import", "base_import_item", "base_import_link"].map(
      (name) => `(SELECT count(*) FROM ${name})`,
    );
    const seen = `SELECT ${counted.join(" + ")};`;
    for (const who of ["manager", "colleague", "outsider"] as const) {
      expect(acting(who, seen)).toBe("0");
    }
    // In person the account is somebody else than with its token.
    expect(acting("editor", seen)).toBe("0");
    expect(acting(null, seen)).toBe("0");
    expect(Number(acting("editor", seen, tokens.editor.id))).toBeGreaterThan(
      10,
    );
    const origins = `SELECT count(*) FROM base_import_origin WHERE base_id = '${base}';`;
    expect(acting("editor", origins)).toBe("6");
    for (const who of ["reader", "member", "outsider"] as const) {
      expect(acting(who, origins)).toBe("0");
    }
    const insert = (to: string, table: string, workspace: string) =>
      `INSERT INTO base_import_origin (workspace_id, base_id, source, kind, origin_id, table_id)
         VALUES ('${workspace}', '${to}', 'x', 'table', 'x', '${table}');`;
    const refused = /violates row-level security/;
    // Of another base, and into a base that the account only reads.
    expect(acting("editor", insert(base, tables.foreign, ws.own))).toMatch(
      refused,
    );
    expect(acting("reader", insert(base, tables.devices, ws.own))).toMatch(
      refused,
    );
    expect(
      acting(
        "colleague",
        `INSERT INTO base_import (workspace_id, base_id, created_by, format)
           VALUES ('${ws.own}', '${base}', '${ids.editor}', 'qatlas-one-base');`,
      ),
    ).toMatch(refused);
    await ok(await send("GET", path(own.id)));
  });

  it("ends the work when the right is gone meanwhile", async () => {
    const own = await read(file(), "colleague");
    psqlSession(
      "postgres",
      `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer')
        WHERE place_id = '${base}' AND user_id = '${ids.colleague}';`,
    );
    await refusal(
      await send(
        "POST",
        `${path(own.id)}/preview`,
        "colleague",
        undefined,
        against(own.version),
      ),
      404,
      "not_found",
    );
    psqlSession(
      "postgres",
      `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor')
        WHERE place_id = '${base}' AND user_id = '${ids.colleague}';`,
    );
    expect((await get(own.id, "colleague")).status).toBe("read");
  });
});

describe("the end of an import", () => {
  it("takes the content along when it is discarded or its time is over", async () => {
    const [kept, late] = [await begin(), await begin()];
    const keys: string[] = [];
    for (const { id } of [kept, late]) {
      await ok(await upload(id, file()), 201);
      // Another one takes its place.
      await ok(await upload(id, file()), 201);
      keys.push(
        sql(
          `SELECT storage_key FROM app.base_import_content WHERE import_id = '${id}'`,
        ),
      );
    }
    const answer = await send(
      "DELETE",
      path(kept.id),
      "editor",
      undefined,
      against(kept.version),
    );
    expect(answer.status).toBe(204);
    sql(
      `UPDATE app.base_import SET expires_at = now() - interval '1 minute' WHERE id = '${late.id}'`,
    );
    psql("buketz_app", "INSERT INTO job (type) VALUES ('imports.cleanup')");
    await waitFor(
      async () =>
        sql(`SELECT count(*) FROM app.base_import WHERE id = '${late.id}'`),
      (count) => count === "0",
      30_000,
      500,
    );
    await refusal(await send("GET", path(late.id)), 404, "not_found");
    await cleanStorage();
    for (const key of keys) {
      expect(
        compose([
          "exec",
          "-T",
          "app",
          "sh",
          "-c",
          `[ -f /data/files/${key} ] && echo yes || echo no`,
        ]).trim(),
      ).toBe("no");
    }
  });

  it("keeps nothing of an object that is gone", () => {
    const count = () =>
      sql(
        `SELECT count(*) FROM app.base_import_origin WHERE base_id = '${base}'`,
      );
    const before = Number(count());
    psqlSession(
      "postgres",
      `DELETE FROM app.base_entry WHERE id = '${entries.saw}';`,
    );
    expect(Number(count())).toBe(before - 1);
  });
});

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { zip } from "@/reader/test-files";
import {
  baseUrl,
  filesScanned,
  killWorker,
  psql,
  psqlSession,
  startWorker,
  waitFor,
} from "./stack";
import { unpacked } from "./unpacked";

// Formulas, lookups and saved views in the archive of a base, through the API and the worker of the stack. Files are
// in uebernahme-bases-archiv.test.ts. Every test has a base of its own.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the bases
  "colleague", // edits them
  "reader", // reads them
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const list = (text: string) => sql(text).split("\n").filter(Boolean);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

const send = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  who: Name = "manager",
  body?: object,
  version?: number,
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
    },
    body: Buffer.isBuffer(body)
      ? new Uint8Array(body)
      : body && JSON.stringify(body),
  });
async function ok<T>(
  answer: Response | Promise<Response>,
  status = 200,
): Promise<T> {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}

type Listed<T> = { data: T[] };
type Import = {
  id: string;
  status: string;
  errorCode: string | null;
  version: number;
  ignored: string[];
  notImported: string[];
  summary: Record<string, number | boolean> | null;
  execution: Record<string, number> | null;
  reconciliation: Record<string, unknown> | null;
};
type Mapped = {
  kind: string;
  source: string;
  action: string;
  type: string | null;
  notices: string[];
  newDescription: string | null;
};
type Item = {
  id: string;
  outcome: string;
  exceptions: { field: string | null; reason: string; value: unknown }[];
};

const path = (id: string) => `/base-imports/${id}`;
async function settled(id: string, who?: Name): Promise<Import> {
  await waitFor(
    async () => sql(`SELECT status FROM app.base_import WHERE id = '${id}'`),
    (status) => !["reading", "previewing", "executing"].includes(status),
    100_000,
    200,
  );
  return ok(send("GET", path(id), who));
}
async function step(
  { id, version }: Pick<Import, "id" | "version">,
  name: "reading" | "preview" | "execution",
  who?: Name,
  body?: object,
): Promise<Import> {
  await ok(send("POST", `${path(id)}/${name}`, who, body, version));
  return settled(id, who);
}
/** decide: ids of fields in the source that are left out. */
async function prepare(
  base: string,
  archive: Buffer,
  who?: Name,
  leaveOut: { table: string; source: string }[] = [],
) {
  const own = await ok<Import>(
    send("POST", `/bases/${base}/imports`, who, { format: "qatlas-one-base" }),
    201,
  );
  await ok(send("POST", `${path(own.id)}/content`, who, archive), 201);
  let read = await step(own, "reading", who);
  expect(read).toMatchObject({ status: "read", errorCode: null });
  if (leaveOut.length > 0) {
    await ok(
      send("PATCH", `${path(own.id)}/mapping`, who, {
        version: read.version,
        entries: leaveOut.map((one) => ({
          ...{ kind: "field", action: "skip" },
          ...one,
        })),
      }),
    );
    read = await ok(send("GET", path(own.id), who));
  }
  const previewed = await step(read, "preview", who);
  expect(previewed).toMatchObject({ status: "previewed", errorCode: null });
  return previewed;
}
async function execute(
  own: Pick<Import, "id" | "version">,
  overwrite?: "different",
  who?: Name,
) {
  const done = await step(own, "execution", who, overwrite && { overwrite });
  expect(done).toMatchObject({ status: "executed", errorCode: null });
  return done;
}
const mappingOf = async (id: string) =>
  new Map(
    (
      await ok<Listed<Mapped>>(send("GET", `${path(id)}/mapping?limit=100`))
    ).data.map((one) => [one.source, one]),
  );
const itemsOf = async (id: string, step: "preview" | "reconciliation") =>
  new Map(
    (
      await ok<Listed<Item>>(
        send(
          "GET",
          `${path(id)}/${step}?limit=100&fields=id,outcome,exceptions`,
        ),
      )
    ).data.map((item) => [item.id, item]),
  );

function newBase(): string {
  const id = randomUUID();
  admin(`BEGIN;
INSERT INTO app.base (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'B');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${id}', '${ws.own}', 'base', '${ids.manager}', ${role("project_manager")}),
  ('${id}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_editor")}),
  ('${id}', '${ws.own}', 'base', '${ids.reader}', ${role("project_viewer")});
COMMIT;`);
  return id;
}
/** Waits until the worker has calculated what the entries of the base keep. */
async function calculated(base: string): Promise<void> {
  const left = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.job WHERE type = 'bases.calculate' AND status IN ('queued', 'running')
             AND key IN (SELECT id::text FROM app.base_table WHERE base_id = '${base}')`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left, "entries that nobody calculated").toBe("0");
}
/** Everything in the base with its versions, and how far the changes of the workspace are. */
const stateOf = (base: string) =>
  sql(`SELECT string_agg(x, ';' ORDER BY x) FROM (
    SELECT t::text FROM app.base_table t WHERE base_id = '${base}'
    UNION ALL SELECT f::text FROM app.base_field f WHERE base_id = '${base}'
    UNION ALL SELECT m::text FROM app.base_formula m JOIN app.base_field f ON f.id = m.field_id WHERE f.base_id = '${base}'
    UNION ALL SELECT v::text FROM app.base_view v WHERE base_id = '${base}'
    UNION ALL SELECT e::text FROM app.base_entry e WHERE base_id = '${base}'
    UNION ALL SELECT r::text FROM app.base_entry_file r WHERE base_id = '${base}'
    UNION ALL SELECT o::text FROM app.base_import_origin o WHERE base_id = '${base}'
    UNION ALL SELECT max(c.seq)::text FROM app.change c WHERE c.workspace_id = '${ws.own}') s(x)`);

type Table = { id: string; name: string };
type Field = {
  id: string;
  name: string;
  type: string;
  description: string;
  formula: { stored: string | null; kept: boolean } | null;
};
type Entry = {
  id: string;
  name: string;
  values: Record<string, unknown>;
  description?: string;
};
/** What the API tells of a table, by the names of its fields and entries. */
async function shown(base: string, table: string, who?: Name) {
  const { data: tables } = await ok<Listed<Table>>(
    send("GET", `/bases/${base}/tables?limit=50`, who),
  );
  const { id } = tables.find(({ name }) => name === table)!;
  const at = `/bases/${base}/tables/${id}`;
  const { data: fields } = await ok<Listed<Field>>(
    send(
      "GET",
      `${at}/fields?limit=100&fields=id,name,type,description,formula`,
      who,
    ),
  );
  const { data: entries } = await ok<Listed<Entry>>(
    send("GET", `${at}/entries?limit=50&fields=id,name,values`, who),
  );
  return {
    at,
    fields: new Map(fields.map((field) => [field.name, field])),
    values: Object.fromEntries(
      entries.map(({ name, values }) => [
        name,
        Object.fromEntries(
          fields.flatMap((field) =>
            field.id in values ? [[field.name, values[field.id]]] : [],
          ),
        ),
      ]),
    ),
  };
}

const uuid = (n: number) =>
  `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
/** A path to a field as a stored formula has it. */
const at = (...path: number[]) => path.map((n) => `{#${uuid(n)}}`).join(".");
const [THINGS, PARTS, NEW, OLD] = [uuid(1), uuid(2), uuid(31), uuid(32)];
const [DRILL, SAW, BIT, BLADE] = [uuid(51), uuid(52), uuid(53), uuid(54)];
const [PHOTO, MANUAL] = [uuid(71), uuid(72)];
const euro = { kind: "currency", currency: "EUR" };
const field = (n: number, name: string, type: string, more: object = {}) => ({
  ...{ id: uuid(n), name, type, ...more },
});
const formula = (
  n: number,
  name: string,
  type: string,
  stored: string,
  more: object = {},
) =>
  field(n, name, type, {
    ...{ sourceType: "formula", formula: stored, ...more },
  });
const byId = (values: Record<number, unknown>) =>
  Object.fromEntries(
    Object.entries(values).map(([n, value]) => [uuid(Number(n)), value]),
  );
type Document = {
  source: string;
  tables: {
    id: string;
    fields: (ReturnType<typeof field> & Record<string, unknown>)[];
    entries: { id: string; values: Record<string, unknown> }[];
    views: Record<string, unknown>[];
  }[];
  files: Record<string, unknown>[];
};
const view = (n: number, name: string, presentation: string, more: object) => ({
  ...{ id: uuid(n), name, shared: false, own: true, presentation },
  options: {
    filter: { match: "all", conditions: [] },
    ...{ sort: [], group: null, fields: null, widths: {}, summaries: {} },
    ...more,
  },
});

/** Two linked tables with what calculates in them, files and saved views, as an export of Qatlas One has them. */
function archiveOf(
  source: number,
  change?: (document: Document) => void,
): Buffer {
  const contents: Record<string, string> = {};
  const file = (id: string, name: string, content: string) => {
    contents[`files/${id}/${name}`] = content;
    return {
      ...{ id, name, folderId: null, path: `files/${id}/${name}` },
      size: Buffer.byteLength(content),
      sha256: createHash("sha256").update(content).digest("hex"),
    };
  };
  const document: Document = {
    ...{ format: "qatlas-one-base", formatVersion: 1 },
    ...{ base: { name: "Vorlage", timeZone: "Europe/Berlin" } },
    source: `qatlas-one:${uuid(source)}`,
    ...{ persons: [], folders: [] },
    files: [file(PHOTO, "Foto.txt", "eins"), file(MANUAL, "Heft.txt", "zwei")],
    tables: [
      {
        ...{ id: THINGS, name: "Geräte" },
        fields: [
          field(11, "Name", "text"),
          field(12, "Preis", "number", { format: euro }),
          field(13, "Zustand", "single_select", {
            options: [
              { id: NEW, name: "Neu", color: "blue", active: true },
              { id: OLD, name: "Alt", color: "gray", active: false },
            ],
          }),
          // Before all that it reads.
          formula(14, "Gesamt", "number", `${at(15)} + SUM(${at(16, 22)})`, {
            format: euro,
          }),
          formula(15, "Brutto", "number", `${at(12)} * 1.5`, { format: euro }),
          field(16, "Teile", "link", {
            link: {
              ...{ kind: "entry", multiple: true },
              ...{ table: PARTS, otherSide: uuid(24) },
            },
          }),
          field(17, "Aufwand", "lookup", {
            lookup: { link: uuid(16), aggregation: "sum", field: uuid(23) },
          }),
          field(18, "Teilenamen", "lookup", {
            lookup: { link: uuid(16), aggregation: "list", field: uuid(21) },
          }),
          formula(19, "Text", "text", `${at(11)} & ": " & ${at(17)}`),
          formula(20, "Heute", "date", "TODAY()"),
          field(28, "Fotos", "file"),
          field(29, "Prüfen", "button", { label: "Los" }),
        ],
        entries: [
          {
            id: DRILL,
            description: `Siehe :ref[Heft]{file="${MANUAL}"} und :ref[Prüfen]{task="${uuid(99)}"}`,
            values: byId({
              ...{ 11: "Bohrer", 12: 10, 13: NEW, 14: 20, 15: 15 },
              ...{ 16: [BIT, BLADE], 17: 10, 18: ["Bit", "Blatt"] },
              ...{ 19: "Bohrer: 10", 20: "2020-01-01", 28: [PHOTO] },
            }),
            attachments: { files: [MANUAL], hidden: 0, unavailable: 0 },
          } as Document["tables"][number]["entries"][number],
          {
            id: SAW,
            values: byId({
              ...{ 11: "Säge", 12: 4, 13: OLD, 14: 6, 15: 6, 16: [] },
              ...{ 17: null, 18: [], 19: "Säge: ", 20: "2020-01-01", 28: [] },
            }),
          },
        ],
        views: [
          {
            ...view(81, "Brett", "board", {
              filter: {
                match: "any",
                conditions: [
                  { fieldId: uuid(13), comparison: "eq", values: [NEW, OLD] },
                  {
                    match: "all",
                    conditions: [
                      { fieldId: uuid(16), comparison: "eq", values: [BIT] },
                    ],
                  },
                ],
              },
              sort: [{ fieldId: uuid(12), descending: true }],
              group: { fieldId: uuid(13) },
              ...{ fields: [uuid(15), uuid(16)], imageField: uuid(28) },
              ...{ widths: { [uuid(12)]: 200 } },
              ...{ summaries: { [uuid(12)]: "sum" }, cardSize: "large" },
            }),
            shared: true,
          },
          view(82, "Bild", "chart", {
            group: { fieldId: uuid(13) },
            chart: {
              kind: "column",
              value: { summary: "sum", fieldId: uuid(15) },
              secondGroup: { fieldId: uuid(11) },
            },
          }),
        ],
      },
      {
        ...{ id: PARTS, name: "Teile" },
        fields: [
          field(21, "Name", "text"),
          field(22, "Stunden", "number"),
          formula(23, "Doppelt", "number", `${at(22)} * 2`),
          field(24, "Gerät", "link", {
            link: {
              ...{ kind: "entry", multiple: false },
              ...{ table: THINGS, otherSide: uuid(16) },
            },
          }),
        ],
        entries: [
          {
            id: BIT,
            values: byId({ 21: "Bit", 22: 2, 23: 4, 24: [DRILL] }),
          },
          {
            id: BLADE,
            values: byId({ 21: "Blatt", 22: 3, 23: 6, 24: [DRILL] }),
          },
        ],
        views: [],
      },
    ],
  } as Document & object;
  change?.(document);
  return zip({ "base.json": JSON.stringify(document), ...contents });
}
const things = ({ tables }: Document) => tables[0]!;
const fieldOf = (document: Document, n: number) =>
  document.tables
    .flatMap(({ fields }) => fields)
    .find(({ id }) => id === uuid(n))!;
/** What Geräte shows once everything has come. */
const COMPLETE = {
  Bohrer: {
    ...{ Name: "Bohrer", Preis: 10, Brutto: 15, Gesamt: 20, Aufwand: 10 },
    ...{ Teilenamen: ["Bit", "Blatt"], Text: "Bohrer: 10" },
  },
  Säge: { Name: "Säge", Preis: 4, Brutto: 6, Gesamt: 6, Text: "Säge: " },
};

async function exported(base: string) {
  const response = await send("GET", `/bases/${base}/export/archive`);
  const archive = Buffer.from(await response.arrayBuffer());
  expect(response.status, archive.toString("utf8", 0, 500)).toBe(200);
  const entries = await unpacked(archive);
  const document = JSON.parse(
    entries.get("base.json")!.toString(),
  ) as Document & { tables: { fields: { type: string }[] }[] };
  return { archive, entries, document };
}
/** The document without what is another one in every base: ids by their first place, days and times. */
function comparable(document: Document): unknown {
  const files = [...document.files].sort((a, b) =>
    String(a.name) < String(b.name) ? -1 : 1,
  );
  const places = new Map<string, string>();
  const text = JSON.stringify({ ...document, files })
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => {
      if (!places.has(id)) places.set(id, `#${places.size}`);
      return places.get(id)!;
    })
    .replace(/\d{4}-\d\d-\d\d(?:T[\d:.]+Z)?/g, "day");
  return JSON.parse(text);
}

const forgetRequests = () =>
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
beforeAll(() =>
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-formelarchiv-${run}@example.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Formelarchiv 1 ${run}'), ('${ws.other}', 'Formelarchiv 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .map((n) =>
      n === "outsider"
        ? `('${ws.other}', '${ids[n]}', ${role("admin")})`
        : `('${ws.own}', '${ids[n]}', ${role("member")})`,
    )
    .join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'formelarchiv ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`),
);
beforeEach(() => {
  forgetRequests();
});
afterAll(() => {
  forgetRequests();
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`);
});

describe("an exported base", () => {
  it("comes whole into an empty one, calculates there, and is exported as the same", async () => {
    const source = newBase();
    const first = await prepare(source, archiveOf(1));
    expect(first).toMatchObject({
      ...{ ignored: [], notImported: ["base.timeZone"] },
      summary: { newTables: 2, newFields: 16, newOptions: 2, newViews: 2 },
    });
    expect((await execute(first)).reconciliation).toMatchObject({
      entries: { source: 4, base: 4, different: 0, missing: 0 },
      ...{ exceptions: 0, structure: [] },
      views: { source: 2, base: 2, incomplete: 0 },
      // Not those of the day.
      results: { compared: 8, different: 0 },
    });
    const own = await shown(source, "Geräte");
    expect(own.values).toMatchObject(COMPLETE);
    expect(
      ["Brutto", "Gesamt", "Text", "Heute", "Aufwand", "Prüfen"].map((name) => {
        const { type, formula } = own.fields.get(name)!;
        return [type, formula?.kept ?? null];
      }),
    ).toEqual([
      ["formula", true],
      ["formula", false],
      ["formula", false],
      ["formula", false],
      ["lookup", null],
      ["button", null],
    ]);
    expect(own.fields.get("Brutto")!.formula!.stored).toBe(
      `{#${own.fields.get("Preis")!.id}} * 1.5`,
    );
    // The same id as in the archive leads nowhere, and the file is the one that came along.
    const [file] = list(
      `SELECT id FROM app.file WHERE base_id = '${source}' AND name = 'Heft.txt'`,
    );
    expect(
      sql(`SELECT d.text FROM app.base_entry_description d JOIN app.base_entry e ON e.id = d.entry_id
            WHERE e.base_id = '${source}'`),
    ).toBe(`Siehe :ref[Heft]{file="${file}"} und Prüfen`);

    await filesScanned(ws.own);
    const out = await exported(source);
    const base = newBase();
    const next = await prepare(base, out.archive);
    expect(next.notImported).toEqual(["base.timeZone"]);
    const done = await execute(next);
    expect(done.reconciliation).toMatchObject({
      entries: { source: 4, base: 4, different: 0, missing: 0 },
      ...{ files: { source: 2, base: 2 }, exceptions: 0, structure: [] },
      contents: { source: 2, base: 2, different: 0, missing: 0 },
      views: { source: 2, base: 2, incomplete: 0 },
      results: { compared: 8, different: 0 },
    });
    expect((await shown(base, "Geräte")).values).toMatchObject(COMPLETE);
    await filesScanned(ws.own);
    const again = await exported(base);
    expect(comparable(again.document)).toEqual(comparable(out.document));
    for (const [document, of] of [
      [out, source],
      [again, base],
    ] as const) {
      expect(document.document.source).toBe(`qatlas-one:${of}`);
    }

    // It calculates by itself from now on.
    const { at: table, fields } = await shown(base, "Geräte");
    const { data } = await ok<Listed<Entry & { version: number }>>(
      send("GET", `${table}/entries?limit=1&fields=id,version`),
    );
    const { id, version } = data[0]!;
    await ok(
      send("PATCH", `${table}/entries/${id}`, "colleague", {
        ...{ version, values: { [fields.get("Preis")!.id]: 20 } },
      }),
    );
    expect((await shown(base, "Geräte", "reader")).values.Bohrer).toMatchObject(
      { Brutto: 30, Gesamt: 35 },
    );
  });

  it("changes nothing the second time, and adds no view that somebody deleted", async () => {
    const base = newBase();
    await execute(await prepare(base, archiveOf(2)));
    await filesScanned(ws.own);
    await calculated(base);
    const before = stateOf(base);
    const again = await prepare(base, archiveOf(2));
    expect(again.summary).toMatchObject({
      ...{ same: 4, new: 0, different: 0, needsManage: false },
      ...{ newTables: 0, newFields: 0, newOptions: 0, newViews: 0 },
    });
    expect((await execute(again, "different")).reconciliation).toMatchObject({
      ...{ exceptions: 0, results: { compared: 8, different: 0 } },
      views: { source: 2, base: 2 },
    });
    await calculated(base);
    expect(stateOf(base)).toBe(before);

    sql(`DELETE FROM app.base_view WHERE base_id = '${base}' AND shared`);
    const third = await execute(await prepare(base, archiveOf(2)));
    expect(third.reconciliation).toMatchObject({ views: { base: 1 } });
    expect(
      list(`SELECT name FROM app.base_view WHERE base_id = '${base}'`),
    ).toEqual(["Bild"]);
  });

  it("goes on after a crash, without a field or a view there twice", async () => {
    const base = newBase();
    const count = 120;
    const archive = archiveOf(3, (document) => {
      const { fields, views } = things(document);
      for (let n = 0; n < count; n++) {
        fields.push(
          formula(1000 + n, `Mal ${n}`, "number", `${at(12)} * ${n}`),
        );
        views.push(view(2000 + n, `Liste ${n}`, "list", {}));
      }
    });
    const own = await prepare(base, archive);
    // Those of one table that are too many stay out, and it tells so.
    expect(own.notImported).toEqual(["base.timeZone", "tables.views"]);
    expect(own.summary).toMatchObject({ newViews: 100 });
    await ok(
      send(
        ...(["POST", `${path(own.id)}/execution`, "manager"] as const),
        ...([undefined, own.version] as const),
      ),
    );
    const there = () =>
      Number(
        sql(
          `SELECT count(*) FROM app.base_field WHERE base_id = '${base}' AND type = 'formula'`,
        ),
      );
    await waitFor(
      async () => there(),
      (n) => n > 0,
      60_000,
      20,
    );
    await killWorker();
    try {
      sql(
        `UPDATE app.job SET locked_at = now() - interval '1 hour' WHERE type = 'base-imports.run' AND status = 'running'`,
      );
    } finally {
      await startWorker();
    }
    const done = await settled(own.id);
    expect(done).toMatchObject({
      status: "executed",
      reconciliation: {
        ...{ exceptions: 0, structure: [] },
        views: { source: 100, base: 100, incomplete: 0 },
        results: { compared: 8, different: 0 },
      },
    });
    expect(there()).toBe(count + 5);
    expect(
      sql(
        `SELECT count(*) || ' ' || count(DISTINCT name) FROM app.base_view WHERE base_id = '${base}'`,
      ),
    ).toBe("100 100");
  });

  it("can be taken back as one operation, and the fields still calculate", async () => {
    type Line = { id: string; kind: string };
    const base = newBase();
    const linesOf = async () =>
      (
        await ok<Listed<Line>>(send("GET", `/bases/${base}/history?limit=50`))
      ).data.filter(({ kind }) => kind === "import");
    const undo = async ({ id }: Line) => {
      const at = `/bases/${base}/history/${id}`;
      const { state } = await ok<{ state: string }>(
        send("GET", `${at}/undo-preview`),
      );
      return ok(send("POST", `${at}/undo`, "manager", { state }));
    };
    await execute(await prepare(base, archiveOf(4)));
    const before = new Set((await linesOf()).map(({ id }) => id));
    const dearer = archiveOf(4, (document) => {
      things(document).entries[0]!.values[uuid(12)] = 100;
    });
    const own = await execute(await prepare(base, dearer), "different");
    // The archive still tells the results of before.
    expect(own.reconciliation).toMatchObject({
      results: { compared: 8, different: 2 },
    });
    const bohrer = async () => (await shown(base, "Geräte")).values.Bohrer;
    expect(await bohrer()).toMatchObject({ Preis: 100, Brutto: 150 });
    const [line] = (await linesOf()).filter(({ id }) => !before.has(id));
    expect(await undo(line!)).toMatchObject({ status: "done", changed: 1 });
    expect(await bohrer()).toMatchObject(COMPLETE.Bohrer);

    const other = newBase();
    await execute(await prepare(other, archiveOf(4)));
    const { data } = await ok<Listed<Line>>(
      send("GET", `/bases/${other}/history?limit=50`),
    );
    for (const { id } of data.filter(({ kind }) => kind === "import")) {
      const at = `/bases/${other}/history/${id}`;
      const { state } = await ok<{ state: string }>(
        send("GET", `${at}/undo-preview`),
      );
      expect(
        await ok(send("POST", `${at}/undo`, "manager", { state })),
      ).toMatchObject({ status: "done" });
    }
    const left = await shown(other, "Geräte");
    expect(left.values).toEqual({});
    expect(left.fields.get("Gesamt")!.type).toBe("formula");
  });
});

describe("what cannot be calculated", () => {
  it("comes as text with the results of the source, and names nothing of this instance", async () => {
    const foreign = newBase();
    await execute(await prepare(foreign, archiveOf(5)));
    await calculated(foreign);
    const price = (await shown(foreign, "Geräte")).fields.get("Preis")!.id;
    const part = sql(
      `SELECT entry_id FROM app.base_import_origin WHERE base_id = '${foreign}' AND origin_id = '${BIT}'`,
    );
    const before = stateOf(foreign);
    const rows = (state: string) =>
      state.split(";").filter((row) => !/^\d+$/.test(row));

    const base = newBase();
    const archive = archiveOf(6, (document) => {
      const { fields, entries, views } = things(document);
      const add = (n: number, name: string, stored: string, value: unknown) => {
        fields.push(formula(n, name, "number", stored));
        entries[0]!.values[uuid(n)] = value;
      };
      add(41, "Fremd", `{#${price}} * 2`, 20);
      add(42, "Kreis A", `${at(43)} + 1`, 7);
      add(43, "Kreis B", `${at(42)} + 1`, 8);
      add(44, "Andere Sprache", "{Preis} * [2]", 9);
      add(45, "Baut darauf", `${at(41)} + 1`, 21);
      // Leaves out the button that others must not name either.
      add(46, "Knopf", `${at(29)} & ""`, 1);
      views.push(
        view(83, "Fremde Ids", "table", {
          filter: {
            match: "all",
            conditions: [
              { fieldId: price, comparison: "gt", values: [1] },
              { fieldId: uuid(16), comparison: "eq", values: [part, BIT] },
              { fieldId: uuid(16), comparison: "ne", values: [part] },
            ],
          },
          sort: [{ fieldId: price, descending: true }],
          ...{ fields: [price, uuid(12)], widths: { [price]: 200 } },
        }),
        view(84, "Diagramm ohne Feld", "chart", {
          group: { fieldId: uuid(13) },
          chart: {
            ...{ kind: "column", value: { summary: "sum", fieldId: price } },
            secondGroup: { fieldId: price },
          },
        }),
      );
    });
    const own = await prepare(base, archive, "manager", [
      { table: PARTS, source: uuid(22) },
    ]);
    const mapped = await mappingOf(own.id);
    // The last three read the hours of the parts that are left out.
    for (const n of [41, 42, 43, 44, 45, 46, 23, 14]) {
      expect(mapped.get(uuid(n)), String(n)).toMatchObject({
        ...{ action: "new", type: "text", notices: ["formula"] },
        newDescription: expect.stringContaining("Formel in der Quelle: "),
      });
    }
    expect(mapped.get(uuid(14))!.newDescription).toBe(
      "Formel in der Quelle: {Brutto} + SUM({Teile.Stunden})",
    );
    expect(mapped.get(uuid(17))).toMatchObject({
      ...{ type: "text", notices: ["lookup_as_text"] },
    });
    expect(mapped.get(uuid(19))).toMatchObject({ notices: ["formula"] });
    expect(mapped.get(uuid(15))).toMatchObject({ type: "formula" });
    const done = await execute(own);
    expect(done.reconciliation).toMatchObject({
      entries: { source: 4, base: 4, different: 0, missing: 0 },
      ...{ exceptions: 0, structure: [] },
      views: { source: 4, base: 4, incomplete: 2 },
      results: { compared: 2, different: 0 },
    });
    const { values, fields } = await shown(base, "Geräte");
    expect(values.Bohrer).toMatchObject({
      ...{ Fremd: "20", "Kreis A": "7", "Andere Sprache": "9", Gesamt: "20" },
      ...{ Aufwand: "10", Brutto: 15, Text: "Bohrer: 10" },
    });
    const stored = sql(`SELECT string_agg(x, ' ') FROM (
      SELECT v.options::text FROM app.base_view v WHERE v.base_id = '${base}'
      UNION ALL SELECT m.source FROM app.base_formula m JOIN app.base_field f ON f.id = m.field_id
                 WHERE f.base_id = '${base}') s(x)`);
    for (const id of [price, part, BIT, uuid(12), uuid(16)]) {
      expect(stored, id).not.toContain(id);
    }
    const [options] = list(
      `SELECT options FROM app.base_view WHERE base_id = '${base}' AND name = 'Fremde Ids'`,
    );
    const bit = sql(
      `SELECT entry_id FROM app.base_import_origin WHERE base_id = '${base}' AND origin_id = '${BIT}'`,
    );
    expect(JSON.parse(options!)).toMatchObject({
      filter: {
        conditions: [{ fieldId: fields.get("Teile")!.id, values: [bit] }],
      },
      ...{ sort: [], fields: [fields.get("Preis")!.id], widths: {} },
    });
    expect(rows(stateOf(foreign))).toEqual(rows(before));

    // As they are now, they come again without a change.
    await filesScanned(ws.own);
    await calculated(base);
    const state = stateOf(base);
    const again = await prepare(base, archive);
    expect(again.summary).toMatchObject({
      same: 4,
      different: 0,
      newFields: 0,
    });
    await execute(again, "different");
    expect(stateOf(base)).toBe(state);
  });

  it("stays as it is in the base when the source has another formula by now", async () => {
    const base = newBase();
    await execute(await prepare(base, archiveOf(7)));
    await filesScanned(ws.own);
    await calculated(base);
    const before = stateOf(base);
    const own = await prepare(
      base,
      archiveOf(7, (document) => {
        fieldOf(document, 15).formula = `${at(12)} * 2`;
        things(document).entries[0]!.values[uuid(15)] = 20;
      }),
    );
    expect((await mappingOf(own.id)).get(uuid(15))).toMatchObject({
      ...{ action: "existing", notices: ["formula_changed"] },
    });
    expect(own.summary).toMatchObject({ same: 4, different: 0 });
    // Neither it nor what reads it is compared, only those of the parts and the texts.
    expect((await execute(own, "different")).reconciliation).toMatchObject({
      ...{ exceptions: 0, results: { compared: 4, different: 0 } },
    });
    await calculated(base);
    expect(stateOf(base)).toBe(before);
  });

  it("is told where it results in something else, which holds up no entry", async () => {
    const base = newBase();
    const archive = archiveOf(8, (document) => {
      things(document).entries[0]!.values[uuid(15)] = 999;
    });
    const own = await execute(await prepare(base, archive));
    expect(own.execution).toMatchObject({ created: 4, problems: 0 });
    expect(own.reconciliation).toMatchObject({
      entries: { source: 4, base: 4, different: 1, missing: 0 },
      ...{ exceptions: 1, results: { compared: 8, different: 1 } },
    });
    expect((await itemsOf(own.id, "reconciliation")).get(DRILL)).toMatchObject({
      outcome: "different",
      exceptions: [{ field: uuid(15), reason: "other_result", value: "999" }],
    });
    expect((await shown(base, "Geräte")).values).toMatchObject(COMPLETE);
    const again = await prepare(base, archive);
    expect(again.summary).toMatchObject({ same: 4, different: 0 });
    expect((await itemsOf(again.id, "preview")).get(DRILL)).toMatchObject({
      ...{ outcome: "same", exceptions: [] },
    });
  });

  it("is every formula of a source that is no base of Qatlas One", async () => {
    const base = newBase();
    const own = await prepare(
      base,
      archiveOf(9, (document) => {
        document.source = `seatable:${run}`;
      }),
    );
    const mapped = await mappingOf(own.id);
    for (const n of [14, 15, 19, 20, 23]) {
      expect(mapped.get(uuid(n)), String(n)).toMatchObject({
        ...{ type: "text", notices: ["formula"] },
      });
    }
    const done = await execute(own);
    expect(done.reconciliation).toMatchObject({
      ...{ exceptions: 0, results: { compared: 0, different: 0 } },
    });
    expect((await shown(base, "Geräte")).values.Bohrer).toMatchObject({
      ...{ Brutto: "15", Text: "Bohrer: 10", Heute: "2020-01-01" },
    });
  });
});

it("needs whoever manages the base for its fields, and only edits for the rest", async () => {
  const base = newBase();
  const own = await prepare(base, archiveOf(10), "colleague");
  expect(own.summary).toMatchObject({ needsManage: true });
  const refused = await send(
    ...(["POST", `${path(own.id)}/execution`, "colleague"] as const),
    ...([undefined, own.version] as const),
  );
  expect(refused.status).toBe(403);
  expect(
    sql(`SELECT count(*) FROM app.base_table WHERE base_id = '${base}'`),
  ).toBe("0");
  for (const who of ["reader", "outsider"] as const) {
    const answer = await send("POST", `/bases/${base}/imports`, who, {
      format: "qatlas-one-base",
    });
    expect(answer.status, who).toBe(who === "reader" ? 403 : 404);
    expect((await send("GET", path(own.id), who)).status, who).toBe(404);
  }

  await execute(await prepare(base, archiveOf(10)));
  await filesScanned(ws.own);
  const more = archiveOf(10, (document) => {
    things(document).entries.push({
      id: uuid(55),
      values: byId({ 11: "Hobel", 12: 2, 14: 3, 15: 3, 16: [] }),
    });
    things(document).views.push({
      ...view(85, "Von der Kollegin", "table", {}),
      shared: true,
    });
  });
  const done = await execute(
    await prepare(base, more, "colleague"),
    undefined,
    "colleague",
  );
  expect(done).toMatchObject({
    execution: { created: 1, unchanged: 4 },
    reconciliation: { exceptions: 0, results: { compared: 10, different: 0 } },
  });
  expect((await shown(base, "Geräte", "reader")).values.Hobel).toMatchObject({
    ...{ Brutto: 3, Gesamt: 3 },
  });
  expect(
    list(
      `SELECT name || ' ' || shared || ' ' || (created_by = '${ids.colleague}') FROM app.base_view
        WHERE base_id = '${base}' ORDER BY position, name`,
    ),
  ).toEqual([
    "Brett true false",
    "Bild false false",
    "Von der Kollegin true true",
  ]);
});

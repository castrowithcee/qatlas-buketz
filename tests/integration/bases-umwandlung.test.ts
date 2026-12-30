import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseEntry,
  changeBaseField,
  changeBaseFieldOption,
  convertBaseField,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseTable,
  createBaseView,
  changeBaseView,
  deleteBaseEntry,
  deleteBaseField,
  getBaseEntry,
  getBaseField,
  listBaseEntries,
  listBaseFieldOptions,
  previewBaseConversion,
  restoreBaseEntry,
  restoreBaseField,
  summarizeBaseEntries,
  writeBaseEntries,
  type BaseConversionPreview,
  type BaseField,
} from "@/lib/bases";
import {
  BASE_CONVERSION_JOB,
  convertPart,
  convertValues,
} from "@/lib/bases/conversion-job";
import { calculatePart } from "@/lib/bases/formula-job";
import type { BaseFieldType } from "@/lib/fields/value";
import { createApiTokenValue } from "@/lib/tokens/token";
import { withTransaction } from "./psql-db";
import { baseUrl, psql, psqlConnection, psqlSession, waitFor } from "./stack";

// Changing the type of a field with its values. The operations and the parts of the job run against the runtime
// role through psql-db.ts. The worker of the stack is kept away from a field until the test hands it over, see
// `apart`, so nothing depends on how fast it is.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // of every base
  "editor", // edits the entries of every base
  "half", // manages the goods, does not see the orders
  "plain", // member of the workspace without a role in the bases
  "stranger", // of no workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
/** Deleted by their tests, unless one fails. */
const doomedOnes: string[] = [];
const doomedFields: string[] = [];
const tokens = {
  manager: createApiTokenValue(),
  editor: createApiTokenValue(),
};
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const [manager, half] = [actor("manager"), actor("half")];
const sql = (text: string) => psql("postgres", text);
const json = <T>(text: string) => JSON.parse(sql(text)) as T;
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const acting = (n: Name, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statement}
COMMIT;`,
  );

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-conversion-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Conversion 1 ${run}'), ('${ws.other}', 'Conversion 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "half", "plain"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${(["manager", "editor"] as const).map((n) => `('${ids[n]}', 'conversion ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
});

afterAll(() =>
  admin(`DELETE FROM app.job WHERE type = '${BASE_CONVERSION_JOB}' AND status = 'queued'
   AND (key = ANY ('{${doomedFields.join(",")}}')
        OR key IN (SELECT id::text FROM app.base_field_with_trash WHERE workspace_id = '${ws.own}'));
DELETE FROM app.workspace WHERE id IN (${[ws.own, ws.other, ...doomedOnes].map((id) => `'${id}'`).join(",")});
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

/** A result with this status, any other fails the test. */
function ok<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
}

type Place = { base: string; table: string; name: string };
async function newPlace(
  name: string,
  roles: Partial<Record<Name, string>> = { editor: "project_editor" },
  workspace = ws.own,
): Promise<Place> {
  const base = ok(await createBase(manager, workspace, { name }), "created")
    .base.id;
  for (const [n, key] of Object.entries(roles)) {
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids[n as Name]}', ${role(key)});`);
  }
  const made = await createBaseTable(manager, base, { name: `T ${name}` });
  const table = ok(made, "created").table.id;
  return {
    base,
    table,
    name: sql(`SELECT id FROM app.base_field WHERE table_id = '${table}'`),
  };
}
const add = async (
  { base, table }: Place,
  input: Parameters<typeof createBaseField>[3],
): Promise<string> =>
  ok(await createBaseField(manager, base, table, input), "created").field.id;
const calculate = (place: Place, name: string, formula: string) =>
  add(place, { name, type: "formula", formula });
const optionsOf = async ({ base, table }: Place, field: string) =>
  (await listBaseFieldOptions(manager, base, table, field, {
    limit: 100,
    after: null,
  }))!.items;
type Values = Record<string, unknown>;
async function write({ base, table }: Place, all: Values[]): Promise<string[]> {
  const inputs = all.map((values) => ({ values }));
  const written = await writeBaseEntries(manager, base, table, inputs);
  return ok(written, "written").results.map((one) => {
    if (!("id" in one)) throw new Error(JSON.stringify(one));
    return one.id;
  });
}
const read = async ({ base, table }: Place, id: string, who = manager) =>
  (await getBaseEntry(who, base, table, id))!;
const edit = async (
  place: Place,
  id: string,
  values: Values,
  version?: number,
) =>
  changeBaseEntry(manager, place.base, place.table, id, {
    version: version ?? (await read(place, id)).version,
    values,
  });
const trash = async (place: Place, id: string) =>
  ok(
    await deleteBaseEntry(
      manager,
      place.base,
      place.table,
      id,
      (await read(place, id)).version,
    ),
    "deleted",
  );
const fieldOf = async (
  { base, table }: Place,
  id: string,
): Promise<BaseField> => (await getBaseField(manager, base, table, id))!;
const preview = async (
  { base, table }: Place,
  field: string,
  type: BaseFieldType,
  who = manager,
): Promise<BaseConversionPreview> =>
  ok(await previewBaseConversion(who, base, table, field, type), "ok").preview;

/** Starts it as somebody would who has looked at the preview and confirms all of it. */
async function start(place: Place, field: string, type: BaseFieldType) {
  const { state, values } = await preview(place, field, type);
  const input = { type, state, emptied: values.notConvertible };
  const { base, table } = place;
  return ok(
    await convertBaseField(manager, base, table, field, input),
    "started",
  ).field;
}

/** The jobs of a field that somebody does or may start soon, and those of some other day. */
const jobs = (field: string) =>
  sql(`SELECT count(*) FILTER (WHERE run_at < now() + interval '1 hour'), count(*) FILTER (WHERE run_at > now() + interval '1 hour')
         FROM app.job WHERE type = '${BASE_CONVERSION_JOB}' AND key = '${field}' AND status IN ('queued', 'running')`);
/**
 * Runs fn while no worker converts this field and leaves its job for some other day. The worker takes the lock
 * on the field only for a try, so it finds this one held and comes back later.
 */
async function apart<T>(field: string, fn: () => Promise<T>): Promise<T> {
  const holder = psqlConnection("postgres");
  const held = new Promise<void>((resolve) =>
    holder.stdout!.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("held")) resolve();
    }),
  );
  holder.stdin!.write(
    `SELECT pg_advisory_lock(hashtextextended('base_conversion ${field}', 0));\n\\echo held\n`,
  );
  await held;
  try {
    const result = await fn();
    await waitFor(
      async () => {
        sql(`UPDATE app.job SET run_at = now() + interval '1 day'
              WHERE type = '${BASE_CONVERSION_JOB}' AND key = '${field}' AND status = 'queued'`);
        return jobs(field);
      },
      (all) => all === "0|1",
      60_000,
      100,
    );
    expect(jobs(field)).toBe("0|1");
    return result;
  } finally {
    const ended = new Promise((resolve) => holder.once("close", resolve));
    holder.stdin!.end();
    await ended;
  }
}
const part = (
  field: string,
  most?: number,
  after?: { revision: number; id: string },
) =>
  withTransaction((client) => convertPart(client as never, field, after, most));
/** The rest of the job, in here. */
const finish = (field: string) =>
  convertValues({ fieldId: field }, false, () => false);
/** The rest of the job, by the worker of the stack. */
async function handOver(place: Place, field: string) {
  sql(`UPDATE app.job SET run_at = now()
        WHERE type = '${BASE_CONVERSION_JOB}' AND key = '${field}' AND status = 'queued'`);
  const left = await waitFor(
    async () =>
      sql(
        `SELECT count(*) FROM app.base_conversion WHERE field_id = '${field}'`,
      ),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left, "conversions that are not over").toBe("0");
  expect((await fieldOf(place, field)).conversion).toBeNull();
}
/** Everything the table has of the field, in the trash too, as the database keeps it. */
const kept = ({ table }: Place, field: string) =>
  json<Record<string, unknown>>(
    `SELECT COALESCE(json_object_agg(id, doc -> '${field}'), '{}') FROM app.base_entry_with_trash
      WHERE table_id = '${table}' AND doc ? '${field}'`,
  );
/** Waits until the worker has calculated the table. */
async function calculated({ table }: Place) {
  const left = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.base_entry e JOIN app.base_table t ON t.id = e.table_id
            WHERE t.id = '${table}' AND e.formula_revision < t.formula_revision`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left, "entries that nobody calculated").toBe("0");
}

describe("the preview", () => {
  it("counts every value, tells examples and changes nothing", async () => {
    const place = await newPlace("Vorschau");
    const field = await add(place, {
      name: "Preis",
      type: "text",
      defaultValue: "viel",
    });
    const [, , lost, deleted] = await write(place, [
      { [place.name]: "A", [field]: "5" },
      { [place.name]: "B", [field]: "1,50" },
      { [place.name]: "C", [field]: "teuer" },
      { [place.name]: "D", [field]: "geheim" },
      { [place.name]: "E", [field]: null },
    ]);
    await trash(place, deleted!);
    const before = sql(
      `SELECT string_agg(e::text, ';' ORDER BY id) FROM app.base_entry_with_trash e WHERE table_id = '${place.table}'`,
    );
    const found = await preview(place, field, "number");
    expect(found).toMatchObject({
      type: "number",
      values: {
        total: 4,
        unchanged: 1,
        changed: 1,
        notConvertible: 2,
        trashed: 1,
        trashedNotConvertible: 1,
      },
      changes: [{ text: "1,50", newText: "1.5" }],
      losses: [{ id: lost, name: "C", text: "teuer" }],
      newOptions: { total: 0, names: [], trashedOnly: 0 },
      defaultValue: { text: "viel", newText: null },
      formulas: { fields: [], hidden: 0 },
      views: { items: [], hidden: 0 },
    });
    expect(await preview(place, field, "single_select")).toMatchObject({
      values: { total: 4, unchanged: 4, notConvertible: 0 },
      newOptions: {
        total: 5,
        names: ["1,50", "5", "geheim", "teuer", "viel"],
        trashedOnly: 1,
      },
      defaultValue: { text: "viel", newText: "viel" },
    });
    expect(
      sql(
        `SELECT string_agg(e::text, ';' ORDER BY id) FROM app.base_entry_with_trash e WHERE table_id = '${place.table}'`,
      ),
    ).toBe(before);
    expect(await fieldOf(place, field)).toMatchObject({
      type: "text",
      version: 1,
    });
  });

  it("names formulas, lookups and views that no longer fit, and counts those that are hidden", async () => {
    const goods = await newPlace("Waren", { half: "project_manager" });
    const orders = await newPlace("Bestellungen", {});
    const price = await add(goods, { name: "Preis", type: "number" });
    const gross = await calculate(goods, "Brutto", "{Preis} * 1.19");
    const above = await calculate(goods, "Darüber", "{Brutto} + 1");
    const shown = await calculate(goods, "Anzeige", '"Preis " & {Preis}');
    const link = await add(orders, {
      name: "Ware",
      type: "link",
      link: { kind: "entry", tableId: goods.table, multiple: true },
    });
    const sum = await add(orders, {
      name: "Summe",
      type: "lookup",
      lookup: { linkFieldId: link, aggregation: "sum", fieldId: price },
    });
    const list = await add(orders, {
      name: "Alle",
      type: "lookup",
      lookup: { linkFieldId: link, aggregation: "list", fieldId: price },
    });
    const view = async (
      who: Actor,
      place: Place,
      name: string,
      options: object,
      shared = false,
    ) => {
      const at = [who, place.base, place.table] as const;
      const input = { name, presentation: "table", options } as const;
      const made = ok(await createBaseView(...at, input), "created").view;
      if (shared) {
        const change = { version: made.version, shared };
        ok(await changeBaseView(...at, made.id, change), "changed");
      }
      return made.id;
    };
    const filter = {
      conditions: [{ fieldId: price, comparison: "gt", values: [5] }],
    };
    const everybodys = await view(
      half,
      goods,
      "Teuer",
      { filter, summaries: { [price]: "sum", [gross]: "max" } },
      true,
    );
    await view(half, goods, "Meine", { filter });
    await view(manager, goods, "Passt weiter", {
      sort: [{ fieldId: price, descending: true }],
      fields: [price, shown],
      widths: { [gross]: 100 },
    });
    const ofOrders = await view(manager, orders, "Umsatz", {
      sort: [{ fieldId: sum, descending: false }],
      fields: [list],
    });

    const all = await preview(goods, price, "text");
    expect(
      all.formulas.fields.map(({ id, baseId }) => [id, baseId]).sort(),
    ).toEqual(
      [
        [gross, goods.base],
        [above, goods.base],
        [sum, orders.base],
      ].sort(),
    );
    expect(all.formulas.hidden).toBe(0);
    expect(all.views.hidden).toBe(1);
    const views = new Map(all.views.items.map((one) => [one.id, one]));
    expect(views.size).toBe(2);
    expect(views.get(everybodys)).toEqual({
      id: everybodys,
      name: "Teuer",
      baseId: goods.base,
      tableId: goods.table,
      shared: true,
      parts: expect.arrayContaining([
        { key: "filter", fieldId: price },
        { key: "summaries", fieldId: price, value: "sum" },
        { key: "summaries", fieldId: gross, value: "max" },
      ]),
    });
    expect(views.get(everybodys)!.parts).toHaveLength(3);
    expect(views.get(ofOrders)!.parts).toEqual([{ key: "sort", fieldId: sum }]);

    // Whoever does not see the orders learns that something reads the field, but not what.
    const some = await preview(goods, price, "text", half);
    expect(some.formulas.hidden).toBe(1);
    expect(some.formulas.fields).toHaveLength(2);
    expect(some.views).toMatchObject({ hidden: 0 });
    expect(some.views.items.map(({ name }) => name).sort()).toEqual([
      "Meine",
      "Teuer",
    ]);
    expect(JSON.stringify(some)).not.toContain(orders.base);
  });
});

describe("who may convert a field", () => {
  it("is who manages the base, in every function", async () => {
    const place = await newPlace("Rechte");
    const field = await add(place, { name: "Zahl", type: "text" });
    const [entry] = await write(place, [{ [field]: "1" }]);
    const { state } = await preview(place, field, "number");
    const at = [place.base, place.table, field] as const;
    for (const [who, status] of [
      ["editor", "forbidden"],
      ["plain", "not_found"],
      ["stranger", "not_found"],
      ["outsider", "not_found"],
    ] as const) {
      expect(
        await previewBaseConversion(actor(who), ...at, "number"),
        who,
      ).toEqual({ status });
      expect(
        await convertBaseField(actor(who), ...at, { type: "number", state }),
        who,
      ).toEqual({ status });
      expect(
        acting(
          who,
          `SELECT count(*) FROM app.base_conversion_values('${field}', -1, '${randomUUID()}', 10);
SELECT count(*) FROM app.base_views_naming('${place.table}', '{${field}}');`,
        ),
        who,
      ).toBe("0\n0");
      expect(
        acting(
          who,
          `SELECT * FROM app.begin_base_conversion('${field}', 'number', NULL, '[]', '{}', 1, 0);`,
        ),
        who,
      ).toContain("may not convert the field");
    }
    for (const who of ["plain", "stranger", "outsider"] as const) {
      expect(
        acting(
          who,
          `SELECT app.mark_base_converted('${place.table}', '[{"id": "${entry}", "fields": ["${field}"]}]');`,
        ),
        who,
      ).toContain("may not write entries");
    }
    // What the worker does is for no account.
    for (const call of [
      `app.hold_base_conversion('${field}', -1, '${entry}', 1)`,
      `app.keep_base_conversion('${field}', '[]')`,
      `app.record_base_conversion('${field}', '{}')`,
      `app.end_base_conversion('${field}', false)`,
    ]) {
      expect(acting("manager", `SELECT ${call};`), call).toContain(
        "only the worker converts values",
      );
    }
    expect(acting("manager", "DELETE FROM app.base_conversion;")).toContain(
      "permission denied",
    );
    expect(await fieldOf(place, field)).toMatchObject({
      type: "text",
      version: 1,
    });

    await apart(field, () => start(place, field, "number"));
    const seen = `SELECT count(*) FROM app.base_conversion WHERE field_id = '${field}';`;
    expect(acting("editor", seen)).toBe("1");
    for (const who of ["plain", "stranger", "outsider"] as const) {
      expect(acting(who, seen), who).toBe("0");
    }
    await finish(field);
  });
});

describe("what is refused", () => {
  it("are types without values of their own and what cannot stand in front", async () => {
    const place = await newPlace("Typen");
    const text = await add(place, { name: "Text", type: "text" });
    const link = await add(place, {
      name: "Seite",
      type: "link",
      link: { kind: "page", multiple: true },
    });
    const refused = [
      link,
      await add(place, {
        name: "Anzahl",
        type: "lookup",
        lookup: { linkFieldId: link, aggregation: "count" },
      }),
      await calculate(place, "Formel", "1 + 1"),
      await add(place, { name: "Datei", type: "file" }),
      await add(place, { name: "Wer", type: "person" }),
    ];
    for (const type of [
      "created_at",
      "updated_at",
      "created_by",
      "updated_by",
    ] as const) {
      refused.push(await add(place, { name: type, type }));
    }
    const attempt = async (field: string, type: BaseFieldType) => {
      const at = [manager, place.base, place.table, field] as const;
      const seen = await previewBaseConversion(...at, type);
      expect(await convertBaseField(...at, { type, state: "x" })).toEqual(seen);
      return seen;
    };
    for (const field of refused) {
      expect(await attempt(field, "text"), field).toEqual({
        status: "not_convertible",
        targets: [],
      });
    }
    for (const type of [
      "link",
      "lookup",
      "formula",
      "file",
      "person",
      "created_at",
    ] as const) {
      expect(await attempt(text, type), type).toMatchObject({
        status: "not_convertible",
        targets: expect.arrayContaining(["number", "long_text"]),
      });
    }
    expect(await attempt(text, "text")).toEqual({ status: "same_type" });
    expect(await attempt(place.name, "checkbox")).toEqual({
      status: "invalid_first_field",
    });
    expect(await attempt(randomUUID(), "text")).toEqual({
      status: "not_found",
    });
    await preview(place, place.name, "single_select");

    const { version } = await fieldOf(place, text);
    ok(
      await deleteBaseField(manager, place.base, place.table, text, version),
      "deleted",
    );
    expect(await attempt(text, "number")).toEqual({ status: "not_found" });
  });

  it("is an archived base, another state, a loss nobody confirmed and too many options", async () => {
    const place = await newPlace("Stand");
    const field = await add(place, { name: "Zahl", type: "text" });
    const formula = await calculate(place, "Lang", "LEN({Zahl})");
    await write(place, [{ [field]: "eins" }, { [field]: "2" }]);
    const at = [manager, place.base, place.table, field] as const;
    const first = await preview(place, field, "number");
    expect(first.values.notConvertible).toBe(1);
    const convert = (state: string, emptied?: number) =>
      convertBaseField(...at, { type: "number", state, emptied });
    expect(await convert(first.state)).toEqual({
      status: "unconfirmed",
      notConvertible: 1,
    });
    // A value that fits changes nothing, one that does not needs another look.
    await write(place, [{ [field]: "3" }]);
    expect((await preview(place, field, "number")).state).toBe(first.state);
    const [more] = await write(place, [{ [field]: "vier" }]);
    expect(await convert(first.state, 1)).toEqual({
      status: "unconfirmed",
      notConvertible: 2,
    });
    ok(await edit(place, more!, { [field]: "4" }), "changed");
    // Neither does the field itself stay the same.
    const { version } = await fieldOf(place, field);
    ok(await changeBaseField(...at, { version, name: "Betrag" }), "changed");
    expect(await convert(first.state, 1)).toEqual({ status: "outdated" });
    expect(await fieldOf(place, formula)).toMatchObject({
      formula: { kept: true },
    });

    admin(`INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  SELECT '${ws.own}', '${place.base}', '${place.table}', jsonb_build_object('${field}', 'Wort ' || n), 10 + n
    FROM generate_series(1, 1000) n;`);
    expect(await previewBaseConversion(...at, "single_select")).toEqual({
      status: "too_many_options",
      limit: 1000,
    });

    const { version: open } = json<{ version: number }>(
      `SELECT json_build_object('version', version) FROM app.base WHERE id = '${place.base}'`,
    );
    ok(
      await changeBase(manager, place.base, { version: open, archived: true }),
      "changed",
    );
    expect(await previewBaseConversion(...at, "number")).toEqual({
      status: "archived",
    });
    expect(await convert(first.state, 1)).toEqual({ status: "archived" });
  });
});

describe("a conversion", () => {
  it("leaves no value of the former type, also in the trash, and records each entry once", async () => {
    const place = await newPlace("Auswahl");
    const field = await add(place, {
      name: "Farbe",
      type: "text",
      defaultValue: "Rot",
    });
    const other = await add(place, { name: "Notiz", type: "text" });
    const written = await write(place, [
      { [field]: "Rot", [other]: "a" },
      { [field]: "Blau" },
      { [field]: " Rot " },
      { [field]: "x".repeat(101) },
      { [field]: "Grün" },
      { [field]: null, [other]: "b" },
    ]);
    const deleted = written[4]!;
    await trash(place, deleted);
    const seq = () =>
      Number(
        sql(
          `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
        ),
      );
    const from = seq();
    const started = await apart(field, () =>
      start(place, field, "single_select"),
    );
    const options = await optionsOf(place, field);
    expect(options.map(({ name, active }) => [name, active])).toEqual([
      ["Blau", true],
      ["Grün", true],
      ["Rot", true],
    ]);
    const idOf = (name: string) =>
      options.find((option) => option.name === name)!.id;
    expect(started).toMatchObject({
      type: "single_select",
      defaultValue: idOf("Rot"),
      version: 2,
      conversion: { from: "text", status: "running", total: 5, done: 0 },
    });

    // In parts, each of them for itself.
    const first = await part(field, 2);
    expect(first).toMatchObject({ converted: 2, refused: 0 });
    expect((await fieldOf(place, field)).conversion).toMatchObject({
      total: 5,
      done: 2,
    });
    // One that dies leaves nothing behind.
    await expect(
      withTransaction(async (client) => {
        await convertPart(client as never, field, undefined, 2);
        throw new Error("killed");
      }),
    ).rejects.toThrow("killed");
    expect((await fieldOf(place, field)).conversion).toMatchObject({ done: 2 });
    await handOver(place, field);

    expect(kept(place, field)).toEqual({
      [written[0]!]: idOf("Rot"),
      [written[1]!]: idOf("Blau"),
      [written[2]!]: idOf("Rot"),
      [deleted]: idOf("Grün"),
    });
    const rows = json<
      { id: string; version: number; changed: Record<string, number> }[]
    >(
      `SELECT json_agg(json_build_object('id', id, 'version', version, 'changed', changed))
         FROM app.base_entry_with_trash WHERE table_id = '${place.table}'`,
    );
    for (const { id, version, changed } of rows) {
      const isConverted = id !== written[5];
      expect(changed[field], id).toBe(isConverted ? version : undefined);
    }
    const recorded = json<[string, string, number][]>(
      `SELECT json_agg(json_build_array(object_id, kind, version)) FROM app.change
        WHERE workspace_id = '${ws.own}' AND seq > ${from} AND object_type = 'base_entry'`,
    );
    expect(recorded.map(([id]) => id).sort()).toEqual(
      written.slice(0, 4).sort(),
    );
    expect(recorded.every(([, kind]) => kind === "upsert")).toBe(true);
    // The entry comes back with its new value.
    const { version } = json<{ version: number }>(
      `SELECT json_build_object('version', version) FROM app.base_entry_with_trash WHERE id = '${deleted}'`,
    );
    ok(
      await restoreBaseEntry(
        manager,
        place.base,
        place.table,
        deleted,
        version,
      ),
      "restored",
    );
    expect((await read(place, deleted)).values[field]).toBe(idOf("Grün"));
    expect((await read(place, written[0]!)).values[other]).toBe("a");

    // Back again, with the names of the options, which then stay as they are.
    await start(place, field, "text");
    await handOver(place, field);
    expect(Object.values(kept(place, field)).sort()).toEqual([
      "Blau",
      "Grün",
      "Rot",
      "Rot",
    ]);
    const old = (await optionsOf(place, field))[0]!;
    expect(old.active).toBe(false);
    expect(
      await changeBaseFieldOption(
        manager,
        place.base,
        place.table,
        field,
        old.id,
        { version: old.version, name: "Anders" },
      ),
    ).toEqual({ status: "no_options" });
  });

  it("tells no former value while it runs, and nothing that reads fails on one", async () => {
    const place = await newPlace("Währenddessen");
    const orders = await newPlace("Verweise");
    const field = await add(place, { name: "Wert", type: "text" });
    const link = await add(orders, {
      name: "Ziel",
      type: "link",
      link: { kind: "entry", tableId: place.table, multiple: true },
    });
    const all = await add(orders, {
      name: "Werte",
      type: "lookup",
      lookup: { linkFieldId: link, aggregation: "list", fieldId: field },
    });
    const entries = await write(place, [
      { [place.name]: "1", [field]: "10" },
      { [place.name]: "zwei", [field]: "2024-01-01" },
      { [place.name]: "3", [field]: "nein" },
    ]);
    const [order] = await write(orders, [{ [link]: entries }]);
    for (const type of [
      "number",
      "date",
      "checkbox",
      "single_select",
      "multi_select",
      "email",
    ] as const) {
      // Every time from the start, for the value and for the name of the entries.
      admin(`UPDATE app.base_field SET type = 'text', number_format = NULL WHERE id = '${field}';
UPDATE app.base_entry SET doc = doc || jsonb_build_object('${field}', '2024-01-01') WHERE table_id = '${place.table}';`);
      const started = await apart(field, () => start(place, field, type));
      expect(started.conversion, type).toMatchObject({ total: 3, done: 0 });
      const at = [manager, place.base, place.table] as const;
      const page = async (query: object) =>
        ok(
          await listBaseEntries(...at, { limit: 10, after: null, ...query }),
          "ok",
        ).items;
      for (const item of [
        ...(await page({})),
        ...(await page({ sort: [{ fieldId: field, descending: true }] })),
        await read(place, entries[0]!),
      ]) {
        expect(item.values, type).not.toHaveProperty(field);
      }
      const eq = (values: unknown[]) => ({
        filter: [{ fieldId: field, comparison: "eq", values }],
      });
      expect(await page(eq([null])), type).toHaveLength(3);
      // In the documents it is the same as the day that somebody looks for.
      if (type === "date") {
        expect(await page(eq(["2024-01-01"])), type).toHaveLength(0);
      }
      const summary = ok(
        await summarizeBaseEntries(...at, {
          groupBy: { fieldId: field },
          fieldIds: [field],
        }),
        "ok",
      );
      expect(summary.summary[field]!.filled, type).toBe(0);
      expect(summary.groups, type).toMatchObject([{ value: null, count: 3 }]);
      expect((await read(orders, order!)).values, type).not.toHaveProperty(all);
      // Its field tells why.
      expect((await fieldOf(orders, all)).conversion, type).toMatchObject({
        from: "text",
      });
      expect(
        psqlSession(
          "postgres",
          `SELECT count(*) FROM app.search_source_base_entry('{${entries.join()}}');`,
        ),
        type,
      ).toBe("3");
      await finish(field);
      const [option] = await optionsOf(place, field);
      const value = {
        date: "2024-01-01",
        single_select: option?.id,
        multi_select: option && [option.id],
      }[type as string];
      expect(kept(place, field), type).toEqual(
        value ? Object.fromEntries(entries.map((entry) => [entry, value])) : {},
      );
    }

    // The names of entries, at links too.
    await apart(place.name, () => start(place, place.name, "number"));
    expect((await read(place, entries[0]!)).name).toBeNull();
    const linked = (await read(orders, order!)).links![link]!.targets;
    expect(linked.map(({ name }) => name)).toEqual([null, null, null]);
    await finish(place.name);
    const named = (await read(orders, order!)).links![link]!.targets;
    expect(named.map(({ name }) => name)).toEqual(["1", null, "3"]);
  });

  it("keeps what somebody writes meanwhile and refuses the former type", async () => {
    const place = await newPlace("Gleichzeitig");
    const field = await add(place, {
      name: "Zahl",
      type: "text",
      required: true,
    });
    const other = await add(place, { name: "Notiz", type: "text" });
    const [mine, beside, late, waits] = await write(
      place,
      ["1", "2", "3", "4"].map((text) => ({ [field]: text })),
    );
    const known = (await read(place, late!)).version;
    await apart(field, () => start(place, field, "number"));
    const { base, table } = place;

    // A client that has not noticed yet.
    expect(await edit(place, mine!, { [field]: "7" })).toMatchObject({
      status: "invalid_value",
      fieldId: field,
    });
    expect(
      await createBaseEntry(manager, base, table, { values: { [field]: "7" } }),
    ).toMatchObject({ status: "invalid_value" });
    expect(await edit(place, mine!, { [field]: null })).toMatchObject({
      status: "invalid_value",
    });

    expect(await edit(place, mine!, { [field]: 70 })).toMatchObject({
      status: "changed",
      entry: { values: { [field]: 70 } },
    });
    expect(await edit(place, beside!, { [other]: "neu" })).toMatchObject({
      status: "changed",
      entry: { values: { [other]: "neu" } },
    });
    expect((await read(place, beside!)).values).not.toHaveProperty(field);
    const [made] = await write(place, [{ [field]: 5 }]);
    expect((await read(place, made!)).values[field]).toBe(5);

    const at = [manager, base, table, field] as const;
    expect(await previewBaseConversion(...at, "date")).toEqual({
      status: "already_converting",
    });
    expect(await convertBaseField(...at, { type: "date", state: "x" })).toEqual(
      { status: "already_converting" },
    );

    // Somebody else changes an entry just now: the job leaves it out and comes back.
    const session = psqlConnection("postgres");
    const locked = new Promise<void>((resolve) =>
      session.stdout!.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes("locked")) resolve();
      }),
    );
    session.stdin!.write(
      `BEGIN;\nSELECT 1 FROM app.base_entry_with_trash WHERE id = '${waits}' FOR UPDATE;\n\\echo locked\n`,
    );
    await locked;
    expect(await part(field)).toMatchObject({ converted: 2 });
    expect(await part(field)).toMatchObject({ converted: 0, last: null });
    session.stdin!.end("COMMIT;\n");
    await finish(field);

    expect(kept(place, field)).toEqual({
      [mine!]: 70,
      [beside!]: 2,
      [late!]: 3,
      [waits!]: 4,
      [made!]: 5,
    });
    expect((await read(place, beside!)).values).toEqual({
      [field]: 2,
      [other]: "neu",
    });
    // Whoever knows an entry from before sees that its value is another one now.
    expect(await edit(place, late!, { [field]: 9 }, known)).toMatchObject({
      status: "version_conflict",
    });
    expect((await fieldOf(place, field)).conversion).toBeNull();
  });

  it("never loses a value that nobody has confirmed", async () => {
    const place = await newPlace("Unerwartet");
    const field = await add(place, { name: "Zahl", type: "text" });
    const [odd] = await write(place, [{ [field]: "1" }, { [field]: "2" }]);
    await apart(field, () => start(place, field, "number"));
    // As after an update whose rules take less than those of the preview.
    admin(
      `UPDATE app.base_entry SET doc = doc || '{"${field}": "eins"}' WHERE id = '${odd}';`,
    );
    await finish(field);
    expect(kept(place, field)[odd!]).toBe("eins");
    const blocked = await fieldOf(place, field);
    expect(blocked.conversion).toMatchObject({
      status: "blocked",
      total: 2,
      done: 1,
    });
    expect((await read(place, odd!)).values).toEqual({});
    ok(await edit(place, odd!, { [field]: 1 }), "changed");
    await handOver(place, field);
    expect(Object.values(kept(place, field)).sort()).toEqual([1, 2]);
  });

  it("goes on in the trash and comes back with the field", async () => {
    const place = await newPlace("Gelöscht");
    const field = await add(place, { name: "Tag", type: "text" });
    const [one] = await write(place, [
      { [field]: "24.12.2026" },
      { [field]: "2027-01-02" },
    ]);
    const { version } = await apart(field, () => start(place, field, "date"));
    const gone = ok(
      await deleteBaseField(manager, place.base, place.table, field, version),
      "deleted",
    ).field;
    await finish(field);
    expect(Object.values(kept(place, field)).sort()).toEqual([
      "2026-12-24",
      "2027-01-02",
    ]);
    const at = json<{ version: number }>(
      `SELECT json_build_object('version', version) FROM app.base_field_with_trash WHERE id = '${field}'`,
    );
    expect(at.version).toBeGreaterThan(gone.version);
    ok(
      await restoreBaseField(
        manager,
        place.base,
        place.table,
        field,
        at.version,
      ),
      "restored",
    );
    expect(await fieldOf(place, field)).toMatchObject({
      type: "date",
      conversion: null,
    });
    expect((await read(place, one!)).values[field]).toBe("2026-12-24");
  });
});

describe("formulas", () => {
  it("are judged again and calculated with the new values", async () => {
    const place = await newPlace("Formeln");
    const field = await add(place, { name: "Menge", type: "text" });
    const length = await calculate(place, "Länge", "LEN({Menge})");
    const double = await calculate(place, "Doppelt", "VALUE({Menge}) * 2");
    const free = await calculate(place, "Frei", '"x" & Name');
    const [one, two, empty] = await write(place, [
      { [place.name]: "a", [field]: "10" },
      { [place.name]: "b", [field]: "7,5" },
      { [place.name]: "c" },
    ]);
    await calculated(place);
    expect((await read(place, one!)).values).toMatchObject({
      [length]: 2,
      [double]: 20,
      [free]: "xa",
    });
    const { formulas } = await preview(place, field, "number");
    await apart(field, () => start(place, field, "number"));
    const unfit = formulas.fields.map(({ id }) => id);

    // What needs a value that is still to come has none, everything else does.
    const waiting = await read(place, one!);
    expect(waiting.values).toMatchObject({ [free]: "xa" });
    for (const formula of [length, double]) {
      if (unfit.includes(formula)) continue;
      expect(waiting.values).not.toHaveProperty(formula);
      expect(waiting.formulas![formula]).toEqual({ status: "not_calculated" });
    }
    await finish(field);
    await calculated(place);
    for (const formula of [length, double]) {
      const { formula: told } = await fieldOf(place, formula);
      expect(told!.kept, formula).toBe(!unfit.includes(formula));
    }
    const found = await Promise.all(
      [one!, two!, empty!].map((id) => read(place, id)),
    );
    expect(found.map(({ values }) => values[field] ?? null)).toEqual([
      10,
      7.5,
      null,
    ]);
    expect(found.map(({ values }) => values[free])).toEqual(["xa", "xb", "xc"]);

    // A new formula reads the new type, and the way back makes it unavailable.
    const half = await calculate(place, "Hälfte", "{Menge} / 2");
    await calculated(place);
    expect((await read(place, two!)).values[half]).toBe(3.75);
    const back = await preview(place, field, "text");
    expect(back.formulas.fields.map(({ id }) => id)).toEqual([half]);
    await start(place, field, "text");
    await handOver(place, field);
    await calculated(place);
    expect((await read(place, two!)).formulas![half]).toEqual({
      status: "unavailable",
    });
    expect((await fieldOf(place, half)).formula).toMatchObject({
      result: null,
      kept: false,
    });
  });
});

// What the worker does runs in here, so that it overlaps with the deletion for sure.
describe("a workspace that is deleted meanwhile", () => {
  async function doomed() {
    const workspace = randomUUID();
    doomedOnes.push(workspace);
    admin(`INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Conversion 3 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${workspace}', '${ids.manager}', ${role("admin")});`);
    const place = await newPlace("Deletion", {}, workspace);
    const field = await add(place, { name: "Menge", type: "text" });
    doomedFields.push(field);
    await write(place, [{ [place.name]: "a", [field]: "10" }]);
    return { workspace, place, field };
  }

  /** Lets the worker begin after the deletion has locked the workspace, and the deletion go on then. */
  async function meets<T>(
    workspace: string,
    about: string,
    work: (client: Parameters<typeof calculatePart>[0]) => Promise<T>,
  ): Promise<T> {
    const deletion = psqlConnection("postgres");
    let out = "";
    deletion.stdout!.on("data", (chunk: Buffer) => (out += chunk.toString()));
    const says = (word: string) =>
      waitFor(
        async () => out,
        (text) => text.includes(word),
        30_000,
        50,
      );
    try {
      deletion.stdin!.write(
        `BEGIN;\nSELECT 1 FROM app.workspace WHERE id = '${workspace}' FOR UPDATE;\n\\echo locked\n`,
      );
      expect(await says("locked")).toContain("locked");
      const worked = withTransaction((client) => work(client as never));
      // Judged below, also when the deletion fails first.
      worked.catch(() => {});
      const waiting = await waitFor(
        async () =>
          sql(`SELECT count(*) FROM pg_stat_activity
                WHERE wait_event_type = 'Lock' AND query LIKE '%${about}%' AND pid <> pg_backend_pid()`),
        (count) => count === "1",
        20_000,
        100,
      );
      expect(waiting, "workers that wait for the deletion").toBe("1");
      deletion.stdin!.write(
        `DELETE FROM app.workspace WHERE id = '${workspace}';\nCOMMIT;\n\\echo over\n`,
      );
      expect(await says("over")).not.toContain("ERROR");
      return await worked;
    } finally {
      const closed = new Promise((resolve) => deletion.once("close", resolve));
      deletion.stdin!.end();
      await closed;
    }
  }

  it("ends the conversion of a field", async () => {
    const { workspace, place, field } = await doomed();
    await apart(field, () => start(place, field, "number"));
    expect(
      await meets(workspace, field, (client) => convertPart(client, field)),
    ).toBe("over");
  });

  it("ends the last step of a conversion", async () => {
    const { workspace, place, field } = await doomed();
    await apart(field, () => start(place, field, "number"));
    expect(await part(field)).toMatchObject({ converted: 1 });
    const { rows } = await meets(workspace, field, (client) =>
      client.query("SELECT app.end_base_conversion($1, false) AS over", [
        field,
      ]),
    );
    expect(rows).toEqual([{ over: true }]);
  });

  it("ends the calculation of a table", async () => {
    const { workspace, place } = await doomed();
    const formula = await calculate(place, "Länge", "LEN({Menge})");
    await calculated(place);
    // As before the calculation, without a job, so that the worker of the stack leaves it alone.
    admin(`SET session_replication_role = replica;
UPDATE app.base_entry_with_trash SET doc = doc - '${formula}', formula_revision = 0 WHERE table_id = '${place.table}';
DELETE FROM app.search_word WHERE workspace_id = '${workspace}';`);
    expect(
      await meets(workspace, place.table, (client) =>
        calculatePart(client, place.table),
      ),
    ).toEqual({ calculated: 0, last: null });
  });

  it("ends what tells how far a calculation is", async () => {
    const { workspace, place } = await doomed();
    await meets(workspace, place.table, (client) =>
      client.query("SELECT app.tell_base_calculation($1)", [place.table]),
    );
  });
});

describe("the API", () => {
  const send = (
    method: string,
    path: string,
    body?: unknown,
    who: keyof typeof tokens = "manager",
  ) =>
    fetch(new URL(`/api/v1${path}`, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${tokens[who].token}`,
        ...(body !== undefined && {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  it("previews and converts, and tells at the field how far it is", async () => {
    const place = await newPlace("API");
    const field = await add(place, { name: "Zahl", type: "text" });
    const [entry] = await write(place, [{ [field]: "1,5" }, { [field]: "x" }]);
    const at = `/bases/${place.base}/tables/${place.table}`;
    const path = `${at}/fields/${field}`;
    const refused = async (answer: Promise<Response>, status: number) => {
      const response = await answer;
      expect(response.status).toBe(status);
      return (await response.json()).error.code as string;
    };
    expect(
      await refused(
        send("GET", `${path}/conversion?type=number`, undefined, "editor"),
        403,
      ),
    ).toBe("forbidden");
    expect(
      await refused(send("GET", `${path}/conversion?type=link`), 409),
    ).toBe("not_convertible");
    expect(
      await refused(send("GET", `${path}/conversion?type=text`), 409),
    ).toBe("same_type");
    expect(
      await refused(
        send("GET", `${at}/fields/${place.name}/conversion?type=long_text`),
        400,
      ),
    ).toBe("invalid_first_field");
    expect(await refused(send("GET", `${path}/conversion`), 400)).toBe(
      "invalid_request",
    );
    const seen = await send("GET", `${path}/conversion?type=number`);
    expect(seen.status).toBe(200);
    const { state, values } = (await seen.json()) as BaseConversionPreview;
    expect(values).toMatchObject({ total: 2, changed: 1, notConvertible: 1 });
    const body = { type: "number", state };
    expect(await refused(send("POST", `${path}/conversion`, body), 409)).toBe(
      "conversion_unconfirmed",
    );
    expect(
      await refused(
        send("POST", `${path}/conversion`, { ...body, state: "x", emptied: 1 }),
        409,
      ),
    ).toBe("conversion_outdated");
    const started = await apart(field, async () => {
      const response = await send("POST", `${path}/conversion`, {
        ...body,
        emptied: 1,
      });
      expect(response.status).toBe(200);
      return response.json();
    });
    expect(started).toMatchObject({
      id: field,
      type: "number",
      format: { kind: "plain" },
      conversion: { from: "text", status: "running", total: 2, done: 0 },
    });
    expect(
      await refused(send("GET", `${path}/conversion?type=date`), 409),
    ).toBe("conversion_running");
    const { version } = (await (
      await send("GET", `${at}/entries/${entry}`)
    ).json()) as { version: number };
    expect(
      (
        await send("PATCH", `${at}/entries/${entry}`, {
          version,
          values: { [field]: "2,5" },
        })
      ).status,
    ).toBe(400);
    await handOver(place, field);
    const done = await (await send("GET", path)).json();
    expect(done).toMatchObject({ type: "number", conversion: null });
    expect(kept(place, field)).toEqual({ [entry!]: 1.5 });
  });
});

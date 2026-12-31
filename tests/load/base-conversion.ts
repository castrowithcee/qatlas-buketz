// Fills a throwaway, migrated database with one big table and measures what changing the type of a field costs:
// the preview, the start, every transaction of the worker and the whole of it, from a text to an option and to a
// number, and pages that somebody reads meanwhile. Some of the entries are in the trash, and kept formulas
// read both fields, so that every converted entry is calculated as well.
//
//   npx esbuild tests/load/base-conversion.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js fill | measure
//
// fill refuses a database that holds accounts, measure one that fill did not fill, and works once per fill,
// because it converts the fields. No worker may run against it: the parts of its job run here, one
// after the other, on the same process that reads the pages. Sizes come from MEASURE_BIG and MEASURE_RUNS.
// Times are those of whole operations with their commits.
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  convertBaseField,
  createBase,
  createBaseField,
  createBaseTable,
  listBaseEntries,
  previewBaseConversion,
} from "@/lib/bases";
import { convertPart } from "@/lib/bases/conversion-job";
import { calculatePart } from "@/lib/bases/formula-job";
import { closePool, withTransaction } from "@/lib/db";
import type { BaseFieldType } from "@/lib/fields/value";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const BIG = env("MEASURE_BIG", 100_000);
const RUNS = env("MEASURE_RUNS", 11);
const MARKER = "qatlas-one base conversion measurement";
/** One in so many is in the trash, and one in so many of the amounts is no number. */
const TRASHED = 50;
const WRONG = 100;

/** The value of a field for the entry s, in SQL. The first two are converted. */
const FIELDS: [name: string, type: BaseFieldType, value: string][] = [
  ["Farbe", "text", "'Farbe ' || (abs(hashint8extended(s, 1)) % 200)"],
  [
    "Betrag",
    "text",
    `CASE WHEN s % ${WRONG} = 0 THEN 'offen' ELSE (abs(hashint8extended(s, 2)) % 10000) || ',50' END`,
  ],
  ...Array.from({ length: 20 }, (_, n): [string, BaseFieldType, string] => [
    `Text${n}`,
    "text",
    `'Wort ' || (abs(hashint8extended(s, ${n + 10})) % 10000)`,
  ]),
  ...Array.from({ length: 15 }, (_, n): [string, BaseFieldType, string] => [
    `Zahl${n}`,
    "number",
    `abs(hashint8extended(s, ${n + 40})) % 10000`,
  ]),
];
const FORMULAS: [name: string, formula: string][] = [
  ["Etikett", 'Farbe & " / " & Text1'],
  ["Länge", "LEN(Betrag & Text2)"],
  ["Summe", "Zahl1 + Zahl2 + Zahl3"],
];

function ok<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
}

async function fill(admin: Client): Promise<void> {
  const { rows } = await admin.query<{ empty: boolean }>(
    "SELECT NOT EXISTS (SELECT 1 FROM app.auth_user) AS empty",
  );
  if (!rows[0]!.empty) throw new Error("The database holds accounts");
  const [workspace, account] = [randomUUID(), randomUUID()];
  const actor: Actor = { accountId: account };
  await admin.query(
    `INSERT INTO app.auth_user (id, name, email, email_verified)
     VALUES ('${account}', 'Account', 'conversion-' || 1 || '@measure.test', true)`,
  );
  await admin.query(
    `INSERT INTO app.workspace (id, name) VALUES ('${workspace}', '${MARKER}')`,
  );
  await admin.query(
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
     SELECT '${workspace}', '${account}', id FROM app.role WHERE workspace_id IS NULL AND key = 'member'`,
  );
  const { base } = ok(
    await createBase(actor, workspace, { name: "Base" }),
    "created",
  );
  const { table } = ok(
    await createBaseTable(actor, base.id, { name: "Tabelle" }),
    "created",
  );
  const at = [actor, base.id, table.id] as const;
  const values: string[] = [];
  for (const [name, type, value] of FIELDS) {
    const made = await createBaseField(...at, { name, type });
    values.push(`'${ok(made, "created").field.id}', ${value}`);
  }
  await admin.query(
    `INSERT INTO app.base_entry_with_trash (workspace_id, base_id, table_id, doc, position, created_by, updated_by, deleted_at)
     SELECT '${workspace}', '${base.id}', '${table.id}', jsonb_build_object(${values.join(", ")}), s, '${account}', '${account}',
            CASE WHEN s % ${TRASHED} = 0 THEN now() END
       FROM generate_series(1, ${BIG}) s`,
  );
  for (const [name, formula] of FORMULAS) {
    const input = { name, type: "formula", formula } as const;
    ok(await createBaseField(...at, input), "created");
  }
  await calculateAll(table.id);
  await admin.query("VACUUM ANALYZE");
}

async function calculateAll(tableId: string): Promise<void> {
  let after: Parameters<typeof calculatePart>[2];
  for (;;) {
    const part = await withTransaction((client) =>
      calculatePart(client, tableId, after),
    );
    if (part === "busy") throw new Error("Somebody else calculates the table");
    if (!part.last) return;
    after = part.last;
  }
}

function report(name: string, times: number[], result: string | number): void {
  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  console.log(
    `| ${name} | ${median.toFixed(1)} | ${(sorted.at(-1) ?? 0).toFixed(1)} | ${result} |`,
  );
}

async function timed<T>(times: number[], work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await work();
  times.push(performance.now() - start);
  return result;
}

/** What the worker does with the field, with the time of each transaction. */
async function convertAll(fieldId: string) {
  const times: number[] = [];
  let converted = 0;
  for (;;) {
    let after: Parameters<typeof convertPart>[2];
    for (;;) {
      const part = await timed(times, () =>
        withTransaction((client) => convertPart(client, fieldId, after)),
      );
      if (typeof part === "string") throw new Error(`The field is ${part}`);
      converted += part.converted;
      if (!part.last) break;
      after = part.last;
    }
    const { rows } = await timed(times, () =>
      withTransaction((client) =>
        client.query<{ over: boolean }>(
          "SELECT app.end_base_conversion($1, false) AS over",
          [fieldId],
        ),
      ),
    );
    if (rows[0]!.over) return { times, converted };
  }
}

async function measure(admin: Client): Promise<void> {
  const { rows } = await admin.query<{
    account: string;
    base: string;
    table: string;
    fields: Record<string, string>;
  }>(
    `SELECT m.user_id AS account, t.base_id AS base, t.id AS table,
            (SELECT jsonb_object_agg(f.name, f.id) FROM app.base_field f WHERE f.table_id = t.id) AS fields
       FROM app.workspace w JOIN app.workspace_member m ON m.workspace_id = w.id
       JOIN app.base_table t ON t.workspace_id = w.id WHERE w.name = $1`,
    [MARKER],
  );
  if (!rows[0]) throw new Error("The database is not filled");
  const { account, base, table, fields } = rows[0];
  const at = [{ accountId: account }, base, table] as const;
  console.log(
    `${BIG} entries with ${Object.keys(fields).length} fields, ${FORMULAS.length} of them formulas, ${RUNS} runs.`,
  );
  console.log("\n| Case | Median ms | Maximum ms | Result |");
  console.log("| --- | ---: | ---: | --- |");

  const pages = {
    "page without a sort": {},
    "page sorted by the field": (fieldId: string) => ({
      sort: [{ fieldId, descending: true }],
    }),
    "page filtered by another field": {
      filter: [
        { fieldId: fields.Zahl1!, comparison: "lt" as const, values: [500] },
      ],
    },
  };
  /** Reads each of the pages in turn until isOver tells so, at least RUNS times. */
  const readPages = async (
    label: string,
    fieldId: string,
    isOver: () => boolean,
  ) => {
    const times = new Map<string, number[]>();
    for (let n = 0; n < RUNS || !isOver(); n++) {
      for (const [name, query] of Object.entries(pages)) {
        const all = times.get(name) ?? [];
        times.set(name, all);
        const found = await timed(all, () =>
          listBaseEntries(...at, {
            limit: 100,
            after: null,
            ...(typeof query === "function" ? query(fieldId) : query),
          }),
        );
        ok(found, "ok");
      }
    }
    for (const [name, all] of times) {
      report(`${label}: ${name}`, all, `${all.length} times`);
    }
  };

  for (const [name, type] of [
    ["Farbe", "single_select"],
    ["Betrag", "number"],
  ] as const) {
    const fieldId = fields[name]!;
    const label = `text to ${type}`;
    await readPages(`${label}, before`, fieldId, () => true);
    const previews: number[] = [];
    // The first one warms up and does not count.
    let { preview } = ok(
      await previewBaseConversion(...at, fieldId, type),
      "ok",
    );
    for (let n = 0; n < RUNS; n++) {
      ({ preview } = ok(
        await timed(previews, () =>
          previewBaseConversion(...at, fieldId, type),
        ),
        "ok",
      ));
    }
    const { values, state, newOptions } = preview;
    report(
      `${label}: preview`,
      previews,
      `${values.total} values, ${values.notConvertible} lost, ${newOptions.total} new options`,
    );
    const starts: number[] = [];
    const begin = performance.now();
    ok(
      await timed(starts, () =>
        convertBaseField(...at, fieldId, {
          type,
          state,
          emptied: values.notConvertible,
        }),
      ),
      "started",
    );
    report(`${label}: start`, starts, "one transaction, writers wait for it");
    let isOver = false;
    const reading = readPages(`${label}, meanwhile`, fieldId, () => isOver);
    const { times, converted } = await convertAll(fieldId);
    const seconds = (performance.now() - begin) / 1000;
    isOver = true;
    await reading;
    report(
      `${label}: per transaction of the worker`,
      times,
      `${converted} entries in ${seconds.toFixed(1)} s with the start, ${times.length} transactions`,
    );
    await calculateAll(table);
    const { rows: left } = await admin.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM app.base_entry_with_trash
        WHERE table_id = $1 AND doc ? $2 AND ${
          type === "number"
            ? "jsonb_typeof(doc -> $2) <> 'number'"
            : "NOT EXISTS (SELECT 1 FROM app.base_field_option o WHERE o.id::text = doc ->> $2)"
        }`,
      [table, fieldId],
    );
    if (left[0]!.count > 0) {
      throw new Error(`${left[0]!.count} values have the former type`);
    }
    await admin.query("VACUUM ANALYZE app.base_entry_with_trash");
  }
}

async function main(): Promise<void> {
  const [mode] = process.argv.slice(2);
  const { MEASURE_ADMIN_URL, MEASURE_APP_URL } = process.env;
  if (
    !MEASURE_ADMIN_URL ||
    !MEASURE_APP_URL ||
    !["fill", "measure"].includes(mode ?? "")
  ) {
    throw new Error(
      "Expected fill or measure, and MEASURE_ADMIN_URL and MEASURE_APP_URL of a throwaway database",
    );
  }
  if (BIG < WRONG || RUNS < 1) {
    throw new Error(`MEASURE_BIG >= ${WRONG} and MEASURE_RUNS >= 1`);
  }
  const app = new URL(MEASURE_APP_URL);
  Object.assign(process.env, {
    DB_HOST: app.hostname,
    DB_PORT: app.port || "5432",
    DB_NAME: app.pathname.slice(1),
    DB_USER: app.username,
    DB_PASSWORD: decodeURIComponent(app.password),
  });
  const admin = new Client({ connectionString: MEASURE_ADMIN_URL });
  await admin.connect();
  try {
    await (mode === "fill" ? fill(admin) : measure(admin));
  } finally {
    await closePool();
    await admin.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

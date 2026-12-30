// Fills a throwaway, migrated database with one base and measures its export: how long it takes until the document,
// the CSV files and the whole archive are there, how much memory the exporting process has at most and how large the
// output is. The big table has twenty fields of all types, among them links to a second table, a lookup through them,
// a kept formula and one that is calculated while it is read. Every tenth entry has a description and a comment.
//
//   npx esbuild tests/load/base-export.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js fill
//   MEASURE_ADMIN_URL=… MEASURE_APP_URL=… node <file>.js measure
//
// fill refuses a database that holds accounts, measure one that fill did not fill. measure is a process of its own, so
// that its memory is that of the export alone. No worker has to run.
// MEASURE_ENTRIES sets the entries of the big table (default 100000), MEASURE_LINKED those of the second one (default
// 10000), MEASURE_RUNS how often it is exported (default 3). To see that memory does not grow with the entries, fill a
// second database with fewer of them.
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  createBase,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
} from "@/lib/bases";
import { calculatePart } from "@/lib/bases/formula-job";
import { closePool, withTransaction } from "@/lib/db";
import { exportBase } from "@/lib/export";
import type { BaseFieldType } from "@/lib/fields/value";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const ENTRIES = env("MEASURE_ENTRIES", 100_000);
const LINKED = env("MEASURE_LINKED", 10_000);
const RUNS = env("MEASURE_RUNS", 3);
const LINKS_PER_ENTRY = 2;
const MARKER = "qatlas-one base export measurement";

/** The value of a field for the entry s, in SQL. "Name" is there already. */
const FIELDS: [name: string, type: BaseFieldType, value: string][] = [
  ...Array.from({ length: 4 }, (_, n): [string, BaseFieldType, string] => [
    `Text ${n}`,
    "text",
    `'Wort ' || (abs(hashint8extended(s, ${n + 10})) % 10000)`,
  ]),
  ["Notiz", "long_text", "repeat('Ein Satz über den Eintrag. ', 8)"],
  ["Betrag", "number", "(abs(hashint8extended(s, 20)) % 100000) / 4.0"],
  ["Menge", "number", "abs(hashint8extended(s, 21)) % 100"],
  ["Beginn", "date", "(DATE '2024-01-01' + (s % 900)::integer)::text"],
  ["Ende", "date", "(DATE '2025-01-01' + (s % 900)::integer)::text"],
  ["Aktiv", "checkbox", "s % 3 = 0"],
  ["Adresse", "url", "'https://example.test/' || s"],
  ["Mail", "email", "'eintrag-' || s || '@example.test'"],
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
       VALUES ('${account}', 'Account', 'base-export@' || 'measure.test', true);
     INSERT INTO app.workspace (id, name) VALUES ('${workspace}', '${MARKER}');
     INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
       SELECT '${workspace}', '${account}', id FROM app.role WHERE workspace_id IS NULL AND key = 'member'`,
  );
  const { base } = ok(
    await createBase(actor, workspace, { name: "Messung" }),
    "created",
  );
  const table = async (name: string) => {
    const made = await createBaseTable(actor, base.id, { name });
    const { id } = ok(made, "created").table;
    const { rows } = await admin.query<{ id: string }>(
      "SELECT id FROM app.base_field WHERE table_id = $1",
      [id],
    );
    return { id, name: rows[0]!.id };
  };
  const other = await table("Verknüpft");
  const big = await table("Einträge");
  const addTo =
    (tableId: string) => async (input: Parameters<typeof createBaseField>[3]) =>
      ok(await createBaseField(actor, base.id, tableId, input), "created").field
        .id;
  const [add, addOther] = [addTo(big.id), addTo(other.id)];

  const values = [`'${big.name}', 'Eintrag ' || s`];
  for (const [name, type, value] of FIELDS) {
    values.push(`'${await add({ name, type })}', ${value}`);
  }
  const choices = async (name: string, type: BaseFieldType) => {
    const id = await add({ name, type });
    const options: string[] = [];
    for (let n = 0; n < 10; n++) {
      const made = await createBaseFieldOption(actor, base.id, big.id, id, {
        name: `Option ${n}`,
        color: "blue",
      });
      options.push(`'${ok(made, "created").option.id}'`);
    }
    return { id, options: `(ARRAY[${options.join(", ")}])` };
  };
  const one = await choices("Zustand", "single_select");
  values.push(`'${one.id}', ${one.options}[1 + s % 10]`);
  const many = await choices("Bereiche", "multi_select");
  values.push(
    `'${many.id}', jsonb_build_array(${many.options}[1 + s % 10], ${many.options}[1 + (s + 3) % 10])`,
  );
  values.push(
    `'${await add({ name: "Person", type: "person" })}', '${account}'`,
  );
  const amount = await addOther({ name: "Wert", type: "number" });
  const link = await add({
    name: "Verknüpft",
    type: "link",
    link: { kind: "entry", tableId: other.id, multiple: true },
  });

  const insert = (tableId: string, count: number, doc: string) =>
    admin.query(
      `INSERT INTO app.base_entry_with_trash
              (workspace_id, base_id, table_id, doc, position, created_by, updated_by)
       SELECT '${workspace}', '${base.id}', '${tableId}', jsonb_build_object(${doc}), s, '${account}', '${account}'
         FROM generate_series(1, ${count}) s`,
    );
  await insert(
    other.id,
    LINKED,
    `'${other.name}', 'Ziel ' || s, '${amount}', s % 500`,
  );
  await insert(big.id, ENTRIES, values.join(", "));
  await admin.query(
    `INSERT INTO app.base_entry_link_with_trash
            (field_id, base_id, entry_id, target_base_id, target_entry_id, position, target_position)
     SELECT '${link}', '${base.id}', e.id, '${base.id}', t.id, k, e.position::bigint * ${LINKS_PER_ENTRY} + k
       FROM app.base_entry e CROSS JOIN generate_series(0, ${LINKS_PER_ENTRY - 1}) k
       JOIN app.base_entry t ON t.table_id = '${other.id}'
                            AND t.position = 1 + (e.position::bigint * 31 + k * 977) % ${LINKED}
      WHERE e.table_id = '${big.id}'`,
  );
  await admin.query(
    `INSERT INTO app.base_entry_description (entry_id, workspace_id, base_id, text, changed_by)
       SELECT id, workspace_id, base_id, repeat('Eine Zeile Text. ', 20), '${account}'
         FROM app.base_entry WHERE table_id = '${big.id}' AND position::bigint % 10 = 0;
     INSERT INTO app.base_comment (entry_id, base_id, workspace_id, created_by, body)
       SELECT id, base_id, workspace_id, '${account}', 'Ein Kommentar'
         FROM app.base_entry WHERE table_id = '${big.id}' AND position::bigint % 10 = 0`,
  );
  await add({
    name: "Summe",
    type: "lookup",
    lookup: { linkFieldId: link, aggregation: "sum", fieldId: amount },
  });
  await add({ name: "Gesamt", type: "formula", formula: "Betrag * Menge" });
  await add({
    name: "Mit Verknüpfung",
    type: "formula",
    formula: 'Summe + 1 & " von " & Name',
  });
  await calculateAll(big.id);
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

async function measure(admin: Client): Promise<void> {
  const { rows } = await admin.query<{
    account: string;
    base: string;
    entries: number;
    fields: number;
  }>(
    `SELECT m.user_id AS account, b.id AS base,
            (SELECT count(*)::integer FROM app.base_entry e WHERE e.base_id = b.id) AS entries,
            (SELECT max(n)::integer FROM (SELECT count(*) AS n FROM app.base_field f
                                           WHERE f.base_id = b.id GROUP BY f.table_id) c) AS fields
       FROM app.workspace w JOIN app.workspace_member m ON m.workspace_id = w.id
       JOIN app.base b ON b.workspace_id = w.id WHERE w.name = $1`,
    [MARKER],
  );
  if (!rows[0]) throw new Error("The database is not filled");
  const { account, base, entries, fields } = rows[0];
  const MB = 1024 * 1024;
  console.log(
    `${entries} entries in two tables, ${fields} fields in the larger one, ${RUNS} runs. The process has ${(process.memoryUsage().rss / MB).toFixed(0)} MB before the first.`,
  );
  console.log(
    "\n| Run | Whole, s | Document alone, s | ZIP, MB | Peak heap, MB | Peak memory of the process, MB |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (let run = 1; run <= RUNS; run++) {
    const start = performance.now();
    const result = await exportBase({ accountId: account }, base, {
      authenticated: async () => true,
    });
    const { chunks } = ok(result, "ok");
    let size = 0;
    let heap = 0;
    let document = 0;
    for await (const chunk of chunks) {
      size += chunk.length;
      heap = Math.max(heap, process.memoryUsage().heapUsed);
      // The name in the header of the first CSV, which nothing in the deflated document looks like.
      if (!document && chunk.includes("tables/")) {
        document = performance.now() - start;
      }
    }
    const seconds = (ms: number) => (ms / 1000).toFixed(1);
    console.log(
      `| ${run} | ${seconds(performance.now() - start)} | ${seconds(document)} | ${(size / MB).toFixed(1)} | ${(heap / MB).toFixed(0)} | ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} |`,
    );
  }
}

async function main(): Promise<void> {
  const [mode] = process.argv.slice(2);
  const { MEASURE_ADMIN_URL, MEASURE_APP_URL } = process.env;
  if (!MEASURE_ADMIN_URL || !MEASURE_APP_URL) {
    throw new Error(
      "Expected MEASURE_ADMIN_URL and MEASURE_APP_URL of a throwaway database",
    );
  }
  if (mode !== "fill" && mode !== "measure") {
    throw new Error("Expected fill or measure");
  }
  const app = new URL(MEASURE_APP_URL);
  Object.assign(process.env, {
    DB_HOST: app.hostname,
    DB_PORT: app.port || "5432",
    DB_NAME: app.pathname.slice(1),
    DB_USER: app.username,
    DB_PASSWORD: decodeURIComponent(app.password),
    // Only to tell the addresses of the instance from others, nothing is signed.
    PUBLIC_URL: "http://measure.test",
    BETTER_AUTH_SECRET: "x".repeat(32),
  });
  const admin = new Client({ connectionString: MEASURE_ADMIN_URL });
  await admin.connect();
  try {
    await (mode === "fill" ? fill : measure)(admin);
  } finally {
    await closePool();
    await admin.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

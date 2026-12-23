// Fills a throwaway, migrated database with large and small bases through the real tables and
// measures the domain operations over them: one big table (40 fields of the stored types) beside
// small bases, with the values spread as in base-storage.ts, without links and formulas.
//
//   npx esbuild tests/load/base-entries.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js fill | measure [part of a case name]
//
// fill refuses a database that holds accounts, measure one that fill did not fill. Sizes come from
// MEASURE_BIG, MEASURE_SMALL, MEASURE_SMALL_ENTRIES, MEASURE_SEED and MEASURE_RUNS. Times are those
// of the whole operation, for an account with partial rights. Writes run last and are rolled back,
// so their times do not include the commit, and the calls of one case share a transaction.
import { createHash } from "node:crypto";
import { Client } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { listBasesPage } from "@/lib/bases";
import { writeBaseEntries, type BaseEntryCreation } from "@/lib/bases/entries";
import type { BaseCondition } from "@/lib/bases/entry-filter";
import {
  listBaseEntries,
  summarizeBaseEntries,
  type BaseEntryCursor,
} from "@/lib/bases/entry-query";
import {
  closePool,
  runAtEnd,
  withActingAccount,
  withSharedTransaction,
} from "@/lib/db";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const BIG = env("MEASURE_BIG", 100_000);
const SMALL = env("MEASURE_SMALL", 2000);
const SMALL_ENTRIES = env("MEASURE_SMALL_ENTRIES", 20);
const SEED = env("MEASURE_SEED", 1);
const RUNS = env("MEASURE_RUNS", 11);
const MARKER = "buketz base entry measurement";

/** The fields of the big base. The small ones have those in SMALL_FIELDS. */
const FIELDS: [number, number, string][] = [
  [1, 8, "text"],
  [9, 10, "long_text"],
  [11, 18, "number"],
  [19, 24, "date"],
  [25, 28, "checkbox"],
  [29, 32, "single_select"],
  [33, 35, "multi_select"],
  [36, 36, "person"],
  [37, 40, "number"],
];
const SMALL_FIELDS = [1, 2, 11, 12, 13, 19, 20, 25, 29, 33];

/** The same ids as md5(key)::uuid in SQL. */
const uuid = (key: string) =>
  createHash("md5")
    .update(key)
    .digest("hex")
    .replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
const WORKSPACE = uuid("workspace");
const BASE = uuid("db0");
const TABLE = uuid("table0");
const field = (n: number) => uuid(`field0:${n}`);
const option = (n: number, k: number) => uuid(`opt${n}:${k}`);
const entry = (seq: number) => uuid(`entry0:${seq}`);
const account = (n: number): Actor => ({ accountId: uuid(`account${n}`) });
/** Sees the big base and every tenth of the small ones. */
const PART = account(2);
/** Instance admin with a second factor, for deleting an account. */
const ADMIN = account(1);
/** One of the accounts in the person field. */
const GONE = account(3).accountId;

// ------------------------------------------------------------------------------------------ fill

function data(): string[] {
  const id = (key: string) => `md5(${key})::uuid`;
  const pick = (key: string) => `pg_temp.pick(${key})`;
  const word = (key: string) =>
    `('wort' || floor(power(1000.0::float8, ${pick(key)}))::int)`;
  /** As option() for the big base, the small ones have ids of their own. */
  const optionKey = (k: string) =>
    `'opt' || CASE WHEN d > 0 THEN d || '/' ELSE '' END || f.n || ':' || ${k}`;
  const choice = (key: string) =>
    id(optionKey(`floor(power(10.0::float8, ${pick(key)}))::int`));
  const ws = `'${WORKSPACE}'::uuid`;
  const base = id("'db' || d");
  const table = id("'table' || d");
  const types = FIELDS.map(
    ([from, to, type]) =>
      `SELECT n, '${type}' AS type FROM generate_series(${from}, ${to}) n`,
  ).join(" UNION ALL ");
  const places = `FROM generate_series(0, ${SMALL}) d`;
  return [
    "SET session_replication_role = replica",
    "SET work_mem = '256MB'",
    "SET max_parallel_workers_per_gather = 0",
    `CREATE FUNCTION pg_temp.pick(key text) RETURNS float8 LANGUAGE sql IMMUTABLE
       AS $$ SELECT (hashtextextended(key, ${SEED}) & 1048575) / 1048576.0 $$`,
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled)
       SELECT ${id("'account' || n")}, 'Account ' || n, 'entries-' || n || '@measure.test', true, n = 1
         FROM generate_series(1, 20) n`,
    `INSERT INTO app.instance_admin (user_id) VALUES ('${ADMIN.accountId}')`,
    `INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
       VALUES ('x', 'x', '${ADMIN.accountId}', true)`,
    `INSERT INTO app.workspace (id, name) VALUES (${ws}, '${MARKER}')`,
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
       SELECT ${ws}, u.id, r.id FROM app.auth_user u, app.role r WHERE r.workspace_id IS NULL AND r.key = 'member'`,
    `INSERT INTO app.place (id, workspace_id, kind) SELECT ${base}, ${ws}, 'base' ${places}`,
    `INSERT INTO app.base (id, workspace_id, name) SELECT ${base}, ${ws}, 'Base ' || d ${places}`,
    `INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id)
       SELECT ${base}, ${ws}, '${ADMIN.accountId}'::uuid, r.id ${places}, app.role r
        WHERE r.workspace_id IS NULL AND r.key = 'project_manager'
       UNION ALL
       SELECT ${base}, ${ws}, '${PART.accountId}'::uuid, r.id ${places}, app.role r
        WHERE r.workspace_id IS NULL AND r.key = 'project_editor' AND (d = 0 OR d % 10 = 1)`,
    `INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
       SELECT ${table}, ${ws}, ${base}, 'Table', 1 ${places}`,
    `CREATE TEMP TABLE f AS ${types}`,
    `INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, number_format, position)
       SELECT ${id("'field' || d || ':' || f.n")}, ${ws}, ${base}, ${table}, 'Field ' || f.n, f.type,
              CASE f.type WHEN 'number' THEN 'plain' END, f.n
         ${places}, f WHERE d = 0 OR f.n IN (${SMALL_FIELDS.join()})`,
    `INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position)
       SELECT ${id(optionKey("k"))}, ${ws}, ${base}, ${table}, ${id("'field' || d || ':' || f.n")},
              'Option ' || k, 'red', k
         ${places}, f, generate_series(1, 10) k
        WHERE f.type IN ('single_select', 'multi_select') AND (d = 0 OR f.n IN (${SMALL_FIELDS.join()}))`,
    `INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
       SELECT ${id("'entry' || d || ':' || s")}, ${ws}, ${base}, ${table}, x.doc, s,
              '${ADMIN.accountId}'::uuid, '${ADMIN.accountId}'::uuid
         ${places}
        CROSS JOIN LATERAL generate_series(1, CASE WHEN d = 0 THEN ${BIG} ELSE ${SMALL_ENTRIES} END) s
        CROSS JOIN LATERAL (
          SELECT jsonb_object_agg(${id("'field' || d || ':' || f.n")}, CASE f.type
                   WHEN 'text' THEN to_jsonb(${word("k || 'a'")} || ' ' || ${word("k || 'b'")})
                   WHEN 'long_text' THEN to_jsonb((SELECT string_agg(${word("k || ':' || i")}, ' ' ORDER BY i)
                                                     FROM generate_series(1, 40) i))
                   WHEN 'number' THEN to_jsonb(floor(${pick("k")} * CASE WHEN f.n = 11 THEN 1000 ELSE 10000 END))
                   WHEN 'date' THEN to_jsonb(DATE '2024-01-01' + floor(${pick("k")} * 1000)::int)
                   WHEN 'checkbox' THEN to_jsonb(${pick("k")} < 0.3)
                   WHEN 'single_select' THEN to_jsonb(${choice("k")})
                   WHEN 'multi_select' THEN (SELECT jsonb_agg(DISTINCT ${choice("k || ':' || i")})
                                               FROM generate_series(1, 1 + floor(${pick("k || 'n'")} * 3)::int) i)
                   WHEN 'person' THEN to_jsonb(${id(`'account' || (1 + floor(${pick("k")} * 20)::int)`)})
                 END) AS doc
            FROM f CROSS JOIN LATERAL (SELECT d || ':' || s || ':' || f.n AS k) key
           WHERE (d = 0 OR f.n IN (${SMALL_FIELDS.join()}))
             AND (f.n IN (11, 12, 13, 19, 20, 29) OR ${pick("k || 'empty'")} >= 0.1)) x`,
    "SET session_replication_role = origin",
    "VACUUM ANALYZE",
  ];
}

async function fill(admin: Client): Promise<void> {
  const { rows } = await admin.query<{ empty: boolean }>(
    "SELECT NOT EXISTS (SELECT 1 FROM app.auth_user) AS empty",
  );
  if (!rows[0]!.empty) throw new Error("The database holds accounts");
  for (const statement of data()) {
    const start = performance.now();
    await admin.query(statement);
    const seconds = (performance.now() - start) / 1000;
    if (seconds > 5) {
      console.error(`${seconds.toFixed(0)} s: ${statement.slice(0, 90)}`);
    }
  }
}

// ----------------------------------------------------------------------------------------- cases

/** Runs one operation and tells what it found or wrote, for the table. */
type Case = [name: string, run: () => Promise<string | number>];

function ok<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as T & { status: S };
}

/** One to five conditions, those of base-storage.ts. */
function filters(count: number, selective: boolean): BaseCondition[] {
  const k = selective ? 2 : 1;
  const all: BaseCondition[] = [
    {
      fieldId: field(11),
      comparison: "gte",
      values: [selective ? 990 : 100],
    },
    { fieldId: field(29), comparison: "eq", values: [option(29, k)] },
    {
      fieldId: field(19),
      comparison: "gte",
      values: [selective ? "2025-01-01" : "2024-04-01"],
    },
    { fieldId: field(25), comparison: "eq", values: [selective] },
    { fieldId: field(33), comparison: "eq", values: [option(33, k)] },
  ];
  return all.slice(0, count);
}

const sortBy = (...numbers: number[]) =>
  numbers.map((n) => ({ fieldId: field(n), descending: false }));

const page = (
  query: Omit<Parameters<typeof listBaseEntries>[3], "limit" | "after"> & {
    after?: BaseEntryCursor;
  },
) => {
  return async () =>
    ok(
      await listBaseEntries(PART, BASE, TABLE, {
        ...query,
        limit: 100,
        after: query.after ?? null,
      }),
      "ok",
    ).items.length;
};

const summary =
  (query: Parameters<typeof summarizeBaseEntries>[3]) => async () => {
    const found = ok(
      await summarizeBaseEntries(PART, BASE, TABLE, query),
      "ok",
    );
    return query.groupBy
      ? `${found.count} in ${found.groups.length} groups`
      : found.count;
  };

/** The place of the entry after which the last page by date starts. */
async function lastPage(admin: Client): Promise<BaseEntryCursor> {
  const { rows } = await admin.query<{
    key: string;
    position: string;
    id: string;
  }>(
    `SELECT doc ->> $2 AS key, position::text, id FROM app.base_entry WHERE table_id = $1
      ORDER BY (doc ->> $2) COLLATE "C" DESC, position DESC, id DESC OFFSET 100 LIMIT 1`,
    [TABLE, field(20)],
  );
  const { key, position, id } = rows[0]!;
  return { keys: [key], position, id };
}

function reads(last: BaseEntryCursor): Case[] {
  const deep = Math.floor(BIG * 0.9);
  const list: Case[] = [
    [
      "list bases",
      async () => {
        const found = await listBasesPage(PART, WORKSPACE, {
          archived: false,
          limit: 100,
          after: null,
        });
        return found!.items.length;
      },
    ],
    ["page in table order, all values", page({})],
    [
      "page in table order, three fields",
      page({ fieldIds: [field(11), field(20), field(29)] }),
    ],
    [
      "page deep in table order",
      page({ after: { keys: [], position: String(deep), id: entry(deep) } }),
    ],
    ...[true, false].flatMap((selective) =>
      [1, 2, 3, 4, 5].map((n): Case => [
        `page filtered, ${n} ${selective ? "selective" : "broad"}, sorted by date`,
        page({ filter: filters(n, selective), sort: sortBy(20) }),
      ]),
    ),
    ...[
      ["rare", "wort999"],
      ["common", "wort1"],
    ].map(([name, term]): Case => [
      `page long text contains a ${name} word, sorted by date`,
      page({
        filter: [{ fieldId: field(9), comparison: "contains", values: [term] }],
        sort: sortBy(20),
      }),
    ]),
    ["page sorted by text", page({ sort: sortBy(1) })],
    ["page sorted by number", page({ sort: sortBy(11) })],
    ["page sorted by single select", page({ sort: sortBy(29) })],
    ["page sorted by multi select", page({ sort: sortBy(33) })],
    ["page sorted by person", page({ sort: sortBy(36) })],
    ["page sorted by three fields", page({ sort: sortBy(29, 19, 11) })],
    ["page last of a sort by date", page({ sort: sortBy(20), after: last })],
    ["count all", summary({})],
    ["count filtered", summary({ filter: filters(3, false) })],
  ];
  const groups = [
    ["single select", { fieldId: field(29) }],
    ["multi select", { fieldId: field(33) }],
    ["person", { fieldId: field(36) }],
    ["month", { fieldId: field(19), interval: "month" }],
  ] as const;
  for (const [name, groupBy] of groups) {
    for (const count of [1, 5]) {
      list.push([
        `groups by ${name}, filtered, summary of ${count}`,
        summary({
          filter: filters(3, false),
          groupBy,
          fieldIds: [11, 12, 13, 14, 15].slice(0, count).map(field),
        }),
      ]);
    }
  }
  return list;
}

const ROLLBACK = new Error("rollback");

/** Runs work in one transaction, including what it leaves for the end, and takes it back. */
async function rolledBack<T>(actor: Actor, work: () => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withSharedTransaction(actor, async (client) => {
      result = await work();
      await runAtEnd(client, () => Promise.reject(ROLLBACK));
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }
  return result!;
}

/** The last one adds the most dead rows. */
function writes(values: BaseEntryCreation[]): Case[] {
  const write = async (
    inputs: Parameters<typeof writeBaseEntries>[3],
    status: "created" | "changed",
  ) => {
    const { results } = ok(
      await writeBaseEntries(PART, BASE, TABLE, inputs),
      "written",
    );
    results.forEach((result) => ok(result, status));
    return results.length;
  };
  const changes = (count: number, values: Record<string, unknown>) =>
    Array.from({ length: count }, (_, i) => ({
      id: entry(count === 1 ? Math.floor(BIG / 5) : i + 1),
      version: 1,
      values,
    }));
  const create = (calls: number) => () =>
    rolledBack(PART, async () => {
      let written = 0;
      for (let i = 0; i < calls; i++) {
        written += await write(
          values.slice(i * 1000, (i + 1) * 1000),
          "created",
        );
      }
      return written;
    });
  return [
    [
      "write change one value",
      () =>
        rolledBack(PART, () =>
          write(changes(1, { [field(11)]: 123 }), "changed"),
        ),
    ],
    [
      "write change 1000 entries",
      () =>
        rolledBack(PART, () =>
          write(changes(1000, { [field(29)]: option(29, 5) }), "changed"),
        ),
    ],
    [
      "write delete an account named in person fields",
      () =>
        rolledBack(ADMIN, () =>
          withActingAccount(ADMIN, async (client) => {
            const { rows } = await client.query<{
              result: { status: string };
            }>("SELECT app.delete_account($1) AS result", [GONE]);
            return ok(rows[0]!.result, "deleted").status;
          }),
        ),
    ],
    ["write create 1000 entries", create(1)],
    ["write create 10000 entries in ten calls", create(10)],
  ];
}

async function time([name, run]: Case): Promise<void> {
  // The first run only fills the caches.
  let result = await run();
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now();
    result = await run();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)]!;
  console.log(
    `| ${name} | ${median.toFixed(1)} | ${times.at(-1)!.toFixed(1)} | ${result} |`,
  );
}

async function sizes(admin: Client): Promise<void> {
  const { rows } = await admin.query<{ name: string; mb: string }>(
    `SELECT name, round(bytes / 1048576.0, 1)::text AS mb FROM (
       SELECT 'app.base_entry with indexes' AS name, pg_total_relation_size('app.base_entry') AS bytes, 0 AS n
       UNION ALL SELECT 'table with toast', pg_table_size('app.base_entry'), 1
       UNION ALL SELECT indexrelid::regclass::text, pg_relation_size(indexrelid), 2
         FROM pg_index WHERE indrelid = 'app.base_entry'::regclass) s ORDER BY n, name`,
  );
  console.log("\n| Size | MB |\n| --- | ---: |");
  for (const { name, mb } of rows) console.log(`| ${name} | ${mb} |`);
}

async function measure(admin: Client, only: string): Promise<void> {
  const { rows: filled } = await admin.query(
    "SELECT 1 FROM app.workspace WHERE name = $1",
    [MARKER],
  );
  if (!filled.length) throw new Error("The database is not filled");
  console.log(
    `${BIG} entries in the big table, ${SMALL} small bases with ${SMALL_ENTRIES}, seed ${SEED}, ${RUNS} runs.`,
  );
  await sizes(admin);
  console.log("\n| Case | Median ms | Maximum ms | Result |");
  console.log("| --- | ---: | ---: | --- |");
  for (const test of reads(await lastPage(admin))) {
    if (test[0].includes(only)) await time(test);
  }
  const { rows: docs } = await admin.query<{
    values: Record<string, unknown>;
  }>(
    "SELECT doc AS values FROM app.base_entry WHERE table_id = $1 ORDER BY position LIMIT 10000",
    [TABLE],
  );
  for (const test of writes(docs)) {
    if (!test[0].includes(only)) continue;
    await time(test);
    // What was rolled back leaves dead rows behind.
    await admin.query("VACUUM ANALYZE app.base_entry");
  }
}

async function main(): Promise<void> {
  const [mode, only = ""] = process.argv.slice(2);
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
  if (BIG < 10_000 || SMALL < 1 || SMALL_ENTRIES < 1 || RUNS < 1) {
    throw new Error(
      "MEASURE_BIG >= 10000, MEASURE_SMALL, MEASURE_SMALL_ENTRIES and MEASURE_RUNS >= 1",
    );
  }
  const admin = new Client({ connectionString: MEASURE_ADMIN_URL });
  await admin.connect();
  try {
    if (mode === "fill") return await fill(admin);
    const app = new URL(MEASURE_APP_URL);
    Object.assign(process.env, {
      DB_HOST: app.hostname,
      DB_PORT: app.port || "5432",
      DB_NAME: app.pathname.slice(1),
      DB_USER: app.username,
      DB_PASSWORD: decodeURIComponent(app.password),
    });
    try {
      await measure(admin, only);
    } finally {
      await closePool();
    }
  } finally {
    await admin.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

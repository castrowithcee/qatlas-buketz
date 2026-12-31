// Imports a base through the real domain operations into a throwaway, migrated database and measures
// every step, then imports the same file once more: two tables with twenty fields each, of which one
// links them from both sides.
//
//   npx esbuild tests/load/base-import.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js
//
// Afterwards it writes a thousand entries in one call, and tells how long the worker takes to bring
// everything into the search. In the end it changes a value of ten thousand entries, a thousand in a call,
// and tells what the history takes for ten thousand changes of the import and of these calls, with its
// indexes. It leaves out what the version does not have yet, so that the script also runs on an earlier one.
//
// Refuses a database that holds accounts. No worker may run on it, because the script does the jobs
// itself. MEASURE_ENTRIES sets the entries of both tables together (default 10000), MEASURE_LINKS the
// links between them (default 20000), MEASURE_RUNS how often, each time into another base (default 3).
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Client } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { writeBaseEntries } from "@/lib/bases";
import { closePool } from "@/lib/db";
import {
  BASE_IMPORT_JOB,
  beginBaseUpload,
  createBaseImport,
  getBaseImport,
  releaseBaseUpload,
  requestBaseExecution,
  requestBasePreview,
  requestBaseReading,
  runBaseImport,
  type BaseImport,
  type BaseImportState,
} from "@/lib/import/bases";
import { getStorage } from "@/lib/storage";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const ENTRIES = env("MEASURE_ENTRIES", 10_000);
const LINKS = env("MEASURE_LINKS", 20_000);
const RUNS = env("MEASURE_RUNS", 3);
const PER_TABLE = ENTRIES / 2;
const PER_ENTRY = LINKS / PER_TABLE;

const TYPES = [
  ...Array<string>(8).fill("text"),
  "long_text",
  ...Array<string>(4).fill("number"),
  "date",
  "date",
  "checkbox",
  "single_select",
  "single_select",
  "multi_select",
];
const WORDS = "Regal Kabel Lampe Tisch Rohr Ventil Platte Schraube".split(" ");
const OPTIONS = Array.from({ length: 10 }, (_, k) => ({
  id: `o${k}`,
  name: `Option ${k}`,
}));

/** A value that differs from entry to entry, the same in every run. */
function valueOf(type: string, n: number, field: number): unknown {
  const pick = (n * 7919 + field * 104_729) % 9973;
  const words = (count: number) =>
    Array.from({ length: count }, (_, i) => WORDS[(pick + i * 3) % 8]).join(
      " ",
    );
  switch (type) {
    case "text":
      return `${words(2)} ${n}`;
    case "long_text":
      return words(40);
    case "number":
      return pick / 4;
    case "date":
      return new Date(Date.UTC(2024, 0, 1 + (pick % 1000)))
        .toISOString()
        .slice(0, 10);
    case "checkbox":
      return pick % 3 === 0;
    case "single_select":
      return `o${pick % 10}`;
    default:
      return [`o${pick % 10}`, `o${(pick + 3) % 10}`];
  }
}

function makeFile(): Buffer {
  const table = (id: string, other: string) => ({
    id,
    name: `Tabelle ${id}`,
    fields: [
      ...TYPES.map((type, i) => ({
        id: `f${i}`,
        name: `Feld ${i}`,
        type,
        ...(type.endsWith("select") && { options: OPTIONS }),
      })),
      {
        id: "l",
        name: "Verknüpft",
        type: "link",
        link: { kind: "entry", multiple: true, table: other, otherSide: "l" },
      },
    ],
    entries: Array.from({ length: PER_TABLE }, (_, n) => ({
      id: `${id}${n}`,
      values: {
        ...Object.fromEntries(
          TYPES.map((type, i) => [`f${i}`, valueOf(type, n, i)]),
        ),
        // Of the one table alone, the other one shows them as well.
        ...(id === "a" && {
          l: Array.from(
            { length: PER_ENTRY },
            (_, k) => `b${(n * 31 + k * 977) % PER_TABLE}`,
          ),
        }),
      },
    })),
  });
  return Buffer.from(
    JSON.stringify({
      format: "qatlas-one-base",
      formatVersion: 1,
      source: "messung",
      base: { name: "Messung" },
      tables: [table("a", "b"), table("b", "a")],
    }),
  );
}

function ok<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
}

async function setup(admin: Client): Promise<{ actor: Actor; ws: string }> {
  const { rows } = await admin.query<{ empty: boolean }>(
    "SELECT NOT EXISTS (SELECT 1 FROM app.auth_user) AS empty",
  );
  if (!rows[0]!.empty) throw new Error("The database holds accounts");
  const [accountId, ws] = [randomUUID(), randomUUID()];
  await admin.query(
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${accountId}', 'M', 'import@example.test', true);
     INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Messung');
     INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
       SELECT '${ws}', '${accountId}', id FROM app.role WHERE workspace_id IS NULL AND key = 'member'`,
  );
  return { actor: { accountId }, ws };
}

async function newBase(admin: Client, ws: string, actor: Actor) {
  const base = randomUUID();
  await admin.query(
    `INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws}', 'B');
     INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
       SELECT '${base}', '${ws}', 'base', '${actor.accountId}', id
         FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager'`,
  );
  return base;
}

/** Does all jobs, also those that a job leaves for the next one. */
async function work(admin: Client): Promise<void> {
  for (;;) {
    const { rows } = await admin.query<{ payload: unknown }>(
      "DELETE FROM app.job WHERE type = $1 RETURNING payload",
      [BASE_IMPORT_JOB],
    );
    if (rows.length === 0) return;
    for (const { payload } of rows) await runBaseImport(payload, true);
  }
}

type Times = [step: string, ms: number][];

/** Imports the file, with the time of every step. */
async function importInto(
  admin: Client,
  actor: Actor,
  base: string,
  file: Buffer,
): Promise<{ done: BaseImport; times: Times }> {
  const times: Times = [];
  const timed = async (step: string, fn: () => Promise<BaseImportState>) => {
    const start = performance.now();
    const { id } = await fn();
    await work(admin);
    times.push([step, performance.now() - start]);
    const state = (await getBaseImport(actor, id))!;
    if (state.status === "failed") throw new Error(String(state.errorCode));
    return state;
  };
  const made = ok(
    await createBaseImport(actor, base, { format: "qatlas-one-base" }),
    "created",
  ).import;
  const { upload } = ok(await beginBaseUpload(actor, made.id), "begun");
  const stored = await getStorage().write(
    upload.storageKey,
    Readable.from([file]),
    file.length,
  );
  ok(
    await releaseBaseUpload(actor, upload, {
      ...stored,
      contentType: "application/json",
    }),
    "released",
  );
  const read = await timed(
    "read",
    async () =>
      ok(await requestBaseReading(actor, made.id, made.version), "requested")
        .import,
  );
  const previewed = await timed(
    "preview",
    async () =>
      ok(await requestBasePreview(actor, read.id, read.version), "requested")
        .import,
  );

  // Where the execution is tells the table of its entries.
  const ends = new Map<string, number>();
  const start = performance.now();
  const watch = async () => {
    const { rows } = await admin.query<{ entry: boolean; links: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM app.base_import_item WHERE import_id = $1 AND step = 'entry') AS entry,
              EXISTS (SELECT 1 FROM app.base_import_item WHERE import_id = $1 AND step <> 'done') AS links`,
      [made.id],
    );
    if (!rows[0]!.entry && !ends.has("entries")) {
      ends.set("entries", performance.now() - start);
    }
    if (!rows[0]!.links && !ends.has("links")) {
      ends.set("links", performance.now() - start);
    }
  };
  let isWatching = true;
  const watcher = (async () => {
    while (isWatching && !ends.has("links")) {
      await watch();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  })();
  const done = await timed(
    "execution with reconciliation",
    async () =>
      ok(
        await requestBaseExecution(actor, made.id, previewed.version),
        "requested",
      ).import,
  );
  isWatching = false;
  await watcher;
  const whole = times.pop()!;
  const entries = ends.get("entries") ?? whole[1];
  const links = ends.get("links") ?? whole[1];
  times.push(
    ["structure and entries", entries],
    ["links", links - entries],
    ["settings and reconciliation", whole[1] - links],
    whole,
  );
  return { done, times };
}

/** One call with the values of a thousand entries, as pasting them does. */
async function writeAtOnce(
  admin: Client,
  actor: Actor,
  base: string,
): Promise<Times> {
  const { rows } = await admin.query<{ table: string; field: string }>(
    `SELECT f.table_id AS "table", f.id AS field FROM app.base_field f
      WHERE f.table_id = (SELECT id FROM app.base_table WHERE base_id = $1 ORDER BY id LIMIT 1)
        AND f.type IN ('text', 'long_text') ORDER BY f.position`,
    [base],
  );
  const start = performance.now();
  ok(
    await writeBaseEntries(
      actor,
      base,
      rows[0]!.table,
      Array.from({ length: 1000 }, (_, n) => ({
        values: Object.fromEntries(
          rows.map(({ field }, i) => [field, valueOf("text", n, i)]),
        ),
      })),
    ),
    "written",
  );
  return [["1000 entries in one call", performance.now() - start]];
}

/** What the worker does for the search until nothing waits any more. */
async function indexWaiting(admin: Client): Promise<Times> {
  const { rows } = await admin.query<{ known: boolean }>(
    "SELECT to_regprocedure('app.index_waiting_entries()') IS NOT NULL AS known",
  );
  if (!rows[0]!.known) return [];
  const start = performance.now();
  let more = true;
  while (more) {
    const { rows } = await admin.query<{ more: boolean }>(
      "SELECT app.index_waiting_entries() AS more",
    );
    more = rows[0]!.more;
  }
  return [["search, by the worker", performance.now() - start]];
}

const HISTORY = ["line", "part", "change", "conversion"].map(
  (name) => `app.base_history_${name}`,
);
/** The changes in the history and what it takes on disk, null on a version without one. */
async function historySize(
  admin: Client,
): Promise<{ changes: number; bytes: number } | null> {
  const { rows } = await admin.query<{ known: boolean }>(
    "SELECT to_regclass('app.base_history_change') IS NOT NULL AS known",
  );
  if (!rows[0]!.known) return null;
  // Without the rows that updates have left behind, which later ones fill again.
  await admin.query(`VACUUM FULL ${HISTORY.join(", ")}`);
  const size = await admin.query<{ changes: number; bytes: number }>(
    `SELECT (SELECT count(*) FROM app.base_history_change)::float8 AS changes,
            (SELECT sum(pg_total_relation_size(name::regclass)) FROM unnest($1::text[]) name)::float8 AS bytes`,
    [HISTORY],
  );
  return size.rows[0]!;
}

/** Changes a number in ten thousand entries, a thousand in a call. */
async function changeValues(
  admin: Client,
  actor: Actor,
  base: string,
): Promise<Times> {
  const { rows } = await admin.query<{
    table: string;
    field: string;
    entries: { id: string; version: number }[];
  }>(
    `SELECT t.id AS "table",
            (SELECT f.id FROM app.base_field f WHERE f.table_id = t.id AND f.type = 'number' ORDER BY f.position LIMIT 1) AS field,
            (SELECT json_agg(json_build_object('id', e.id, 'version', e.version) ORDER BY e.position, e.id)
               FROM app.base_entry e WHERE e.table_id = t.id) AS entries
       FROM app.base_table t WHERE t.base_id = $1`,
    [base],
  );
  const calls = rows
    .flatMap(({ table, field, entries }) =>
      Array.from({ length: Math.ceil(entries.length / 1000) }, (_, n) => ({
        table,
        inputs: entries
          .slice(n * 1000, n * 1000 + 1000)
          .map(({ id, version }, k) => ({
            id,
            version,
            values: { [field]: n * 1000 + k + 0.5 },
          })),
      })),
    )
    .slice(0, 10);
  const start = performance.now();
  for (const { table, inputs } of calls) {
    ok(await writeBaseEntries(actor, base, table, inputs), "written");
  }
  return [
    [`one value in ${calls.length} calls of 1000`, performance.now() - start],
  ];
}

async function measure(admin: Client): Promise<void> {
  const { actor, ws } = await setup(admin);
  const file = makeFile();
  const head = async () => {
    const { rows } = await admin.query<{ seq: string }>(
      "SELECT COALESCE(max(seq), 0)::text AS seq FROM app.change WHERE workspace_id = $1",
      [ws],
    );
    return rows[0]!.seq;
  };
  console.log(
    `${ENTRIES} entries with 20 fields and ${LINKS} links in two tables, ${(file.length / 1048576).toFixed(1)} MiB.`,
  );
  const columns = new Map<string, number[]>();
  const keep = (name: string, times: Times) => {
    for (const [step, ms] of times) {
      const key = `${name}: ${step}`;
      columns.set(key, [...(columns.get(key) ?? []), ms]);
    }
  };
  let last = "";
  for (let run = 0; run < RUNS; run++) {
    const base = await newBase(admin, ws, actor);
    const first = await importInto(admin, actor, base, file);
    keep("first", first.times);
    const { entries, links, exceptions } = first.done.reconciliation!;
    if (
      entries.base !== ENTRIES ||
      entries.different > 0 ||
      links.base !== links.source ||
      exceptions > 0
    ) {
      throw new Error(JSON.stringify(first.done.reconciliation));
    }
    const before = await head();
    const second = await importInto(admin, actor, base, file);
    keep("second", second.times);
    if (
      second.done.execution!.unchanged !== ENTRIES ||
      before !== (await head())
    ) {
      throw new Error("The second import has changed something");
    }
    keep("then", await writeAtOnce(admin, actor, base));
    keep("then", await indexWaiting(admin));
    last = base;
  }
  const imported = await historySize(admin);
  keep("last", await changeValues(admin, actor, last));
  const changed = await historySize(admin);
  console.log("\n| Step | Median ms | Maximum ms |\n| --- | ---: | ---: |");
  for (const [step, all] of columns) {
    const sorted = all.toSorted((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    console.log(
      `| ${step} | ${median.toFixed(0)} | ${sorted.at(-1)!.toFixed(0)} |`,
    );
  }
  if (!imported || !changed) return;
  const tell = (what: string, changes: number, bytes: number) =>
    console.log(
      `${what}: ${changes} changes, ${((bytes / changes) * (10_000 / 1_048_576)).toFixed(1)} MiB for 10,000`,
    );
  console.log("\nHistory with its indexes:");
  tell("Imported and created", imported.changes, imported.bytes);
  tell(
    "One value changed",
    changed.changes - imported.changes,
    changed.bytes - imported.bytes,
  );
}

async function main(): Promise<void> {
  const { MEASURE_ADMIN_URL, MEASURE_APP_URL } = process.env;
  if (!MEASURE_ADMIN_URL || !MEASURE_APP_URL) {
    throw new Error(
      "Expected MEASURE_ADMIN_URL and MEASURE_APP_URL of a throwaway database",
    );
  }
  if (!Number.isInteger(PER_TABLE) || !Number.isInteger(PER_ENTRY)) {
    throw new Error(
      "MEASURE_ENTRIES has to be even, and MEASURE_LINKS a multiple of half of it",
    );
  }
  const app = new URL(MEASURE_APP_URL);
  const storage = await mkdtemp(join(tmpdir(), "qatlas-one-measure-"));
  Object.assign(process.env, {
    DB_HOST: app.hostname,
    DB_PORT: app.port || "5432",
    DB_NAME: app.pathname.slice(1),
    DB_USER: app.username,
    DB_PASSWORD: decodeURIComponent(app.password),
    // Only to tell the addresses of the instance from others, nothing is signed.
    PUBLIC_URL: "http://measure.test",
    BETTER_AUTH_SECRET: "x".repeat(32),
    STORAGE_DRIVER: "filesystem",
    STORAGE_PATH: storage,
  });
  const admin = new Client({ connectionString: MEASURE_ADMIN_URL });
  await admin.connect();
  try {
    await measure(admin);
  } finally {
    await closePool();
    await admin.end();
    await rm(storage, { recursive: true });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

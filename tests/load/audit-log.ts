// Fills a throwaway, migrated database with an audit log of a million contents and measures what the
// log costs: deleting 10,000 entries of a base in one statement and saving without deleting, each with
// and without the log (its triggers on the table turned off), and reading, filtering and searching it
// as an owner and as an admin who sees one of 200 projects. All data is made up.
//
//   npx esbuild tests/load/audit-log.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js fill | measure [part of a case name]
//
// fill refuses a database that holds accounts, measure one that fill did not fill. The admin URL must
// be a superuser. Sizes come from MEASURE_ITEMS, MEASURE_LINE, MEASURE_DELETE, MEASURE_SAVES and
// MEASURE_RUNS. Writes are rolled back, so their times are those of the statements without the commit.
// Exits with 1 when the median of a case of reading takes more than a second.
import { createHash } from "node:crypto";
import { Client } from "pg";
import {
  listAuditContents,
  listAuditLines,
  type AuditContentCursor,
  type AuditFilter,
} from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import { closePool } from "@/lib/db";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const ITEMS = env("MEASURE_ITEMS", 1_000_000);
/** Entries of the one large line, with one content each. */
const LINE = env("MEASURE_LINE", 40_000);
const DELETE = env("MEASURE_DELETE", 10_000);
const SAVES = env("MEASURE_SAVES", 200);
const RUNS = env("MEASURE_RUNS", 11);
/** Contents of every other entry, two entries make a line. */
const PER_ENTRY = 50;
const PROJECTS = 200;
const READ_LIMIT_MS = 1000;
const MARKER = "Audit log measurement";

const uuid = (key: string) => {
  const hex = createHash("md5").update(key).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const OWNER: Actor = { accountId: uuid("owner") };
const ADMIN: Actor = { accountId: uuid("admin") };
const WORKSPACE = uuid("workspace");
const BASE = uuid("base");
const TABLE = uuid("table");
const FIELD = uuid("field");
const PAGE = uuid("page");
const TASK = uuid("task");
const LARGE_LINE = uuid("large line");

function data(): string[] {
  const ws = `'${WORKSPACE}'::uuid`;
  const id = (key: string) => `md5(${key})::uuid`;
  const projects = `generate_series(1, ${PROJECTS}) p`;
  const entries = Math.ceil((ITEMS - LINE) / PER_ENTRY);
  /** The large line is older than all others and in the project that the admin sees. */
  const log = (
    entry: string,
    line: string,
    starts: string,
    project: string,
    objects: number,
    at: string,
    series: string,
  ) =>
    `INSERT INTO app.audit_entry (line_id, line_key, starts_line, workspace_id, action, place_id, actor, account_id,
                                  channel, object_kind, is_final, objects, at)
       SELECT ${line}, ${line}, ${starts}, ${ws}, 'deleted', ${id(`'project' || ${project}`)}, 'person',
              '${OWNER.accountId}', 'app', 'task', false, ${objects}, ${at}
         FROM ${series} ${entry} ORDER BY ${entry}`;
  const words = (n: string) =>
    `'Inhalt ' || ${n} || ' wort' || (${n} % 1000) || CASE WHEN ${n} % 2 = 0 THEN ' bericht' ELSE '' END
       || CASE WHEN ${n} % 100000 = 1 THEN ' selten' ELSE '' END`;
  const items = (where: string, title: string, series: string) =>
    `INSERT INTO app.audit_item (entry_id, workspace_id, place_id, object_id, title, title_id)
       SELECT e.id, e.workspace_id, e.place_id, ${id("e.id || ':' || i")}, ${title}, ${id("e.id || ':' || i")}
         FROM app.audit_entry e CROSS JOIN ${series}
        WHERE ${where} ORDER BY e.id`;
  return [
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
       ('${OWNER.accountId}', 'Owner', '${OWNER.accountId}@measure.test', true, true),
       ('${ADMIN.accountId}', 'Admin', '${ADMIN.accountId}@measure.test', true, true)`,
    `INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
       SELECT 'x', 'x', id, true FROM app.auth_user`,
    `INSERT INTO app.workspace (id, name) VALUES (${ws}, '${MARKER}')`,
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
       SELECT ${ws}, a.id, r.id FROM (VALUES ('${OWNER.accountId}'::uuid, 'owner'), ('${ADMIN.accountId}', 'admin')) a (id, key)
         JOIN app.role r ON r.workspace_id IS NULL AND r.level = 'workspace' AND r.key = a.key`,
    "SET session_replication_role = replica",
    `INSERT INTO app.place (id, workspace_id, kind)
       SELECT ${id("'project' || p")}, ${ws}, 'project' FROM ${projects}
       UNION ALL SELECT '${BASE}', ${ws}, 'base'`,
    // With the lists that the workspace got from its trigger.
    `INSERT INTO app.project (id, workspace_id, name, code, status_list_id, status_list_owner_id, type_list_id,
                              type_list_owner_id)
       SELECT ${id("'project' || p")}, ${ws}, 'Projekt ' || p, 'P' || p, s.id, s.owner_id, t.id, t.owner_id
         FROM ${projects}, app.status_list s, app.type_list t`,
    "INSERT INTO app.project_code (project_id, code, workspace_id) SELECT id, code, workspace_id FROM app.project",
    `INSERT INTO app.base (id, workspace_id, name) VALUES ('${BASE}', ${ws}, 'Base')`,
    `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
       SELECT ${id("'project1'")}, ${ws}, 'project', '${ADMIN.accountId}', r.id FROM app.role r
        WHERE r.workspace_id IS NULL AND r.key = 'project_viewer'`,
    `INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
       VALUES ('${TABLE}', ${ws}, '${BASE}', 'Table', 1)`,
    `INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
       VALUES ('${FIELD}', ${ws}, '${BASE}', '${TABLE}', 'Name', 'text', 1)`,
    `INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
       SELECT ${id("'entry' || n")}, ${ws}, '${BASE}', '${TABLE}', jsonb_build_object('${FIELD}', 'Eintrag ' || n), n,
              '${OWNER.accountId}', '${OWNER.accountId}' FROM generate_series(1, ${DELETE}) n`,
    `INSERT INTO app.page (id, workspace_id, place_id, title, position)
       VALUES ('${PAGE}', ${ws}, ${id("'project1'")}, 'Seite', 1)`,
    `INSERT INTO app.task (id, workspace_id, title, status_id)
       SELECT '${TASK}', ${ws}, 'Aufgabe', s.id FROM app.task_status s WHERE s.workspace_id = ${ws} LIMIT 1`,
    `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${TASK}', ${id("'project1'")}, ${ws})`,
    log(
      "n",
      `'${LARGE_LINE}'::uuid`,
      "n = 1",
      "1",
      1,
      `now() - interval '600 days' + n * interval '1 second'`,
      `generate_series(1, ${LINE})`,
    ),
    items(
      `e.line_id = '${LARGE_LINE}'`,
      `'Archiv ' || ${words("e.id")}`,
      "generate_series(1, 1) i",
    ),
    log(
      "n",
      id("'line' || ((n - 1) / 2)"),
      "n % 2 = 1",
      `(1 + (n - 1) / 2 % ${PROJECTS})`,
      PER_ENTRY,
      `now() - interval '500 days' + n * (interval '499 days' / ${entries})`,
      `generate_series(1, ${entries})`,
    ),
    items(
      `e.line_id <> '${LARGE_LINE}'`,
      words("(e.id * 100 + i)"),
      `generate_series(1, ${PER_ENTRY}) i`,
    ),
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

/** Runs once and returns its time and what it did. */
type Case = [name: string, run: () => Promise<[number, string | number]>];

const timed = async <T>(work: () => Promise<T>): Promise<[number, T]> => {
  const start = performance.now();
  const result = await work();
  return [performance.now() - start, result];
};

/** Times only the work, in a transaction of the owner that is rolled back. */
async function write(
  admin: Client,
  table: string,
  logged: boolean,
  work: () => Promise<number>,
): Promise<[number, number]> {
  await admin.query("BEGIN");
  try {
    await admin.query("SELECT set_config('buketz.acting_account', $1, true)", [
      OWNER.accountId,
    ]);
    if (!logged) {
      const { rows } = await admin.query<{ name: string }>(
        `SELECT t.tgname AS name FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = $1::regclass AND p.proname LIKE 'audit\\_%'`,
        [table],
      );
      for (const { name } of rows) {
        await admin.query(`ALTER TABLE ${table} DISABLE TRIGGER ${name}`);
      }
    }
    return await timed(work);
  } finally {
    await admin.query("ROLLBACK");
  }
}

function writes(admin: Client): Case[] {
  const changed = async (text: string, values: unknown[]) =>
    (await admin.query(text, values)).rowCount ?? 0;
  const often = (text: string, values: unknown[]) => async () => {
    let total = 0;
    for (let i = 0; i < SAVES; i++) total += await changed(text, values);
    return total;
  };
  const cases: [string, string, () => Promise<number>][] = [
    [
      `delete ${DELETE} entries in one statement`,
      "app.base_entry_with_trash",
      () =>
        changed(
          "UPDATE app.base_entry_with_trash SET deleted_at = clock_timestamp() WHERE table_id = $1",
          [TABLE],
        ),
    ],
    [
      `save a task ${SAVES} times`,
      "app.task",
      often("UPDATE app.task SET title = title || 'x' WHERE id = $1", [TASK]),
    ],
    [
      `save a page ${SAVES} times`,
      "app.page",
      often("UPDATE app.page SET version = version + 1 WHERE id = $1", [PAGE]),
    ],
    [
      `save an entry of a base ${SAVES} times`,
      "app.base_entry_with_trash",
      often(
        "UPDATE app.base_entry_with_trash SET doc = jsonb_set(doc, ARRAY[$2], to_jsonb(version)), version = version + 1 WHERE id = $1",
        [uuid("entry1"), FIELD],
      ),
    ],
  ];
  return cases.flatMap(([name, table, work]) =>
    [true, false].map((logged): Case => [
      `${name}, ${logged ? "with" : "without"} the log`,
      () => write(admin, table, logged, work),
    ]),
  );
}

function ok<T extends { status: string }>(result: T) {
  if (result.status !== "ok") throw new Error(result.status);
  return result as Extract<T, { status: "ok" }>;
}

async function reads(admin: Client): Promise<Case[]> {
  const { rows } = await admin.query<{ entry: string }>(
    "SELECT id::text AS entry FROM app.audit_entry WHERE line_id = $1 ORDER BY id OFFSET $2 LIMIT 1",
    [LARGE_LINE, Math.floor(LINE / 2)],
  );
  const middle: AuditContentCursor = { entry: rows[0]!.entry, item: "0" };
  const day = (daysAgo: number) =>
    new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  const read =
    (work: () => Promise<{ items: unknown[] }>): Case[1] =>
    async () => {
      const [ms, { items }] = await timed(work);
      return [ms, items.length];
    };
  const filters: [string, AuditFilter][] = [
    ["list", {}],
    ["filter by kind", { actions: ["deleted"] }],
    ["filter by person", { accountIds: [OWNER.accountId] }],
    ["filter by a place", { placeIds: [uuid("project1")] }],
    ["filter by a month half a year ago", { from: day(210), to: day(180) }],
    ["filter by the API", { channels: ["api"] }],
    ["search a rare word", { search: "selten" }],
    ["search a common word", { search: "bericht" }],
    ["search a word of one old line", { search: "archiv" }],
    ["search a word without a hit", { search: "gibtesnicht" }],
  ];
  return (
    [
      ["owner", OWNER],
      ["admin", ADMIN],
    ] as const
  ).flatMap(([who, actor]): Case[] => {
    const contents = (input: { search?: string; after?: AuditContentCursor }) =>
      read(async () =>
        ok(
          await listAuditContents(actor, WORKSPACE, LARGE_LINE, {
            search: input.search,
            limit: 100,
            after: input.after ?? null,
          }),
        ),
      );
    return [
      ...filters.map(([name, filter]): Case => [
        `${who}: ${name}`,
        read(async () =>
          ok(
            await listAuditLines(actor, WORKSPACE, {
              ...filter,
              limit: 50,
              after: null,
            }),
          ),
        ),
      ]),
      [`${who}: contents of a line of ${LINE} entries`, contents({})],
      [`${who}: contents from its middle`, contents({ after: middle })],
      [`${who}: contents, search`, contents({ search: "selten" })],
    ];
  });
}

/** Whether the median is within the limit. */
async function time([name, run]: Case, limit: number): Promise<boolean> {
  // The first run only fills the caches.
  let [, result] = await run();
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const [ms, last] = await run();
    times.push(ms);
    result = last;
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)]!;
  console.log(
    `| ${name} | ${median.toFixed(1)} | ${times.at(-1)!.toFixed(1)} | ${result} |`,
  );
  return median <= limit;
}

async function measure(admin: Client, only: string): Promise<void> {
  const { rows } = await admin.query(
    "SELECT 1 FROM app.workspace WHERE name = $1",
    [MARKER],
  );
  if (!rows.length) throw new Error("The database is not filled");
  console.log(`${ITEMS} contents, ${RUNS} runs.\n`);
  console.log("| Case | Median ms | Maximum ms | Result |");
  console.log("| --- | ---: | ---: | --- |");
  const slow: string[] = [];
  for (const test of await reads(admin)) {
    if (test[0].includes(only) && !(await time(test, READ_LIMIT_MS))) {
      slow.push(test[0]);
    }
  }
  for (const test of writes(admin)) {
    if (!test[0].includes(only)) continue;
    await time(test, Infinity);
    // What was rolled back leaves dead rows behind.
    await admin.query(
      "VACUUM ANALYZE app.base_entry_with_trash, app.task, app.page",
    );
  }
  if (slow.length) {
    console.error(`Slower than ${READ_LIMIT_MS} ms: ${slow.join(", ")}`);
    process.exitCode = 1;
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
  if (LINE < 2 || ITEMS <= LINE || DELETE < 1 || SAVES < 1 || RUNS < 1) {
    throw new Error("MEASURE_ITEMS > MEASURE_LINE >= 2, the others >= 1");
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

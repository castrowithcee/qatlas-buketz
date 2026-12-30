// Fills a throwaway, migrated database with one base of orders and customers and an app over it, and measures what
// whoever only has access to the app gets of the entries: the own ones by a person at the entry and by one at the
// customer that it links to, for an account with few of them, one with many and one with none. A single entry is read
// as an own one, one of somebody else and one that does not exist, in turns, so that their times can be compared.
//
//   npx esbuild tests/load/app-entries.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js fill | measure
//
// fill refuses a database that holds accounts, measure one that fill did not fill. Sizes come from MEASURE_BIG,
// MEASURE_RUNS and MEASURE_ENTRY_RUNS. Times are those of the whole operation.
import { createHash } from "node:crypto";
import { Client } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  getAppEntry,
  listAppEntries,
  summarizeAppView,
  type AppEntriesQuery,
} from "@/lib/apps/entries";
import { closePool } from "@/lib/db";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const BIG = env("MEASURE_BIG", 100_000);
const RUNS = env("MEASURE_RUNS", 21);
const ENTRY_RUNS = env("MEASURE_ENTRY_RUNS", 401);
const CUSTOMERS = BIG / 5;
/** So many of the orders are those of one customer, and of one account besides. */
const MANY = BIG / 10;
const PEOPLE = 1000;
const TEXTS = 12;
const MARKER = "qatlas-one app entry measurement";

/** The same ids as md5(key)::uuid in SQL. */
const uuid = (key: string) =>
  createHash("md5")
    .update(key)
    .digest("hex")
    .replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
const [WORKSPACE, BASE, ORDERS, CUSTOMER_TABLE, APP, VIEW] = [
  "workspace",
  "base",
  "orders",
  "customers",
  "app",
  "view",
].map(uuid) as [string, string, string, string, string, string];
const field = (name: string) => uuid(`field ${name}`);
const account = (n: number): Actor => ({ accountId: uuid(`account${n}`) });
/** The first one has many orders, the second a few, the last none at all. */
const [POPULAR, USUAL, NOBODY] = [account(1), account(2), account(PEOPLE + 1)];
const OPTIONS = ["open", "sent", "paid"];

const PAGES = { link: "seitelink000", direct: "seitedirekt0" };
const FREE = "seiteansicht";
const BLOCKS = { link: "blocklink000", direct: "blockdirekt0" };
type Way = keyof typeof PAGES;

const frame = { x: 0, w: 12, h: 1 };
const own = {
  link: [field("customer"), field("contact")],
  direct: [field("who")],
};
const document = {
  version: 1,
  pages: [
    ...(["link", "direct"] as const).map((way) => ({
      id: PAGES[way],
      name: way,
      kind: "list",
      tableId: ORDERS,
      subtitleFieldId: field("amount"),
      own: own[way],
      blocks: ["state", "due", "text1", "text2", "customer", "region"].map(
        (name, y) => ({
          ...frame,
          id: `${PAGES[way].slice(0, 10)}f${y}`,
          y,
          type: name === "customer" ? "linked" : "field",
          fieldId: field(name),
        }),
      ),
    })),
    {
      id: FREE,
      name: "Ansichten",
      kind: "free",
      blocks: (["link", "direct"] as const).map((way, y) => ({
        ...frame,
        id: BLOCKS[way],
        y,
        type: "view",
        viewId: VIEW,
        own: own[way],
      })),
    },
  ],
};
const views = {
  [VIEW]: {
    tableId: ORDERS,
    name: "Bestellungen",
    presentation: "board",
    options: {
      filter: {
        match: "all",
        conditions: [
          { fieldId: field("amount"), comparison: "gte", values: [10] },
        ],
      },
      sort: [{ fieldId: field("due"), descending: true }],
      group: { fieldId: field("state") },
      fields: ["name", "amount", "due", "customer", "region"].map(field),
      widths: {},
      summaries: { [field("amount")]: "sum", [field("region")]: "count" },
    },
  },
};

// ------------------------------------------------------------------------------------------ fill

function data(): string[] {
  const ws = `'${WORKSPACE}'::uuid`;
  const base = `'${BASE}'::uuid`;
  const json = (value: object) => `'${JSON.stringify(value)}'::jsonb`;
  const fields: [table: string, name: string, type: string][] = [
    [CUSTOMER_TABLE, "cname", "text"],
    [CUSTOMER_TABLE, "contact", "person"],
    [CUSTOMER_TABLE, "place", "text"],
    [ORDERS, "name", "text"],
    [ORDERS, "amount", "number"],
    [ORDERS, "due", "date"],
    [ORDERS, "state", "single_select"],
    [ORDERS, "who", "person"],
    [ORDERS, "customer", "link"],
    [ORDERS, "region", "lookup"],
    ...Array.from({ length: TEXTS }, (_, n): [string, string, string] => [
      ORDERS,
      `text${n + 1}`,
      "text",
    ]),
  ];
  const entries = (table: string, key: string, doc: string, count: number) =>
    `INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
       SELECT md5('${key}' || n)::uuid, ${ws}, ${base}, '${table}', jsonb_build_object(${doc}), n,
              '${POPULAR.accountId}'::uuid, '${POPULAR.accountId}'::uuid
         FROM generate_series(1, ${count}) n`;
  /** Of the orders and customers but the first ones, everybody has about as many. */
  const person = "md5('account' || (2 + n % " + (PEOPLE - 1) + "))::uuid";
  return [
    "SET session_replication_role = replica",
    `INSERT INTO app.auth_user (id, name, email, email_verified)
       SELECT md5('account' || n)::uuid, 'Account ' || n, 'app-entries-' || n || '@measure.test', true
         FROM generate_series(1, ${PEOPLE + 1}) n`,
    `INSERT INTO app.workspace (id, name) VALUES (${ws}, '${MARKER}')`,
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
       SELECT ${ws}, u.id, r.id FROM app.auth_user u, app.role r WHERE r.workspace_id IS NULL AND r.key = 'guest'`,
    `INSERT INTO app.place (id, workspace_id, kind) VALUES (${base}, ${ws}, 'base')`,
    `INSERT INTO app.base (id, workspace_id, name) VALUES (${base}, ${ws}, 'Base')`,
    ...[CUSTOMER_TABLE, ORDERS].map(
      (table, n) =>
        `INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', ${ws}, ${base}, 'Table ${n}', ${n})`,
    ),
    ...fields.map(
      ([table, name, type], n) =>
        `INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format, multiple, link_field_id)
           VALUES ('${field(name)}', ${ws}, ${base}, '${table}', '${name}', '${type}', ${n}, ${type === "number" ? "'plain'" : "NULL"},
                   ${type === "link" ? "false" : "NULL"}, ${type === "lookup" ? `'${field("customer")}'` : "NULL"})`,
    ),
    ...OPTIONS.map(
      (name, n) =>
        `INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position)
           VALUES ('${uuid(name)}', ${ws}, ${base}, '${ORDERS}', '${field("state")}', '${name}', 'red', ${n})`,
    ),
    `INSERT INTO app.base_link (field_id, workspace_id, base_id, table_id, target_base_id, target_table_id)
       VALUES ('${field("customer")}', ${ws}, ${base}, '${ORDERS}', ${base}, '${CUSTOMER_TABLE}')`,
    `INSERT INTO app.base_lookup (field_id, workspace_id, base_id, table_id, aggregation, target_base_id, target_table_id, target_field_id)
       VALUES ('${field("region")}', ${ws}, ${base}, '${ORDERS}', 'list', ${base}, '${CUSTOMER_TABLE}', '${field("place")}')`,
    entries(
      CUSTOMER_TABLE,
      "customer",
      `'${field("cname")}', 'Kunde ' || n, '${field("place")}', 'Ort ' || n % 100,
       '${field("contact")}', CASE n WHEN 1 THEN '${POPULAR.accountId}'::uuid ELSE ${person} END`,
      CUSTOMERS,
    ),
    entries(
      ORDERS,
      "order",
      `'${field("name")}', 'Bestellung ' || n, '${field("amount")}', n % 1000, '${field("due")}', DATE '2024-01-01' + n % 1000,
       '${field("state")}', md5((ARRAY['${OPTIONS.join("','")}'])[1 + n % ${OPTIONS.length}])::uuid,
       '${field("who")}', CASE WHEN n % (${BIG} / ${MANY}) = 0 THEN '${POPULAR.accountId}'::uuid ELSE ${person} END,
       ${Array.from({ length: TEXTS }, (_, n) => `'${field(`text${n + 1}`)}', md5(n || 't${n}')`).join(", ")}`,
      BIG,
    ),
    `INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_base_id, target_entry_id, position, target_position)
       SELECT '${field("customer")}', ${base}, md5('order' || n)::uuid, ${base},
              md5('customer' || CASE WHEN n % (${BIG} / ${MANY}) = 0 THEN 1 ELSE 2 + n % (${CUSTOMERS} - 1) END)::uuid, 1, n
         FROM generate_series(1, ${BIG}) n`,
    `INSERT INTO app.base_app (id, workspace_id, base_id, name, position) VALUES ('${APP}', ${ws}, ${base}, 'App', 1)`,
    `INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown, names)
       SELECT '${APP}', ${ws}, ${base}, 1, d.document, d.views, '{"app": {"version": 1, "pages": []}, "views": {}}',
              app.app_entry_names(${base}, d.document, d.views)
         FROM (SELECT ${json(document)} AS document, ${json(views)} AS views) d`,
    `INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, user_id, level)
       SELECT gen_random_uuid(), ${ws}, ${base}, '${APP}', u.id, 'view' FROM app.auth_user u`,
    "SET session_replication_role = origin",
    "VACUUM ANALYZE",
  ];
}

async function fill(admin: Client): Promise<void> {
  const { rows } = await admin.query<{ empty: boolean }>(
    "SELECT NOT EXISTS (SELECT 1 FROM app.auth_user) AS empty",
  );
  if (!rows[0]!.empty) throw new Error("The database holds accounts");
  for (const statement of data()) await admin.query(statement);
}

// ----------------------------------------------------------------------------------------- cases

/** Tells what it found. */
type Run = () => Promise<string | number>;

function ok<T extends { status: string }>(result: T) {
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result as T & { status: "ok" };
}

const page =
  (
    who: Actor,
    pageId: string,
    blockId: string | null,
    query: AppEntriesQuery,
  ) =>
  async () =>
    ok(
      await listAppEntries(
        who,
        { appId: APP, pageId, blockId },
        { ...query, limit: 50, after: null },
      ),
    ).items.length;

function reads(): [string, Run][] {
  const people = { many: POPULAR, few: USUAL, none: NOBODY };
  return Object.entries(people).flatMap(([name, who]) =>
    (["link", "direct"] as const).flatMap((way): [string, Run][] => {
      const told = `${name} own by ${way}`;
      return [
        [`list, ${told}`, page(who, PAGES[way], null, {})],
        [
          `list by name, ${told}`,
          page(who, PAGES[way], null, {
            sort: [{ fieldId: "name", descending: true }],
          }),
        ],
        [`list with a text, ${told}`, page(who, PAGES[way], null, { q: "77" })],
        [`view, ${told}`, page(who, FREE, BLOCKS[way], {})],
        [
          `view in the order of the customers, ${told}`,
          page(who, FREE, BLOCKS[way], {
            sort: [{ fieldId: field("customer"), descending: false }],
          }),
        ],
        [
          `view by a value of the customer, ${told}`,
          page(who, FREE, BLOCKS[way], {
            filter: {
              match: "all",
              conditions: [
                {
                  fieldId: field("region"),
                  comparison: "eq",
                  values: ["Ort 99"],
                },
              ],
            },
          }),
        ],
        [
          `sums and groups, ${told}`,
          async () =>
            ok(
              await summarizeAppView(
                who,
                { appId: APP, pageId: FREE, blockId: BLOCKS[way] },
                {},
              ),
            ).count,
        ],
      ];
    }),
  );
}

/** The value below which this part of the sorted times lies. */
const quantile = (times: number[], part: number) =>
  times[Math.min(times.length - 1, Math.floor(times.length * part))]!;

/** Runs the cases in turns, so that whatever slows the machine down meets all of them alike. */
async function time(cases: [string, Run][], runs: number): Promise<void> {
  const times = cases.map((): number[] => []);
  const results = cases.map((): string | number => "");
  // The first run only fills the caches.
  for (let n = -1; n < runs; n++) {
    for (const i of cases.keys()) {
      const at = (i + n + cases.length) % cases.length;
      const start = performance.now();
      results[at] = await cases[at]![1]();
      if (n >= 0) times[at]!.push(performance.now() - start);
    }
  }
  for (const [at, [name]] of cases.entries()) {
    const sorted = times[at]!.sort((a, b) => a - b);
    const parts = [0.5, 0.05, 0.25, 0.75, 0.95, 1].map((part) =>
      quantile(sorted, part).toFixed(2),
    );
    console.log(`| ${name} | ${parts.join(" | ")} | ${results[at]} |`);
  }
}

const HEAD =
  "| Case | Median ms | 5 % | 25 % | 75 % | 95 % | Maximum | Result |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |";

async function measure(admin: Client): Promise<void> {
  const { rows: filled } = await admin.query(
    "SELECT 1 FROM app.workspace WHERE name = $1",
    [MARKER],
  );
  if (!filled.length) throw new Error("The database is not filled");
  console.log(
    `${BIG} orders, ${CUSTOMERS} customers, ${RUNS} runs, ${ENTRY_RUNS} of a single entry.\n\n${HEAD}`,
  );
  for (const one of reads()) await time([one], RUNS);

  /** Orders of the account, and as many that exist without being its own. */
  const ids = async (way: Way, isOwn: boolean) => {
    const theirs =
      way === "direct"
        ? "e.doc ->> $3 = $2"
        : `EXISTS (SELECT 1 FROM app.base_entry_link l JOIN app.base_entry c ON c.id = l.target_entry_id
                    WHERE l.entry_id = e.id AND c.doc ->> $3 = $2)`;
    const { rows } = await admin.query<{ id: string }>(
      `SELECT e.id FROM app.base_entry e WHERE e.table_id = $1 AND ${isOwn ? "" : "NOT "}${theirs}
        ORDER BY md5(e.id::text) LIMIT 50`,
      [ORDERS, USUAL.accountId, field(way === "direct" ? "who" : "contact")],
    );
    return rows.map(({ id }) => id);
  };
  console.log(`\n${HEAD}`);
  for (const way of ["link", "direct"] as const) {
    const kinds = {
      own: await ids(way, true),
      foreign: await ids(way, false),
      invented: Array.from({ length: 50 }, (_, n) => uuid(`invented${n}`)),
    };
    await time(
      Object.entries(kinds).map(([kind, all]): [string, Run] => {
        let turn = 0;
        return [
          `one entry, own by ${way}, ${kind}`,
          async () => {
            const id = all[turn++ % all.length]!;
            const place = { appId: APP, pageId: PAGES[way] };
            const found = (await getAppEntry(USUAL, place, id)) !== null;
            if (found !== (kind === "own")) throw new Error(`${kind}: ${id}`);
            return found ? "found" : "none";
          },
        ];
      }),
      ENTRY_RUNS,
    );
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
  if (BIG < 10_000 || BIG % 100 !== 0 || RUNS < 1 || ENTRY_RUNS < 1) {
    throw new Error(
      "MEASURE_BIG >= 10000 in hundreds, MEASURE_RUNS and MEASURE_ENTRY_RUNS >= 1",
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
      await measure(admin);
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

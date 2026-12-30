// Fills a throwaway, migrated database with large and small bases through the real tables and
// measures the domain operations over them: one big table (40 fields of the stored types) beside
// small bases, with the values spread as in base-storage.ts, without formulas. Its entries link to a
// table of a fifth of that size in a base that the account sees and one that it does not, and have
// fields that read through these links; their cases have "linked" in the name.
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
import { readBaseChart } from "@/lib/bases/entry-chart";
import type { BaseCondition, BaseFilter } from "@/lib/bases/entry-filter";
import {
  listBaseEntries,
  readBaseEntries,
  summarizeBaseEntries,
  type BaseEntryCursor,
} from "@/lib/bases/entry-query";
import { MAX_CHART_COLORS, MAX_CHART_GROUPS } from "@/lib/bases/rules";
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
const LINKED = Math.floor(BIG / 5);
/** So many entries link to the first one of the visible linked table. */
const POPULAR = Math.min(10_000, BIG / 10);
const MARKER = "qatlas-one base entry measurement";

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
/** The linked tables 1 and 2 are in the small bases 1 and 2, of which PART sees the first. */
const linkedTable = (t: number) => uuid(`linked${t}`);
const LINKED_TABLE = [uuid("db1"), linkedTable(1)] as const;
const linkedField = (t: number, n: number) => uuid(`linked${t}:field${n}`);
const linkedEntry = (t: number, seq: number) => uuid(`linked${t}:entry${seq}`);
/** Links of the big table, each with an other side, and what is read through them. */
const LINK = { many: field(41), one: field(42), hidden: field(43) };
const LOOKUP = {
  sum: field(44),
  count: field(45),
  names: field(46),
  latest: field(47),
  hiddenSum: field(48),
  marks: field(49),
};
/** In the visible linked table: the other side of LINK.one and what it reads through that. */
const BACK = {
  many: linkedField(1, 4),
  one: linkedField(1, 5),
  count: linkedField(1, 6),
  sum: linkedField(1, 7),
};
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
    ...links(),
    "SET session_replication_role = origin",
    "VACUUM ANALYZE",
  ];
}

/** The linked tables with name, number, date and checkbox, the links of the big table and its lookups. */
function links(): string[] {
  const pick = (key: string) => `pg_temp.pick(${key})`;
  const ws = `'${WORKSPACE}'::uuid`;
  const base = (t: number) => `'${uuid(`db${t}`)}'::uuid`;
  const table = (t: number) => (t === 0 ? TABLE : linkedTable(t));
  const addField = (
    t: number,
    id: string,
    n: number,
    type: string,
    more = "",
  ) =>
    `INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, position, type, number_format,
                                 multiple, link_field_id)
       VALUES ('${id}', ${ws}, ${base(t)}, '${table(t)}', 'Linked ${n}', ${n}, '${type}',
               ${type === "number" ? "'plain'" : "NULL"}, ${type === "link" ? "true" : "NULL"}, ${more ? `'${more}'` : "NULL"})`;
  const link = (id: string, t: number, back: string | null) =>
    `INSERT INTO app.base_link (field_id, workspace_id, base_id, table_id, target_base_id, target_table_id,
                                target_field_id)
       VALUES ('${id}', ${ws}, ${base(0)}, '${TABLE}', ${base(t)}, '${table(t)}', ${back ? `'${back}'` : "NULL"})`;
  const lookup = (t: number, id: string, how: string, to?: [number, string]) =>
    `INSERT INTO app.base_lookup (field_id, workspace_id, base_id, table_id, aggregation, target_base_id,
                                  target_table_id, target_field_id)
       VALUES ('${id}', ${ws}, ${base(t)}, '${table(t)}', '${how}',
               ${to ? `${base(to[0])}, '${table(to[0])}', '${to[1]}'` : "NULL, NULL, NULL"})`;
  /** Entry n links to the entry `target` of the linked table t. */
  const linkEntries = (
    id: string,
    t: number,
    target: string,
    series = "generate_series(1, 1) i",
    where = "true",
  ) =>
    `INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_base_id, target_entry_id, position,
                                      target_position)
       SELECT '${id}', ${base(0)}, md5('entry0:' || n)::uuid, ${base(t)}, md5('linked${t}:entry' || (${target}))::uuid,
              i, 1000000 + n
         FROM generate_series(1, ${BIG}) n, ${series} WHERE ${where}
       ON CONFLICT DO NOTHING`;
  const any = (key: string) => `1 + floor(${pick(key)} * ${LINKED})::int`;
  return [
    ...[1, 2].flatMap((t) => [
      `INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
         VALUES ('${table(t)}', ${ws}, ${base(t)}, 'Linked', 2)`,
      ...["text", "number", "date"].map((type, i) =>
        addField(t, linkedField(t, i + 1), i + 1, type),
      ),
      `INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
         SELECT md5('linked${t}:entry' || n)::uuid, ${ws}, ${base(t)}, '${table(t)}',
                jsonb_build_object('${linkedField(t, 1)}', 'Kunde ' || n,
                                   '${linkedField(t, 2)}', floor(${pick(`'linked${t}:' || n`)} * 1000),
                                   '${linkedField(t, 3)}', DATE '2024-01-01' + n % 1000,
                                   '${linkedField(t, 8)}', n % 3 = 0),
                n, '${ADMIN.accountId}'::uuid, '${ADMIN.accountId}'::uuid
           FROM generate_series(1, ${LINKED}) n`,
    ]),
    addField(1, linkedField(1, 8), 8, "checkbox"),
    addField(0, LINK.many, 41, "link"),
    addField(0, LINK.one, 42, "link"),
    addField(0, LINK.hidden, 43, "link"),
    addField(1, BACK.many, 4, "link"),
    addField(1, BACK.one, 5, "link"),
    link(LINK.many, 1, BACK.many),
    link(LINK.one, 1, BACK.one),
    link(LINK.hidden, 2, null),
    addField(0, LOOKUP.sum, 44, "lookup", LINK.many),
    addField(0, LOOKUP.count, 45, "lookup", LINK.many),
    addField(0, LOOKUP.names, 46, "lookup", LINK.many),
    addField(0, LOOKUP.latest, 47, "lookup", LINK.one),
    addField(0, LOOKUP.hiddenSum, 48, "lookup", LINK.hidden),
    addField(0, LOOKUP.marks, 49, "lookup", LINK.many),
    addField(1, BACK.count, 6, "lookup", BACK.one),
    addField(1, BACK.sum, 7, "lookup", BACK.one),
    lookup(0, LOOKUP.sum, "sum", [1, linkedField(1, 2)]),
    lookup(0, LOOKUP.count, "count"),
    lookup(0, LOOKUP.names, "list", [1, linkedField(1, 1)]),
    lookup(0, LOOKUP.latest, "max", [1, linkedField(1, 3)]),
    lookup(0, LOOKUP.hiddenSum, "sum", [2, linkedField(2, 2)]),
    lookup(0, LOOKUP.marks, "list", [1, linkedField(1, 8)]),
    lookup(1, BACK.count, "count"),
    lookup(1, BACK.sum, "sum", [0, field(11)]),
    linkEntries(
      LINK.many,
      1,
      any("'many' || n || ':' || i"),
      "generate_series(1, 3) i",
      `i <= floor(${pick("'count' || n")} * 4)::int`,
    ),
    linkEntries(
      LINK.one,
      1,
      `CASE WHEN n % (${BIG} / ${POPULAR}) = 0 THEN 1 ELSE ${any("'one' || n")} END`,
    ),
    linkEntries(
      LINK.hidden,
      2,
      any("'hidden' || n"),
      undefined,
      `${pick("'has hidden' || n")} < 0.5`,
    ),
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
  [base, table]: readonly [string, string] = [BASE, TABLE],
) => {
  return async () =>
    ok(
      await listBaseEntries(PART, base, table, {
        ...query,
        limit: 100,
        after: query.after ?? null,
      }),
      "ok",
    ).items.length;
};

/** The entries from a place of the big table on, or of one group. */
const from =
  (query: Omit<Parameters<typeof readBaseEntries>[3], "limit">) => async () =>
    ok(await readBaseEntries(PART, BASE, TABLE, { ...query, limit: 200 }), "ok")
      .items.length;

const any = (...conditions: BaseFilter["conditions"]): BaseFilter => ({
  match: "any",
  conditions,
});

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

/** The groups each with the most that a chart has beside the empty one and the rest. */
const chart =
  (
    [first, second]: Parameters<typeof summarizeBaseEntries>[3]["groupBy"][],
    summed: string,
    filter?: BaseCondition[],
  ) =>
  async () => {
    const { count, groups, secondGroups } = ok(
      await readBaseChart(PART, BASE, TABLE, {
        value: { summary: "sum", fieldId: summed },
        groupBy: [
          ...(first ? [{ ...first, most: MAX_CHART_GROUPS }] : []),
          ...(second ? [{ ...second, most: MAX_CHART_COLORS }] : []),
        ],
        filter,
      }),
      "ok",
    );
    return `${count} in ${groups.length} by ${secondGroups.length} parts`;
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
    [
      "page in table order, all values of the entries themselves",
      page({ fieldIds: Array.from({ length: 40 }, (_, n) => field(n + 1)) }),
    ],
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
    // The first, one in the middle and one of the last places of 100,000.
    ...[0, 0.5, 0.999].flatMap((part): Case[] => {
      const offset = Math.floor(BIG * part);
      return [
        [`window at ${offset} in table order`, from({ offset })],
        [
          `window at ${offset} sorted by text`,
          from({ offset, sort: sortBy(1) }),
        ],
        [
          `window at ${offset} sorted by three fields`,
          from({ offset, sort: sortBy(29, 19, 11) }),
        ],
      ];
    }),
    [
      "window at 1000 of a group by single select, 3 broad filters, sorted by date",
      from({
        offset: 1000,
        filter: filters(3, false),
        group: { fieldId: field(29), value: option(29, 1) },
        sort: sortBy(20),
      }),
    ],
    [
      "window of a group by month",
      from({
        offset: 0,
        group: { fieldId: field(19), interval: "month", value: "2025-02" },
      }),
    ],
    ...[true, false].map((selective): Case => [
      `page filtered, 1 of 5 ${selective ? "selective" : "broad"}, sorted by date`,
      page({ filter: any(...filters(5, selective)), sort: sortBy(20) }),
    ]),
    [
      "page filtered, 1 of 2 groups of 2, sorted by date",
      page({
        filter: any(
          { match: "all", conditions: filters(2, true) },
          { match: "all", conditions: filters(5, false).slice(3) },
        ),
        sort: sortBy(20),
      }),
    ],
    ["count filtered, 1 of 5", summary({ filter: any(...filters(5, true)) })],
    ["count all", summary({})],
    [
      "filled of ten fields of every type",
      summary({
        fieldIds: [1, 9, 11, 19, 25, 29, 33, 36, 37, 2].map(field),
      }),
    ],
    [
      "groups by single select, filtered, filled of ten fields",
      summary({
        filter: filters(3, false),
        groupBy: { fieldId: field(29) },
        fieldIds: [1, 9, 11, 19, 25, 29, 33, 36, 37, 2].map(field),
      }),
    ],
    ["count filtered", summary({ filter: filters(3, false) })],
    [
      "chart by month and single select, filtered, sum",
      chart(
        [{ fieldId: field(19), interval: "month" }, { fieldId: field(29) }],
        field(11),
        filters(3, false),
      ),
    ],
    [
      "chart by week and multi select, filtered, sum",
      chart(
        [{ fieldId: field(19), interval: "week" }, { fieldId: field(33) }],
        field(11),
        filters(3, false),
      ),
    ],
    [
      "chart by text and person, all entries, sum",
      chart([{ fieldId: field(1) }, { fieldId: field(36) }], field(11)),
    ],
    [
      "window of the rest of a chart by multi select, sorted by date",
      from({
        offset: 0,
        group: {
          fieldId: field(33),
          besides: [1, 2, 3, 4, 5, 6, 7, 8].map((k) => option(33, k)),
        },
        sort: sortBy(20),
      }),
    ],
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

function linkedReads(): Case[] {
  const where = (
    fieldId: string,
    comparison: BaseCondition["comparison"],
    ...values: unknown[]
  ): BaseCondition => ({ fieldId, comparison, values });
  const by = (fieldId: string, descending = false) => [{ fieldId, descending }];
  const popular = linkedEntry(1, 1);
  const rare = linkedEntry(1, 2);
  const number = [field(11)];
  return [
    ["linked page in table order, all values", page({})],
    [
      "linked page, one link and one sum",
      page({ fieldIds: [LINK.many, LOOKUP.sum] }),
    ],
    [
      "linked page, link and sum of the hidden base",
      page({ fieldIds: [LINK.hidden, LOOKUP.hiddenSum] }),
    ],
    [
      "linked page of the other side, one of them linked often",
      page({ fieldIds: [BACK.one, BACK.count, BACK.sum] }, LINKED_TABLE),
    ],
    ...(
      [
        ["filtered by a link, rare", where(LINK.many, "eq", rare)],
        ["filtered by a link, often", where(LINK.one, "eq", popular)],
        ["filtered by not this link", where(LINK.one, "ne", popular)],
        ["filtered by no link", where(LINK.many, "eq", null)],
        [
          "filtered by a hidden link",
          where(LINK.hidden, "eq", linkedEntry(2, 1)),
        ],
        ["filtered by no hidden link", where(LINK.hidden, "eq", null)],
        ["filtered by a sum", where(LOOKUP.sum, "gte", 2500)],
        ["filtered by a count", where(LOOKUP.count, "eq", 3)],
        ["filtered by a list, rare", where(LOOKUP.names, "eq", "Kunde 2")],
        ["filtered by a list, often", where(LOOKUP.marks, "eq", true)],
        ["filtered by a list, often not", where(LOOKUP.marks, "ne", true)],
        ["filtered by an empty list", where(LOOKUP.names, "eq", null)],
        ["filtered by a hidden sum", where(LOOKUP.hiddenSum, "gte", 1)],
      ] as const
    ).map(([name, condition]): Case => [
      `linked page ${name}, sorted by date`,
      page({ filter: [condition], sort: sortBy(20) }),
    ]),
    ...(
      [
        [
          "one of two links, rare",
          any(where(LINK.many, "eq", rare), where(LINK.one, "eq", rare)),
        ],
        [
          "not this link or a number",
          any(where(LINK.one, "ne", popular), filters(1, true)[0]!),
        ],
        [
          "no link, a value of a list or none, or a number",
          any(
            where(LINK.many, "eq", null),
            where(LOOKUP.marks, "eq", true, null),
            filters(1, true)[0]!,
          ),
        ],
        [
          "a link, a sum, a list, a hidden link or two others together",
          any(
            where(LINK.many, "eq", rare),
            where(LOOKUP.sum, "gte", 2500),
            where(LOOKUP.names, "eq", "Kunde 2"),
            where(LINK.hidden, "ne", null),
            {
              match: "all",
              conditions: [...filters(2, false), where(LOOKUP.count, "eq", 3)],
            },
          ),
        ],
      ] as const
    ).flatMap(([name, filter]): Case[] => [
      [
        `linked page filtered by ${name}, sorted by date`,
        page({ filter, sort: sortBy(20) }),
      ],
      [`linked count filtered by ${name}`, summary({ filter })],
    ]),
    [
      "linked window at 1000 of the group of a link, sorted by date",
      from({
        offset: 1000,
        group: { fieldId: LINK.one, value: popular },
        sort: sortBy(20),
      }),
    ],
    [
      "linked window deep, sorted by sum",
      from({ offset: Math.floor(BIG * 0.999), sort: by(LOOKUP.sum) }),
    ],
    [
      "linked filled of links, sums and lists",
      summary({
        fieldIds: [
          ...[LINK.many, LINK.one, LINK.hidden],
          ...[LOOKUP.sum, LOOKUP.hiddenSum, LOOKUP.names, LOOKUP.marks],
        ],
      }),
    ],
    [
      "linked page, 3 broad filters and a sum, sorted by the sum",
      page({
        filter: [...filters(3, false), where(LOOKUP.sum, "gte", 500)],
        sort: by(LOOKUP.sum, true),
      }),
    ],
    [
      "linked page, 3 broad filters and one value of a list or none, sorted by link, count and latest date",
      page({
        filter: [...filters(3, false), where(LOOKUP.marks, "eq", true, null)],
        sort: [
          ...by(LINK.many),
          ...by(LOOKUP.count, true),
          ...by(LOOKUP.latest),
        ],
      }),
    ],
    [
      "linked page, 3 broad filters and not this link, sorted by date",
      page({
        filter: [...filters(3, false), where(LINK.one, "ne", popular)],
        sort: sortBy(20),
      }),
    ],
    ["linked page sorted by link", page({ sort: by(LINK.many) })],
    ["linked page sorted by sum", page({ sort: by(LOOKUP.sum, true) })],
    ["linked page sorted by latest date", page({ sort: by(LOOKUP.latest) })],
    ["linked page sorted by hidden sum", page({ sort: by(LOOKUP.hiddenSum) })],
    [
      "linked page of the other side sorted by sum",
      page({ sort: by(BACK.sum, true), fieldIds: [BACK.sum] }, LINKED_TABLE),
    ],
    [
      "linked summary of a sum and of a hidden one",
      summary({ fieldIds: [LOOKUP.sum, LOOKUP.hiddenSum] }),
    ],
    [
      "linked groups by link over n to m, sum",
      summary({ groupBy: { fieldId: LINK.many }, fieldIds: number }),
    ],
    [
      "linked groups by link over n to m, filtered, sum and looked up sum",
      summary({
        filter: filters(3, false),
        groupBy: { fieldId: LINK.many },
        fieldIds: [...number, LOOKUP.sum],
      }),
    ],
    [
      "linked groups by link, filtered by itself and two lookups, three lookups",
      summary({
        filter: [
          ...filters(3, false),
          where(LINK.one, "ne", rare),
          where(LOOKUP.sum, "gte", 100),
          where(LOOKUP.count, "gte", 1),
        ],
        groupBy: { fieldId: LINK.one },
        fieldIds: [LOOKUP.sum, LOOKUP.latest, LOOKUP.hiddenSum],
      }),
    ],
    [
      "linked chart by link over n to m and single select, filtered, looked up sum",
      chart(
        [{ fieldId: LINK.many }, { fieldId: field(29) }],
        LOOKUP.sum,
        filters(3, false),
      ),
    ],
    [
      "linked groups by link, sum",
      summary({ groupBy: { fieldId: LINK.one }, fieldIds: number }),
    ],
    [
      "linked groups by hidden link, sum",
      summary({ groupBy: { fieldId: LINK.hidden }, fieldIds: number }),
    ],
    [
      "linked groups by count, sum",
      summary({ groupBy: { fieldId: LOOKUP.count }, fieldIds: number }),
    ],
    [
      "linked groups by single select, looked up sum",
      summary({ groupBy: { fieldId: field(29) }, fieldIds: [LOOKUP.sum] }),
    ],
  ];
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
    [base, table]: readonly [string, string] = [BASE, TABLE],
  ) => {
    const { results } = ok(
      await writeBaseEntries(PART, base, table, inputs),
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
  /** Two links in one field and one in the other, to entries that few others link to. */
  const linkedWith = (i: number) => ({
    [LINK.many]: [linkedEntry(1, i + 2), linkedEntry(1, i + 1002)],
    [LINK.one]: [linkedEntry(1, i + 2)],
  });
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
    [
      "write linked, change a value that is read through 10000 links",
      () =>
        rolledBack(PART, () =>
          write(
            [
              {
                id: linkedEntry(1, 1),
                version: 1,
                values: { [linkedField(1, 3)]: "2030-01-01" },
              },
            ],
            "changed",
            LINKED_TABLE,
          ),
        ),
    ],
    [
      "write linked, change the links of 1000 entries",
      () =>
        rolledBack(PART, () =>
          write(
            changes(1000, {}).map((change, i) => ({
              ...change,
              values: linkedWith(i),
            })),
            "changed",
          ),
        ),
    ],
    [
      "write linked, create 1000 entries with links",
      () =>
        rolledBack(PART, () =>
          write(
            values.slice(0, 1000).map((entry, i) => ({
              values: { ...entry.values, ...linkedWith(i) },
            })),
            "created",
          ),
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
       SELECT 'app.base_entry_link with indexes' AS name, pg_total_relation_size('app.base_entry_link_with_trash') AS bytes, 3 AS n
       UNION ALL
       SELECT 'app.base_entry with indexes' AS name, pg_total_relation_size('app.base_entry_with_trash') AS bytes, 0 AS n
       UNION ALL SELECT 'table with toast', pg_table_size('app.base_entry_with_trash'), 1
       UNION ALL SELECT indexrelid::regclass::text, pg_relation_size(indexrelid), 2
         FROM pg_index WHERE indrelid = 'app.base_entry_with_trash'::regclass) s ORDER BY n, name`,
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
  for (const test of [...reads(await lastPage(admin)), ...linkedReads()]) {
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
    await admin.query(
      "VACUUM ANALYZE app.base_entry_with_trash, app.base_entry_link_with_trash",
    );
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
  if (BIG < 10_000 || SMALL < 2 || SMALL_ENTRIES < 1 || RUNS < 1) {
    throw new Error(
      "MEASURE_BIG >= 10000, MEASURE_SMALL >= 2, MEASURE_SMALL_ENTRIES and MEASURE_RUNS >= 1",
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

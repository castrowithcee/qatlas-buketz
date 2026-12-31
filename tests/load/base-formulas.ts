// Fills a throwaway, migrated database with one big table (12 of its fields are formulas whose results are
// kept) that leads to a smaller one, and measures what formulas cost: calculating all entries anew, changing
// 1000 of them, and pages, groups and summaries over a formula, also while all entries wait to be calculated.
// The same for formulas that are calculated whenever they are read, over a link and with the time, with the
// longest time that they kept everything else in the process waiting.
//
//   npx esbuild tests/load/base-formulas.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js fill | measure
//
// fill refuses a database that holds accounts, measure one that fill did not fill. No worker may run
// against it: the parts of its job run here, one after the other. Sizes come from MEASURE_BIG,
// MEASURE_LINKED and MEASURE_RUNS. Times are those of whole operations with their commits.
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { Client } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  createBase,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  listBaseEntries,
  readBaseEntries,
  summarizeBaseEntries,
  writeBaseEntries,
} from "@/lib/bases";
import { calculatePart } from "@/lib/bases/formula-job";
import { closePool, withTransaction } from "@/lib/db";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const BIG = env("MEASURE_BIG", 100_000);
const LINKED = env("MEASURE_LINKED", 20_000);
const RUNS = env("MEASURE_RUNS", 11);
const CHANGED = 1000;
const MARKER = "qatlas-one base formula measurement";

const VALUES = [
  ["Text", 8, "text"],
  ["Zahl", 10, "number"],
  ["Tag", 4, "date"],
  ["Haken", 2, "checkbox"],
  ["Wahl", 3, "single_select"],
  ["Wer", 1, "person"],
] as const;
/** In the order in which they are created, some read another one. */
const FORMULAS: [name: string, formula: string][] = [
  ["Summe", "Zahl1 + Zahl2 + Zahl3"],
  ["Anteil", "{Summe} / Zahl4"],
  ["Gerundet", "ROUND({Anteil}, 2)"],
  [
    "Stufe",
    'IF({Summe} > 20000, "hoch", IF({Summe} > 10000, "mittel", "tief"))',
  ],
  ["Etikett", 'Wahl1 & " / " & Wer & " / " & Text1'],
  ["Kurz", "UPPER(LEFT(Text2, 5))"],
  ["Frist", "Tag1 + 14"],
  ["Jahr", "YEAR(Tag2)"],
  ["Spät", "{Frist} > Tag3"],
  ["Liste", "LIST(Zahl5, Zahl6, Zahl7)"],
  ["Größte", "MAX({Liste})"],
  ["Sicher", 'IFERROR("" & {Anteil}, "kein Anteil")'],
];
/** Calculated whenever they are read. Of the linked entries they read a number and a kept formula. */
const LIVE: [name: string, formula: string][] = [
  ["Über Verknüpfung", "SUM({Ware.Preis}) * Zahl1"],
  ["Über Formel", "SUM({Ware.Brutto})"],
  ["Mit Zeit", 'DATETIME_DIFF(TODAY(), Tag1, "days")'],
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
     VALUES ('${account}', 'Account', 'formulas-' || 1 || '@measure.test', true)`,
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
  /** The value of a field for the entry s, in SQL. */
  const values: string[] = [];
  for (const [name, count, type] of VALUES) {
    for (let n = 1; n <= count; n++) {
      const { field } = ok(
        await createBaseField(...at, {
          name: type === "person" ? name : `${name}${n}`,
          type,
        }),
        "created",
      );
      let options: string[] = [];
      if (type === "single_select") {
        for (const option of ["Rot", "Blau", "Weiß"]) {
          const input = { name: option, color: "gray" } as const;
          const made = await createBaseFieldOption(...at, field.id, input);
          options = [...options, ok(made, "created").option.id];
        }
      }
      const random = `(abs(hashint8extended(s, ${values.length})) % 10000)`;
      const value = {
        text: `'Wort ' || ${random}`,
        number: random,
        date: `DATE '2024-01-01' + (${random} % 1000)::int`,
        checkbox: `${random} < 3000`,
        single_select: `(ARRAY['${options.join("','")}'])[1 + ${random} % 3]`,
        person: `'${account}'::text`,
      }[type];
      values.push(`'${field.id}', ${value}`);
    }
  }
  await admin.query(
    `INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
     SELECT gen_random_uuid(), '${workspace}', '${base.id}', '${table.id}', jsonb_build_object(${values.join(", ")}),
            s, '${account}', '${account}'
       FROM generate_series(1, ${BIG}) s`,
  );
  for (const [name, formula] of FORMULAS) {
    const input = { name, type: "formula", formula } as const;
    ok(await createBaseField(...at, input), "created");
  }
  const linked = ok(
    await createBaseTable(actor, base.id, { name: "Waren" }),
    "created",
  ).table;
  const inLinked = [actor, base.id, linked.id] as const;
  const price = ok(
    await createBaseField(...inLinked, { name: "Preis", type: "number" }),
    "created",
  ).field;
  const gross = {
    name: "Brutto",
    type: "formula",
    formula: "ROUND(Preis * 1.19, 2)",
  } as const;
  ok(await createBaseField(...inLinked, gross), "created");
  await admin.query(
    `INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
     SELECT md5('ware' || s)::uuid, '${workspace}', '${base.id}', '${linked.id}', jsonb_build_object('${price.id}', s % 1000),
            s, '${account}', '${account}'
       FROM generate_series(1, ${LINKED}) s`,
  );
  const link = ok(
    await createBaseField(...at, {
      name: "Ware",
      type: "link",
      link: { kind: "entry", tableId: linked.id, multiple: true },
    }),
    "created",
  ).field;
  // One to three each.
  await admin.query(
    `INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_base_id, target_entry_id, position,
                                      target_position)
     SELECT '${link.id}', '${base.id}', e.id, '${base.id}',
            md5('ware' || (1 + (e.position::bigint * 7 + i * 13) % ${LINKED}))::uuid, i, e.position
       FROM app.base_entry e CROSS JOIN LATERAL generate_series(1, 1 + e.position::bigint % 3) i
      WHERE e.table_id = '${table.id}'
     ON CONFLICT DO NOTHING`,
  );
  for (const [name, formula] of LIVE) {
    const input = { name, type: "formula", formula } as const;
    ok(await createBaseField(...at, input), "created");
  }
  await calculateAll(linked.id);
  await calculateAll(table.id);
  await admin.query("VACUUM ANALYZE");
}

/** What the worker does with a table, with the time of each transaction. */
async function calculateAll(tableId: string) {
  const times: number[] = [];
  let calculated = 0;
  let after: Parameters<typeof calculatePart>[2];
  for (;;) {
    const start = performance.now();
    const part = await withTransaction((client) =>
      calculatePart(client, tableId, after),
    );
    times.push(performance.now() - start);
    if (part === "busy") throw new Error("Somebody else calculates the table");
    calculated += part.calculated;
    if (!part.last) return { times, calculated };
    after = part.last;
  }
}

function report(name: string, times: number[], result: string | number): void {
  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  console.log(
    `| ${name} | ${median.toFixed(1)} | ${sorted.at(-1)!.toFixed(1)} | ${result} |`,
  );
}

async function repeat(
  name: string,
  run: (n: number) => Promise<string | number>,
): Promise<void> {
  const times: number[] = [];
  let result: string | number = "";
  // The first run warms up and does not count.
  for (let n = 0; n <= RUNS; n++) {
    const start = performance.now();
    result = await run(n);
    if (n > 0) times.push(performance.now() - start);
  }
  report(name, times, result);
}

/** The same, and the longest time that nothing else in the process had its turn. */
async function repeatWatched(
  name: string,
  run: () => Promise<string | number>,
): Promise<void> {
  const loop = monitorEventLoopDelay({ resolution: 5 });
  let blocked = 0;
  await repeat(name, async (n) => {
    loop.reset();
    loop.enable();
    const result = await run();
    loop.disable();
    if (n > 0) blocked = Math.max(blocked, loop.max / 1e6);
    return `${result}, blocked for ${blocked.toFixed(0)} ms at most`;
  });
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
       JOIN app.base_table t ON t.workspace_id = w.id WHERE w.name = $1 AND t.name = 'Tabelle'`,
    [MARKER],
  );
  if (!rows[0]) throw new Error("The database is not filled");
  const { account, base, table, fields } = rows[0];
  const at = [{ accountId: account }, base, table] as const;
  const field = (name: string) => fields[name]!;
  const vacuum = () => admin.query("VACUUM ANALYZE app.base_entry_with_trash");
  const outdate = () =>
    admin.query(`SELECT app.outdate_base_tables(ARRAY['${table}']::uuid[])`);
  console.log(
    `${BIG} entries with ${Object.keys(fields).length} fields, ${FORMULAS.length} of them formulas, ${RUNS} runs.`,
  );
  console.log("\n| Case | Median ms | Maximum ms | Result |");
  console.log("| --- | ---: | ---: | --- |");

  const isLive = (name: string) => LIVE.some(([one]) => one === name);
  const others = Object.keys(fields).filter((name) => !isLive(name));
  const reads = async (state: string) => {
    const page = async (query: object) => {
      const found = await listBaseEntries(...at, {
        limit: 50,
        after: null,
        fieldIds: others.map(field),
        ...query,
      });
      const { items, pendingEntries = 0 } = ok(found, "ok");
      return `${items.length} entries, ${pendingEntries} wait`;
    };
    const summary = async (query: object) => {
      const { count, groups } = ok(
        await summarizeBaseEntries(...at, query),
        "ok",
      );
      return `${count} entries, ${groups.length} groups`;
    };
    const byNumber = [{ fieldId: field("Anteil"), descending: true }];
    await repeat(`${state}: page without a sort`, () => page({}));
    await repeat(`${state}: page sorted by a number`, () =>
      page({ sort: byNumber }),
    );
    await repeat(`${state}: page filtered by a text`, () =>
      page({
        filter: [
          { fieldId: field("Stufe"), comparison: "eq", values: ["hoch"] },
          { fieldId: field("Gerundet"), comparison: "gt", values: [5] },
        ],
        sort: byNumber,
      }),
    );
    await repeat(`${state}: page filtered by a list`, () =>
      page({
        filter: [{ fieldId: field("Liste"), comparison: "eq", values: [77] }],
      }),
    );
    await repeat(`${state}: groups of a text`, () =>
      summary({ groupBy: { fieldId: field("Stufe") } }),
    );
    await repeat(`${state}: groups of a day by month, two summaries`, () =>
      summary({
        groupBy: { fieldId: field("Frist"), interval: "month" },
        fieldIds: [field("Summe"), field("Größte")],
      }),
    );
  };

  const live = async (state: string) => {
    const sorts = (fieldId: string) => [{ fieldId, descending: true }];
    const page = async (query: object) => {
      const found = await listBaseEntries(...at, {
        limit: 50,
        after: null,
        ...query,
      });
      return `${ok(found, "ok").items.length} entries`;
    };
    await repeatWatched(`${state}: window of 200, all fields`, async () => {
      const query = { offset: Math.floor(BIG / 2), limit: 200 };
      const found = ok(await readBaseEntries(...at, query), "ok");
      return `${found.items.length} entries`;
    });
    for (const [name] of LIVE) {
      const id = field(name);
      const label = `${state}: ${name}`;
      const filter = [{ fieldId: id, comparison: "gt", values: [500] }];
      await repeatWatched(`${label}, filter`, () => page({ filter }));
      await repeatWatched(`${label}, filter with a condition beside it`, () =>
        page({
          filter: [
            ...filter,
            { fieldId: field("Zahl2"), comparison: "lt", values: [500] },
          ],
        }),
      );
      await repeatWatched(`${label}, sort`, () => page({ sort: sorts(id) }));
      await repeatWatched(`${label}, groups with a sum`, async () => {
        const { count, groups } = ok(
          await summarizeBaseEntries(...at, {
            groupBy: { fieldId: field("Wahl1") },
            fieldIds: [id],
          }),
          "ok",
        );
        return `${count} entries, ${groups.length} groups`;
      });
      await repeatWatched(`${label}, groups by it`, async () => {
        const { groups } = ok(
          await summarizeBaseEntries(...at, {
            groupBy: { fieldId: id },
            fieldIds: [id],
          }),
          "ok",
        );
        return `${groups.length} groups`;
      });
    }
  };

  await reads("calculated");
  await live("calculated");
  const { rows: entries } = await admin.query<{ id: string }>(
    "SELECT id FROM app.base_entry WHERE table_id = $1 ORDER BY position LIMIT $2",
    [table, CHANGED],
  );
  const change = async (n: number) => {
    const { rows: now } = await admin.query<{ id: string; version: number }>(
      "SELECT id, version FROM app.base_entry WHERE id = ANY ($1)",
      [entries.map(({ id }) => id)],
    );
    const { results } = ok(
      await writeBaseEntries(
        ...at,
        now.map((one) => ({ ...one, values: { [field("Zahl1")]: n } })),
      ),
      "written",
    );
    return `${results.length} entries`;
  };
  await repeat(`change ${CHANGED} entries in one call`, change);
  await vacuum();

  await outdate();
  await reads("all wait");
  const start = performance.now();
  const { times, calculated } = await calculateAll(table);
  const seconds = (performance.now() - start) / 1000;
  report(
    "calculate all entries, per transaction",
    times,
    `${calculated} entries in ${seconds.toFixed(1)} s, ${times.length} transactions`,
  );
  await vacuum();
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
  if (BIG < CHANGED || LINKED < 100 || RUNS < 1) {
    throw new Error(
      `MEASURE_BIG >= ${CHANGED}, MEASURE_LINKED >= 100 and MEASURE_RUNS >= 1`,
    );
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

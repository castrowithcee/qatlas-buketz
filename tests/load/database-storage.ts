// Compares three ways to store the values of large databases, in its own schema "measure" of a
// throwaway, migrated database. One value per row (rows, and rowsx with indexes over the values),
// one JSONB document per entry (doc with GIN, docx with an index per filtered field as well) and
// documents plus rows for the filtered fields only (mix). Links are rows in one table for all.
//
//   npx esbuild tests/load/database-storage.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js fill | measure [part of a case name]
//
// fill refuses a database that holds accounts, measure one that fill did not fill. Sizes come from
// MEASURE_BIG, MEASURE_SMALL, MEASURE_SMALL_ENTRIES, MEASURE_SEED and MEASURE_RUNS. Writes are rolled
// back, so their times do not include the commit.
import { createHash } from "node:crypto";
import { Client } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { actingStatements } from "@/lib/db/acting";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const BIG = env("MEASURE_BIG", 100_000);
const SMALL = env("MEASURE_SMALL", 2000);
const SMALL_ENTRIES = env("MEASURE_SMALL_ENTRIES", 20);
const SEED = env("MEASURE_SEED", 1);
const RUNS = env("MEASURE_RUNS", 11);
const TIMEOUT = "60s";
const MARKER = "buketz database storage measurement";

const VARIANTS = ["rows", "rowsx", "doc", "docx", "mix"] as const;
type Variant = (typeof VARIANTS)[number];
const hasValues = (v: Variant) => v === "rows" || v === "rowsx" || v === "mix";
const hasDoc = (v: Variant) => v === "doc" || v === "docx" || v === "mix";

/** The fields of the big database. The small ones have those in SMALL_FIELDS. */
const FIELDS: [number, number, string][] = [
  [1, 8, "text"],
  [9, 10, "long_text"],
  [11, 18, "number"],
  [19, 24, "date"],
  [25, 28, "checkbox"],
  [29, 32, "single_select"],
  [33, 35, "multi_select"],
  [36, 36, "person"],
  [37, 38, "relation"],
  // 39 is a stored formula (11 * 12 + 13), 40 the stored field 11 of the entry linked in 38.
  [39, 40, "number"],
];
const SMALL_FIELDS = [1, 2, 11, 12, 13, 19, 20, 25, 29, 33];
/** Filtered or sorted by: mix holds rows for these, docx an index. */
const FILTERED = [11, 19, 20, 25, 29, 33, 39, 40];

/** The same ids as md5(key)::uuid in SQL. */
const uuid = (key: string) =>
  createHash("md5")
    .update(key)
    .digest("hex")
    .replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
const WORKSPACE = uuid("workspace");
const BIG_DB = uuid("db0");
const field = (n: number, database = 0) => uuid(`field${database}:${n}`);
const option = (n: number, k: number) => uuid(`opt${n}:${k}`);
const entry = (database: number, seq: number) =>
  uuid(`entry${database}:${seq}`);

const VALUE = `COALESCE(to_jsonb(v.text_value), to_jsonb(v.number_value), to_jsonb(v.date_value),
  to_jsonb(v.boolean_value), to_jsonb(v.option_id), to_jsonb(v.option_ids), to_jsonb(v.account_id))`;

// ---------------------------------------------------------------------------------------- schema

function schema(): string[] {
  const statements = [
    "CREATE SCHEMA measure",
    `CREATE TABLE measure.field (
       id uuid PRIMARY KEY, workspace_id uuid NOT NULL, database_id uuid NOT NULL,
       field_no int NOT NULL, type text NOT NULL, UNIQUE (database_id, field_no))`,
    `CREATE TABLE measure.link (
       database_id uuid NOT NULL, entry_id uuid NOT NULL, field_no int NOT NULL,
       target_database_id uuid NOT NULL, target_id uuid NOT NULL,
       PRIMARY KEY (entry_id, field_no, target_id))`,
  ];
  for (const v of VARIANTS) {
    statements.push(`CREATE TABLE measure.${v}_entry (
      id uuid PRIMARY KEY, workspace_id uuid NOT NULL, database_id uuid NOT NULL, seq int NOT NULL,
      version int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
      ${hasDoc(v) ? ", doc jsonb NOT NULL DEFAULT '{}'" : ""})`);
    if (!hasValues(v)) continue;
    // As app.field_value, with long_text as a type of its own.
    statements.push(`CREATE TABLE measure.${v}_value (
      id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY, workspace_id uuid NOT NULL,
      database_id uuid NOT NULL, definition_id uuid NOT NULL, type text NOT NULL, entry_id uuid NOT NULL,
      text_value text, number_value double precision, date_value date, boolean_value boolean,
      option_id uuid, option_ids uuid[], account_id uuid,
      CHECK (num_nonnulls(text_value, number_value, date_value, boolean_value, option_id, option_ids, account_id) = 1),
      CHECK (CASE type
        WHEN 'text' THEN text_value IS NOT NULL WHEN 'long_text' THEN text_value IS NOT NULL
        WHEN 'number' THEN number_value IS NOT NULL WHEN 'date' THEN date_value IS NOT NULL
        WHEN 'checkbox' THEN boolean_value IS NOT NULL WHEN 'single_select' THEN option_id IS NOT NULL
        WHEN 'multi_select' THEN cardinality(option_ids) > 0 WHEN 'person' THEN account_id IS NOT NULL
        ELSE false END))`);
  }
  return statements;
}

/** Built after the data is in. */
function indexes(): string[] {
  const statements = ["CREATE INDEX ON measure.link (target_id, field_no)"];
  for (const v of VARIANTS) {
    const e = `measure.${v}_entry`;
    statements.push(`CREATE INDEX ON ${e} (database_id, seq)`);
    if (hasValues(v)) {
      const t = `measure.${v}_value`;
      statements.push(
        `CREATE UNIQUE INDEX ON ${t} (entry_id, definition_id)`,
        `CREATE INDEX ON ${t} (definition_id)`,
        `CREATE INDEX ON ${t} (option_id) WHERE option_id IS NOT NULL`,
        `CREATE INDEX ON ${t} (account_id) WHERE account_id IS NOT NULL`,
        `ALTER TABLE ${t} ADD FOREIGN KEY (entry_id) REFERENCES ${e} (id) ON DELETE CASCADE`,
        `ALTER TABLE ${t} ADD FOREIGN KEY (definition_id) REFERENCES measure.field (id) ON DELETE CASCADE`,
      );
      if (v !== "rows") {
        for (const column of ["number", "date", "boolean"]) {
          statements.push(
            `CREATE INDEX ON ${t} (definition_id, ${column}_value, entry_id) WHERE ${column}_value IS NOT NULL`,
          );
        }
        statements.push(
          `CREATE INDEX ON ${t} (definition_id, option_id, entry_id) WHERE option_id IS NOT NULL`,
          `CREATE INDEX ON ${t} (definition_id, text_value, entry_id) WHERE type = 'text'`,
        );
      }
      if (v === "rowsx") {
        statements.push(
          `CREATE INDEX ON ${t} USING gin (to_tsvector('simple', text_value)) WHERE type IN ('text', 'long_text')`,
        );
      }
    }
    if (hasDoc(v)) {
      statements.push(
        `CREATE INDEX ON ${e} USING gin (jsonb_to_tsvector('simple', doc, '["string"]'))`,
      );
    }
    if (v === "doc" || v === "docx") {
      statements.push(`CREATE INDEX ON ${e} USING gin (doc jsonb_path_ops)`);
    }
    if (v === "docx") {
      statements.push(...[11, 19, 20, 39, 40].map(expressionIndex));
    }
  }
  return statements;
}

const docNumber = (n: number, doc = "e.doc") => `((${doc}->>'${n}')::float8)`;
const docText = (n: number, doc = "e.doc") => `((${doc}->>'${n}') COLLATE "C")`;

/** For what is compared by range or sorted by. Equality goes through the GIN index. */
function expressionIndex(n: number): string {
  const expression =
    n === 19 || n === 20 ? docText(n, "doc") : docNumber(n, "doc");
  return `CREATE INDEX ON measure.docx_entry (database_id, ${expression}, id)`;
}

/** The same checks for every form, in the manner of the app: sets for reading, one call per row for writing. */
function policies(): string[] {
  const visible = (column: string) =>
    `${column} IN (SELECT app.places_with_permission('project.view'))`;
  const may = (permission: string) =>
    `app.has_place_permission(database_id, '${permission}')`;
  const tables = VARIANTS.flatMap((v) => [
    `${v}_entry`,
    ...(hasValues(v) ? [`${v}_value`] : []),
  ]);
  const statements: string[] = [];
  for (const table of [...tables, "field", "link"]) {
    const t = `measure.${table}`;
    const right = table === "field" ? "project.manage" : "project.edit";
    const read =
      table === "link"
        ? `${visible("database_id")} AND ${visible("target_database_id")}`
        : visible("database_id");
    statements.push(
      `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`,
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`,
      `CREATE POLICY s ON ${t} FOR SELECT USING (${read})`,
      `CREATE POLICY i ON ${t} FOR INSERT WITH CHECK (${may(right)})`,
      `CREATE POLICY u ON ${t} FOR UPDATE USING (${may(right)}) WITH CHECK (${may(right)})`,
      `CREATE POLICY d ON ${t} FOR DELETE USING (${may(right)})`,
    );
  }
  statements.push(
    "GRANT USAGE ON SCHEMA measure TO buketz_app",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA measure TO buketz_app",
  );
  return statements;
}

// ------------------------------------------------------------------------------------------ data

function data(): string[] {
  const id = (key: string) => `md5(${key})::uuid`;
  const pick = (key: string) => `pg_temp.pick(${key})`;
  const word = (key: string) =>
    `('wort' || floor(power(1000.0::float8, ${pick(key)}))::int)`;
  const choice = (n: string, key: string) =>
    id(`'opt' || ${n} || ':' || floor(power(10.0::float8, ${pick(key)}))::int`);
  const ws = `'${WORKSPACE}'::uuid`;
  const big = `'${BIG_DB}'::uuid`;
  const fan = `CASE WHEN n = 1 THEN 1 WHEN n <= 101 THEN 2 WHEN n <= 10101 THEN 3 END`;
  const types = FIELDS.map(
    ([from, to, type]) =>
      `SELECT n, '${type}' AS type FROM generate_series(${from}, ${to}) n`,
  ).join(" UNION ALL ");
  const value = `(workspace_id, database_id, definition_id, type, entry_id, text_value, number_value,
    date_value, boolean_value, option_id, option_ids, account_id)`;
  const statements = [
    "SET session_replication_role = replica",
    "SET work_mem = '256MB'",
    // The default shared memory of the container is too small for parallel joins of this size.
    "SET max_parallel_workers_per_gather = 0",
    `CREATE FUNCTION pg_temp.pick(key text) RETURNS float8 LANGUAGE sql IMMUTABLE
       AS $$ SELECT (hashtextextended(key, ${SEED}) & 1048575) / 1048576.0 $$`,
    `INSERT INTO app.auth_user (id, name, email, email_verified)
       SELECT ${id("'account' || n")}, 'Account ' || n, 'storage-' || n || '@measure.test', true
         FROM generate_series(1, 20) n`,
    `INSERT INTO app.workspace (id, name) VALUES (${ws}, '${MARKER}')`,
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
       SELECT ${ws}, u.id, r.id FROM app.auth_user u, app.role r WHERE r.workspace_id IS NULL AND r.key = 'member'`,
    `INSERT INTO app.project (id, workspace_id, name)
       SELECT ${id("'db' || n")}, ${ws}, 'Database ' || n FROM generate_series(0, ${SMALL}) n`,
    `INSERT INTO app.place (id, workspace_id, kind) SELECT id, workspace_id, 'project' FROM app.project`,
    // Account 1 sees everything, account 2 the big database and every tenth of the small ones.
    `INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id)
       SELECT ${id("'db' || n")}, ${ws}, ${id("'account1'")}, r.id FROM generate_series(0, ${SMALL}) n, app.role r
        WHERE r.workspace_id IS NULL AND r.key = 'project_manager'
       UNION ALL
       SELECT ${id("'db' || n")}, ${ws}, ${id("'account2'")}, r.id FROM generate_series(0, ${SMALL}) n, app.role r
        WHERE r.workspace_id IS NULL AND r.key = 'project_editor' AND (n = 0 OR n % 10 = 1)`,
    `INSERT INTO measure.field (id, workspace_id, database_id, field_no, type)
       SELECT ${id("'field' || d || ':' || t.n")}, ${ws}, ${id("'db' || d")}, t.n, t.type
         FROM generate_series(0, ${SMALL}) d, (${types}) t
        WHERE d = 0 OR t.n IN (${SMALL_FIELDS.join()})`,
    `CREATE TEMP TABLE e AS
       SELECT ${id("'entry' || d || ':' || n")} AS id, d, ${id("'db' || d")} AS database_id, n AS seq
         FROM generate_series(0, ${SMALL}) d,
              generate_series(1, CASE WHEN d = 0 THEN ${BIG} ELSE ${SMALL_ENTRIES} END) n`,
    `INSERT INTO measure.rows_entry (id, workspace_id, database_id, seq)
       SELECT id, ${ws}, database_id, seq FROM e`,
    `INSERT INTO measure.rows_value ${value}
       SELECT ${ws}, database_id, definition_id, type, entry_id,
         CASE type WHEN 'text' THEN ${word("k || 'a'")} || ' ' || ${word("k || 'b'")}
                   WHEN 'long_text' THEN (SELECT string_agg(${word("k || ':' || i")}, ' ' ORDER BY i)
                                            FROM generate_series(1, 40) i) END,
         CASE WHEN type = 'number' THEN floor(${pick("k")} * CASE WHEN field_no = 11 THEN 1000 ELSE 10000 END) END,
         CASE WHEN type = 'date' THEN DATE '2024-01-01' + floor(${pick("k")} * 1000)::int END,
         CASE WHEN type = 'checkbox' THEN ${pick("k")} < 0.3 END,
         CASE WHEN type = 'single_select' THEN ${choice("field_no", "k")} END,
         CASE WHEN type = 'multi_select'
              THEN (SELECT array_agg(DISTINCT ${choice("field_no", "k || ':' || i")})
                      FROM generate_series(1, 1 + floor(${pick("k || 'n'")} * 3)::int) i) END,
         CASE WHEN type = 'person' THEN ${id(`'account' || (1 + floor(${pick("k")} * 20)::int)`)} END
         FROM (SELECT e.database_id, e.id AS entry_id, f.id AS definition_id, f.type, f.field_no,
                      e.d || ':' || e.seq || ':' || f.field_no AS k
                 FROM e JOIN measure.field f ON f.database_id = e.database_id
                WHERE f.type <> 'relation' AND f.field_no < 39) x
        WHERE field_no IN (11, 12, 13, 19, 20, 29) OR ${pick("k || 'empty'")} >= 0.1`,
    // Field 37 links up to two entries of small databases.
    `INSERT INTO measure.link (database_id, entry_id, field_no, target_database_id, target_id)
       SELECT ${big}, ${id("'entry0:' || n")}, 37, ${id("'db' || d")}, ${id("'entry' || d || ':' || s")}
         FROM (SELECT n, 2 + floor(${pick("'to' || n || ':' || i")} * ${SMALL - 1})::int AS d,
                      1 + floor(${pick("'at' || n || ':' || i")} * ${SMALL_ENTRIES})::int AS s
                 FROM generate_series(1, ${BIG}) n, generate_series(1, 2) i
                WHERE ${pick("'has' || n || ':' || i")} < 0.6) x
       ON CONFLICT DO NOTHING`,
    // Field 38 links one entry: the first three of small database 1 take 1, 100 and 10000 of them.
    `INSERT INTO measure.link (database_id, entry_id, field_no, target_database_id, target_id)
       SELECT ${big}, ${id("'entry0:' || n")}, 38, ${id("'db' || d")}, ${id("'entry' || d || ':' || s")}
         FROM (SELECT n,
                      CASE WHEN ${fan} IS NULL THEN 2 + floor(${pick("'to' || n")} * ${SMALL - 1})::int ELSE 1 END AS d,
                      COALESCE(${fan}, 1 + floor(${pick("'at' || n")} * ${SMALL_ENTRIES})::int) AS s
                 FROM generate_series(1, ${BIG}) n) x`,
    `INSERT INTO measure.rows_value (workspace_id, database_id, definition_id, type, entry_id, number_value)
       SELECT a.workspace_id, a.database_id, ${id("'field0:39'")}, 'number', a.entry_id,
              a.number_value * b.number_value + c.number_value
         FROM measure.rows_value a
         JOIN measure.rows_value b ON b.entry_id = a.entry_id AND b.definition_id = ${id("'field0:12'")}
         JOIN measure.rows_value c ON c.entry_id = a.entry_id AND c.definition_id = ${id("'field0:13'")}
        WHERE a.definition_id = ${id("'field0:11'")}`,
    `CREATE UNIQUE INDEX fill_value_idx ON measure.rows_value (entry_id, definition_id)`,
    `ANALYZE measure.rows_value`,
    `INSERT INTO measure.rows_value (workspace_id, database_id, definition_id, type, entry_id, number_value)
       SELECT ${ws}, l.database_id, ${id("'field0:40'")}, 'number', l.entry_id, t.number_value
         FROM measure.link l
         JOIN measure.field f ON f.database_id = l.target_database_id AND f.field_no = 11
         JOIN measure.rows_value t ON t.entry_id = l.target_id AND t.definition_id = f.id
        WHERE l.field_no = 38`,
    "DROP INDEX measure.fill_value_idx",
    "ANALYZE measure.rows_value",
    "ANALYZE measure.field",
    `CREATE TEMP TABLE d AS
       SELECT v.entry_id AS id, jsonb_object_agg(f.field_no, ${VALUE}) AS doc
         FROM measure.rows_value v JOIN measure.field f ON f.id = v.definition_id GROUP BY v.entry_id`,
  ];
  for (const v of VARIANTS.slice(1)) {
    statements.push(
      hasDoc(v)
        ? `INSERT INTO measure.${v}_entry (id, workspace_id, database_id, seq, doc)
             SELECT e.id, ${ws}, e.database_id, e.seq, d.doc FROM e JOIN d USING (id)`
        : `INSERT INTO measure.${v}_entry SELECT * FROM measure.rows_entry`,
    );
    if (v === "rowsx") {
      statements.push(
        "INSERT INTO measure.rowsx_value SELECT * FROM measure.rows_value",
      );
    }
    if (v === "mix") {
      statements.push(
        `INSERT INTO measure.mix_value SELECT v.* FROM measure.rows_value v
           JOIN measure.field f ON f.id = v.definition_id WHERE f.field_no IN (${FILTERED.join()})`,
      );
    }
  }
  statements.push("SET session_replication_role = origin");
  return statements;
}

async function fill(admin: Client): Promise<void> {
  const { rows } = await admin.query<{ empty: boolean }>(
    "SELECT NOT EXISTS (SELECT 1 FROM app.auth_user) AS empty",
  );
  if (!rows[0]!.empty) throw new Error("The database holds accounts");
  for (const statement of [
    ...schema(),
    ...data(),
    ...indexes(),
    ...policies(),
  ]) {
    const start = performance.now();
    await admin.query(statement);
    const seconds = (performance.now() - start) / 1000;
    if (seconds > 5) {
      console.error(`${seconds.toFixed(0)} s: ${statement.slice(0, 90)}`);
    }
  }
  await admin.query("VACUUM ANALYZE");
}

// ----------------------------------------------------------------------------------------- reads

type Sql = { text: string; values?: unknown[] };
const sql = (text: string, values?: unknown[]): Sql => ({ text, values });

type Filter = { n: number; rows: string; doc: string };

/** One to five conditions, each form of them saying the same. */
function filters(count: number, selective: boolean): Filter[] {
  const number = selective ? 990 : 100;
  const date = selective ? "2025-01-01" : "2024-04-01";
  const k = selective ? 2 : 1;
  const all: Filter[] = [
    {
      n: 11,
      rows: `v.number_value >= ${number}`,
      doc: `${docNumber(11)} >= ${number}`,
    },
    {
      n: 29,
      rows: `v.option_id = '${option(29, k)}'`,
      doc: `e.doc @> '{"29":"${option(29, k)}"}'`,
    },
    {
      n: 19,
      rows: `v.date_value >= '${date}'`,
      doc: `${docText(19)} >= '${date}'`,
    },
    {
      n: 25,
      rows: `v.boolean_value = ${selective}`,
      doc: `e.doc @> '{"25":${selective}}'`,
    },
    {
      n: 33,
      rows: `v.option_ids @> ARRAY['${option(33, k)}']::uuid[]`,
      doc: `e.doc @> '{"33":["${option(33, k)}"]}'`,
    },
  ];
  return all.slice(0, count);
}

const exists = (v: Variant, list: Filter[], id: string) =>
  list
    .map(
      (
        f,
      ) => ` AND EXISTS (SELECT 1 FROM measure.${v}_value v WHERE v.entry_id = ${id}
        AND v.definition_id = '${field(f.n)}' AND ${f.rows})`,
    )
    .join("");
const docWhere = (list: Filter[]) => list.map((f) => ` AND ${f.doc}`).join("");

type Cursor = { date: string; id: string } | null;

/** Ids and sort value (field 20, always set) of the entries that match, in order. */
function matching(
  v: Variant,
  list: Filter[],
  cursor: Cursor,
  limit: number | null,
): string {
  const end = limit === null ? "" : ` LIMIT ${limit}`;
  if (hasValues(v)) {
    const after = cursor
      ? ` AND (s.date_value, s.entry_id) > ('${cursor.date}'::date, '${cursor.id}'::uuid)`
      : "";
    return `SELECT s.entry_id AS id, s.date_value::text AS key FROM measure.${v}_value s
      WHERE s.database_id = '${BIG_DB}' AND s.definition_id = '${field(20)}'${after}${exists(v, list, "s.entry_id")}
      ORDER BY s.date_value, s.entry_id${end}`;
  }
  const after = cursor
    ? ` AND (${docText(20)}, e.id) > ('${cursor.date}', '${cursor.id}'::uuid)`
    : "";
  return `SELECT e.id, ${docText(20)} AS key FROM measure.${v}_entry e
    WHERE e.database_id = '${BIG_DB}' AND e.doc ? '20'${after}${docWhere(list)}
    ORDER BY ${docText(20)}, e.id${end}`;
}

/** 100 entries with all their values and links. */
function pageWithValues(v: Variant): string {
  const links = `(SELECT jsonb_agg(l.target_id ORDER BY l.field_no, l.target_id)
                    FROM measure.link l WHERE l.entry_id = p.id) AS links`;
  const page = `WITH p AS (${matching(v, [], null, 100)})`;
  // mix reads the document, its value rows are for filtering only.
  return hasDoc(v)
    ? `${page} SELECT p.id, e.doc, ${links} FROM p JOIN measure.${v}_entry e ON e.id = p.id
         ORDER BY p.key, p.id`
    : `${page} SELECT p.id, x.doc, ${links} FROM p CROSS JOIN LATERAL (
         SELECT jsonb_object_agg(f.field_no, ${VALUE}) AS doc FROM measure.${v}_value v
           JOIN measure.field f ON f.id = v.definition_id WHERE v.entry_id = p.id) x
         ORDER BY p.key, p.id`;
}

function groups(v: Variant, n: 29 | 33, list: Filter[]): string {
  if (hasValues(v)) {
    const [value, from] =
      n === 29
        ? ["v0.option_id", ""]
        : ["o", " CROSS JOIN unnest(v0.option_ids) o"];
    return `SELECT ${value}::text AS g, count(*) FROM measure.${v}_value v0${from}
      WHERE v0.database_id = '${BIG_DB}' AND v0.definition_id = '${field(n)}'${exists(v, list, "v0.entry_id")}
      GROUP BY 1 ORDER BY 1`;
  }
  const [value, from] =
    n === 29
      ? [`e.doc->>'29'`, ""]
      : ["o", ` CROSS JOIN jsonb_array_elements_text(e.doc->'33') o`];
  return `SELECT ${value} AS g, count(*) FROM measure.${v}_entry e${from}
    WHERE e.database_id = '${BIG_DB}' AND e.doc ? '${n}'${docWhere(list)} GROUP BY 1 ORDER BY 1`;
}

function fullText(v: Variant, term: string): string {
  const query = `to_tsquery('simple', '${term}')`;
  const hit =
    v === "rows" || v === "rowsx"
      ? `SELECT DISTINCT v.entry_id AS id FROM measure.${v}_value v
          WHERE v.database_id = '${BIG_DB}' AND v.type IN ('text', 'long_text')
            AND to_tsvector('simple', v.text_value) @@ ${query}`
      : `SELECT e.id FROM measure.${v}_entry e WHERE e.database_id = '${BIG_DB}'
            AND jsonb_to_tsvector('simple', e.doc, '["string"]') @@ ${query}`;
  return `SELECT id, count(*) OVER () AS total FROM (${hit}) h ORDER BY id LIMIT 100`;
}

/** Entries with the highest value of the stored field 39 (formula) or 40 (lookup). */
function sortStored(v: Variant, n: 39 | 40): string {
  return hasValues(v)
    ? `SELECT entry_id AS id, number_value AS x FROM measure.${v}_value
        WHERE database_id = '${BIG_DB}' AND definition_id = '${field(n)}' AND number_value IS NOT NULL
        ORDER BY number_value DESC, entry_id DESC LIMIT 100`
    : `SELECT e.id, ${docNumber(n)} AS x FROM measure.${v}_entry e
        WHERE e.database_id = '${BIG_DB}' AND e.doc ? '${n}'
        ORDER BY ${docNumber(n)} DESC, e.id DESC LIMIT 100`;
}

const formulaRows = (v: Variant, id: string) =>
  `SELECT a.number_value * b.number_value + c.number_value
     FROM measure.${v}_value a
     JOIN measure.${v}_value b ON b.entry_id = a.entry_id AND b.definition_id = '${field(12)}'
     JOIN measure.${v}_value c ON c.entry_id = a.entry_id AND c.definition_id = '${field(13)}'
    WHERE a.entry_id = ${id} AND a.definition_id = '${field(11)}'`;
const formulaDoc = `(${docNumber(11)} * ${docNumber(12)} + ${docNumber(13)})`;

function sortComputedFormula(v: Variant): string {
  // mix has no rows for the operands.
  return v === "rows" || v === "rowsx"
    ? `SELECT a.entry_id AS id, a.number_value * b.number_value + c.number_value AS x
         FROM measure.${v}_value a
         JOIN measure.${v}_value b ON b.entry_id = a.entry_id AND b.definition_id = '${field(12)}'
         JOIN measure.${v}_value c ON c.entry_id = a.entry_id AND c.definition_id = '${field(13)}'
        WHERE a.database_id = '${BIG_DB}' AND a.definition_id = '${field(11)}'
        ORDER BY x DESC, id DESC LIMIT 100`
    : `SELECT e.id, ${formulaDoc} AS x FROM measure.${v}_entry e
        WHERE e.database_id = '${BIG_DB}' AND e.doc ?& ARRAY['11', '12', '13']
        ORDER BY x DESC, e.id DESC LIMIT 100`;
}

/** Field 11 of the entry linked in field 38, read through the policies of the target. */
function sortComputedLookup(v: Variant): string {
  const [join, value] =
    v === "rows" || v === "rowsx"
      ? [
          `JOIN measure.field f ON f.database_id = l.target_database_id AND f.field_no = 11
           JOIN measure.${v}_value t ON t.entry_id = l.target_id AND t.definition_id = f.id`,
          "t.number_value",
        ]
      : [
          `JOIN measure.${v}_entry t ON t.id = l.target_id`,
          docNumber(11, "t.doc"),
        ];
  return `SELECT l.entry_id AS id, ${value} AS x FROM measure.link l ${join}
    WHERE l.database_id = '${BIG_DB}' AND l.field_no = 38 AND ${value} IS NOT NULL
    ORDER BY x DESC, id DESC LIMIT 100`;
}

/** A page with formula and lookup, stored or computed. */
function pageDerived(v: Variant, stored: boolean): string {
  const rows = v === "rows" || v === "rowsx";
  const own = (n: number) =>
    hasValues(v)
      ? `(SELECT number_value FROM measure.${v}_value WHERE entry_id = p.id AND definition_id = '${field(n)}')`
      : `(SELECT ${docNumber(n)} FROM measure.${v}_entry e WHERE e.id = p.id)`;
  const formula = stored
    ? own(39)
    : rows
      ? `(${formulaRows(v, "p.id")})`
      : `(SELECT ${formulaDoc} FROM measure.${v}_entry e WHERE e.id = p.id)`;
  const lookup = stored
    ? own(40)
    : `(SELECT ${rows ? "t.number_value" : docNumber(11, "t.doc")} FROM measure.link l
          ${
            rows
              ? `JOIN measure.field f ON f.database_id = l.target_database_id AND f.field_no = 11
                 JOIN measure.${v}_value t ON t.entry_id = l.target_id AND t.definition_id = f.id`
              : `JOIN measure.${v}_entry t ON t.id = l.target_id`
          }
         WHERE l.entry_id = p.id AND l.field_no = 38)`;
  return `WITH p AS (${matching(v, [], null, 100)})
    SELECT p.id, ${formula} AS formula, ${lookup} AS lookup FROM p ORDER BY p.key, p.id`;
}

// ---------------------------------------------------------------------------------------- writes

/** Statements to time and, untimed after them, what they have to leave behind in every form. */
type Write = { run: Sql[]; check?: Sql; admin?: boolean };

function setValue(
  v: Variant,
  n: number,
  column: "number" | "text" | "option",
  literal: string,
  ids: string,
  database = 0,
): Sql[] {
  const statements: Sql[] = [];
  const db = uuid(`db${database}`);
  if (hasDoc(v)) {
    const json = column === "number" ? literal : `"${literal}"`;
    statements.push(
      sql(`UPDATE measure.${v}_entry SET doc = jsonb_set(doc, '{${n}}', '${json}'), version = version + 1
             WHERE id IN (${ids})`),
    );
  }
  if (v === "rows" || v === "rowsx" || (v === "mix" && FILTERED.includes(n))) {
    const type = column === "option" ? "single_select" : column;
    const target = column === "option" ? "option_id" : `${column}_value`;
    statements.push(
      sql(
        `DELETE FROM measure.${v}_value WHERE definition_id = '${field(n, database)}' AND entry_id IN (${ids})`,
      ),
      sql(`INSERT INTO measure.${v}_value (workspace_id, database_id, definition_id, type, entry_id, ${target})
             SELECT '${WORKSPACE}', '${db}', '${field(n, database)}', '${type}', e.id, '${literal}'
               FROM measure.${v}_entry e WHERE e.id IN (${ids})`),
    );
  }
  if (!hasDoc(v)) {
    statements.push(
      sql(
        `UPDATE measure.${v}_entry SET version = version + 1 WHERE id IN (${ids})`,
      ),
    );
  }
  return statements;
}

/** Count and hash of the documents of entries, the same text in every form. */
function state(v: Variant, ids: string): Sql {
  const docs = hasDoc(v)
    ? `SELECT id, doc FROM measure.${v}_entry WHERE id IN (${ids})`
    : `SELECT v.entry_id AS id, jsonb_object_agg(f.field_no, ${VALUE}) AS doc FROM measure.${v}_value v
         JOIN measure.field f ON f.id = v.definition_id WHERE v.entry_id IN (${ids}) GROUP BY 1`;
  return sql(
    `SELECT count(*), md5(string_agg(id::text || doc::text, ',' ORDER BY id)) FROM (${docs}) x`,
  );
}

const bigEntries = (v: Variant, count: number) =>
  `SELECT id FROM measure.${v}_entry WHERE database_id = '${BIG_DB}' AND seq <= ${count}`;
const one = (id: string) => `'${id}'`;

function writes(payload: string): [string, (v: Variant) => Write | null][] {
  const changed = entry(0, Math.min(BIG, 20_000));
  const change =
    (n: number, column: "number" | "text", literal: string) =>
    (v: Variant) => ({
      run: setValue(v, n, column, literal, one(changed)),
      check: state(v, one(changed)),
    });
  const list: [string, (v: Variant) => Write | null][] = [
    ["change one value, filtered field", change(11, "number", "123")],
    ["change one value, unfiltered field", change(2, "text", "changed")],
    [
      "change one value and its stored formula",
      (v) => {
        const run = setValue(v, 11, "number", "123", one(changed));
        const result = hasDoc(v)
          ? `SELECT ${formulaDoc} FROM measure.${v}_entry e WHERE e.id = '${changed}'`
          : formulaRows(v, one(changed));
        if (hasDoc(v)) {
          run.push(
            sql(`UPDATE measure.${v}_entry e SET doc = jsonb_set(doc, '{39}', to_jsonb(${formulaDoc}))
                   WHERE e.id = '${changed}'`),
          );
        }
        if (hasValues(v)) {
          // mix takes the result from the document, it has no rows for the operands.
          run.push(
            sql(
              `DELETE FROM measure.${v}_value WHERE entry_id = '${changed}' AND definition_id = '${field(39)}'`,
            ),
            sql(`INSERT INTO measure.${v}_value (workspace_id, database_id, definition_id, type, entry_id, number_value)
                   VALUES ('${WORKSPACE}', '${BIG_DB}', '${field(39)}', 'number', '${changed}', (${result}))`),
          );
        }
        return { run, check: state(v, one(changed)) };
      },
    ],
    [
      "change 1000 entries",
      (v) => ({
        run: setValue(v, 29, "option", option(29, 5), bigEntries(v, 1000)),
        check: state(v, bigEntries(v, 1000)),
      }),
    ],
    [
      "new field",
      () => ({
        run: [
          sql(`INSERT INTO measure.field (id, workspace_id, database_id, field_no, type)
                 VALUES ('${uuid("new field")}', '${WORKSPACE}', '${BIG_DB}', 41, 'text')`),
        ],
      }),
    ],
    [
      "make field 14 filterable (index or backfill)",
      (v) => {
        if (v === "docx") {
          return {
            admin: true,
            run: [sql(expressionIndex(14))],
          };
        }
        if (v !== "mix") return null;
        return {
          run: [
            sql(`INSERT INTO measure.mix_value (workspace_id, database_id, definition_id, type, entry_id, number_value)
                   SELECT workspace_id, database_id, '${field(14)}', 'number', id, (doc->>'14')::float8
                     FROM measure.mix_entry WHERE database_id = '${BIG_DB}' AND doc ? '14'`),
          ],
        };
      },
    ],
    [
      "convert field 11 from number to text",
      (v) => {
        const run = [
          sql(
            `UPDATE measure.field SET type = 'text' WHERE id = '${field(11)}'`,
          ),
        ];
        if (hasDoc(v)) {
          run.push(
            sql(`UPDATE measure.${v}_entry SET doc = jsonb_set(doc, '{11}', to_jsonb(doc->>'11')),
                        version = version + 1 WHERE database_id = '${BIG_DB}' AND doc ? '11'`),
          );
        }
        if (hasValues(v)) {
          run.push(
            sql(`WITH gone AS (DELETE FROM measure.${v}_value
                   WHERE database_id = '${BIG_DB}' AND definition_id = '${field(11)}' RETURNING *)
                 INSERT INTO measure.${v}_value (workspace_id, database_id, definition_id, type, entry_id, text_value)
                 SELECT workspace_id, database_id, definition_id, 'text', entry_id, number_value::text FROM gone`),
          );
        }
        if (!hasDoc(v)) {
          run.push(
            sql(
              `UPDATE measure.${v}_entry SET version = version + 1 WHERE database_id = '${BIG_DB}'`,
            ),
          );
        }
        return { run, check: state(v, bigEntries(v, 1000)) };
      },
    ],
    [
      "import 10000 entries",
      (v) => {
        const items = "jsonb_array_elements($1::jsonb) x";
        const run = [
          sql(
            `INSERT INTO measure.${v}_entry (id, workspace_id, database_id, seq${hasDoc(v) ? ", doc" : ""})
               SELECT (x->>'id')::uuid, '${WORKSPACE}', '${BIG_DB}', (x->>'seq')::int${hasDoc(v) ? ", x->'doc'" : ""}
                 FROM ${items}`,
            [payload],
          ),
        ];
        if (hasValues(v)) {
          const when = (type: string, expression: string) =>
            `CASE WHEN f.type = '${type}' THEN ${expression} END`;
          run.push(
            sql(
              `INSERT INTO measure.${v}_value (workspace_id, database_id, definition_id, type, entry_id, text_value,
                   number_value, date_value, boolean_value, option_id, option_ids, account_id)
                 SELECT '${WORKSPACE}', '${BIG_DB}', f.id, f.type, (x->>'id')::uuid,
                   CASE WHEN f.type IN ('text', 'long_text') THEN kv.value #>> '{}' END,
                   ${when("number", "(kv.value #>> '{}')::float8")},
                   ${when("date", "(kv.value #>> '{}')::date")},
                   ${when("checkbox", "(kv.value #>> '{}')::boolean")},
                   ${when("single_select", "(kv.value #>> '{}')::uuid")},
                   ${when("multi_select", "ARRAY(SELECT jsonb_array_elements_text(kv.value))::uuid[]")},
                   ${when("person", "(kv.value #>> '{}')::uuid")}
                   FROM ${items} CROSS JOIN LATERAL jsonb_each(x->'doc') kv
                   JOIN measure.field f ON f.database_id = '${BIG_DB}' AND f.field_no = kv.key::int
                   ${v === "mix" ? `WHERE f.field_no IN (${FILTERED.join()})` : ""}`,
              [payload],
            ),
          );
        }
        return {
          run,
          check: state(
            v,
            `SELECT id FROM measure.${v}_entry WHERE database_id = '${BIG_DB}' AND seq > ${BIG}`,
          ),
        };
      },
    ],
  ];
  // The first three entries of small database 1 are linked by 1, 100 and 10000 entries.
  [1, 100, 10_000].forEach((referrers, i) => {
    const target = entry(1, i + 1);
    const refs = `SELECT entry_id FROM measure.link WHERE target_id = '${target}' AND field_no = 38`;
    const source = (v: Variant) =>
      setValue(v, 11, "number", "777", one(target), 1);
    list.push([
      `change a value linked by ${referrers}, lookup computed`,
      (v) => ({ run: source(v), check: state(v, one(target)) }),
    ]);
    list.push([
      `change a value linked by ${referrers}, lookup stored`,
      (v) => ({
        run: [
          ...source(v),
          ...setValue(v, 40, "number", "777", refs).filter(
            (s) => !s.text.includes("_entry SET version"),
          ),
        ],
        check: state(v, refs),
      }),
    ]);
  });
  return list;
}

// ------------------------------------------------------------------------------------- measuring

type Outcome = {
  times: number[];
  result: string | null;
  rows: number;
  timedOut: boolean;
  plan?: string;
};

async function once(
  client: Client,
  actor: Actor | null,
  write: Write,
  options: { check: boolean; explain?: number },
) {
  await client.query("BEGIN");
  try {
    for (const { text, values } of actor ? actingStatements(actor) : []) {
      await client.query(text, values);
    }
    await client.query(`SET LOCAL statement_timeout = '${TIMEOUT}'`);
    const times: number[] = [];
    const results: unknown[] = [];
    let plan: string | undefined;
    for (const [i, { text, values }] of write.run.entries()) {
      if (options.explain === i) {
        const explained = await client.query<{ "QUERY PLAN": string }>(
          `EXPLAIN (ANALYZE, BUFFERS) ${text}`,
          values,
        );
        plan = explained.rows.map((row) => row["QUERY PLAN"]).join("\n");
        continue;
      }
      const start = performance.now();
      const { rows } = await client.query(text, values);
      times.push(performance.now() - start);
      results.push(...rows);
    }
    if (options.check && write.check) {
      await client.query("SET LOCAL statement_timeout = 0");
      results.push(...(await client.query(write.check.text)).rows);
    }
    return { times, results, plan };
  } finally {
    await client.query("ROLLBACK");
  }
}

async function measure(
  client: Client,
  actor: Actor | null,
  write: Write,
  after: () => Promise<void>,
  everyRun: boolean,
): Promise<Outcome> {
  const outcome: Outcome = {
    times: [],
    result: null,
    rows: 0,
    timedOut: false,
  };
  let slowest = 0;
  try {
    const first = await once(client, actor, write, { check: true });
    outcome.result = JSON.stringify(first.results);
    outcome.rows = first.results.length;
    slowest = first.times.indexOf(Math.max(...first.times));
    // Ten runs of what takes this long would not fit into the job; the cell says so.
    const runs = first.times.reduce((a, b) => a + b, 0) > 15_000 ? 3 : RUNS;
    for (let i = 0; i < runs; i++) {
      if (everyRun) await after();
      const run = await once(client, actor, write, { check: false });
      outcome.times.push(run.times.reduce((a, b) => a + b, 0));
    }
  } catch (error) {
    if ((error as { code?: string }).code !== "57014") throw error;
    outcome.timedOut = true;
  }
  outcome.times.sort((a, b) => a - b);
  const median = outcome.times[Math.floor(outcome.times.length / 2)] ?? 0;
  if (outcome.timedOut || median > 500) {
    try {
      if (outcome.timedOut) {
        // Without ANALYZE: it would only time out again.
        await client.query("BEGIN");
        try {
          for (const s of actor ? actingStatements(actor) : []) {
            await client.query(s.text, s.values);
          }
          const last = write.run.at(-1)!;
          const { rows } = await client.query<{ "QUERY PLAN": string }>(
            `EXPLAIN ${last.text}`,
            last.values,
          );
          outcome.plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
        } finally {
          await client.query("ROLLBACK");
        }
      } else {
        outcome.plan = (
          await once(client, actor, write, { check: false, explain: slowest })
        ).plan;
      }
    } catch (error) {
      outcome.plan = String(error);
    }
  }
  return outcome;
}

function cell(o: Outcome | null): string {
  if (!o) return "–";
  if (o.timedOut) return `> ${TIMEOUT.replace("s", " s")}`;
  const at = (q: number) =>
    o.times[Math.ceil(q * o.times.length) - 1]!.toFixed(1);
  const note = o.times.length < RUNS ? ` (n=${o.times.length})` : "";
  return `${at(0.5)} / ${at(0.95)} / ${at(1)}${note}`;
}

const plans: string[] = [];
const header = () => {
  console.log(`| Case | Account | Result rows | ${VARIANTS.join(" | ")} |`);
  console.log(
    `| --- | --- | ---: | ${VARIANTS.map(() => "---:").join(" | ")} |`,
  );
};

/** One line of the table. Throws when two forms disagree, which makes their times worthless. */
async function line(
  name: string,
  account: string,
  one: (v: Variant) => Promise<Outcome | null>,
): Promise<void> {
  const outcomes: (Outcome | null)[] = [];
  for (const v of VARIANTS) {
    const outcome = await one(v);
    outcomes.push(outcome);
    console.error(`${name} | ${account} | ${v} | ${cell(outcome)}`);
    if (outcome?.plan) {
      plans.push(
        `### ${name}, ${account}, ${v}\n\n\`\`\`\n${outcome.plan}\n\`\`\``,
      );
    }
  }
  const done = outcomes.filter((o): o is Outcome => !!o && !o.timedOut);
  console.log(
    `| ${name} | ${account} | ${done[0]?.rows ?? ""} | ${outcomes.map(cell).join(" | ")} |`,
  );
  if (new Set(done.map((o) => o.result)).size > 1) {
    throw new Error(`The forms disagree: ${name}, ${account}`);
  }
}

async function sizes(admin: Client): Promise<void> {
  console.log("| Form | Table MB | Index MB | TOAST MB | Total MB |");
  console.log("| --- | ---: | ---: | ---: | ---: |");
  for (const form of [...VARIANTS, "link", "field"]) {
    const names = (VARIANTS as readonly string[]).includes(form)
      ? [
          `${form}_entry`,
          ...(hasValues(form as Variant) ? [`${form}_value`] : []),
        ]
      : [form];
    const { rows } = await admin.query<Record<string, string>>(
      `SELECT sum(pg_relation_size(c.oid)) AS t, sum(pg_indexes_size(c.oid)) AS i,
              sum(CASE WHEN c.reltoastrelid = 0 THEN 0 ELSE pg_total_relation_size(c.reltoastrelid) END) AS o,
              sum(pg_total_relation_size(c.oid)) AS a
         FROM pg_class c WHERE c.relnamespace = 'measure'::regnamespace AND c.relname = ANY ($1)`,
      [names],
    );
    const mb = (bytes: string) => (Number(bytes) / 1048576).toFixed(1);
    const { t, i, o, a } = rows[0]!;
    console.log(`| ${form} | ${mb(t!)} | ${mb(i!)} | ${mb(o!)} | ${mb(a!)} |`);
  }
}

async function run(admin: Client, app: Client, only: string): Promise<void> {
  const { rows: filled } = await admin.query(
    "SELECT 1 FROM app.workspace WHERE name = $1",
    [MARKER],
  );
  if (!filled.length) throw new Error("The database is not filled");
  type Reader = [string, Actor, Client, Sql[]];
  const actors: Reader[] = [
    ["all", { accountId: uuid("account1") }, app, []],
    ["part", { accountId: uuid("account2") }, app, []],
  ];
  // The operators of jsonb and of full text are not leakproof, so row level security keeps them away
  // from the indexes. This is what a SECURITY DEFINER function does that checks the database once.
  const checked: Reader = [
    "part, right checked once",
    { accountId: uuid("account2") },
    admin,
    [
      sql(`DO $$ BEGIN IF NOT app.has_place_permission('${BIG_DB}', 'project.view')
             THEN RAISE EXCEPTION 'not visible'; END IF; END $$`),
    ],
  ];
  const everyone = [...actors, checked];
  console.log(
    `${BIG} entries in the big database, ${SMALL} small ones with ${SMALL_ENTRIES}, seed ${SEED}. Times in ms: median / p95 / max of ${RUNS} runs.\n`,
  );
  await sizes(admin);
  console.log("");
  header();
  const nothing = async () => {};
  const read = async (
    name: string,
    statement: (v: Variant) => string,
    who = actors,
  ) => {
    if (!name.includes(only)) return;
    for (const [account, actor, client, before] of who) {
      await line(name, account, (v) =>
        measure(
          client,
          actor,
          { run: [...before, sql(statement(v))] },
          nothing,
          false,
        ),
      );
    }
  };

  for (const selective of [true, false]) {
    for (let count = 1; count <= 5; count++) {
      const list = filters(count, selective);
      const name = `filter ${count} fields, ${selective ? "selective" : "unselective"}`;
      await read(
        `${name}, first page`,
        (v) => matching(v, list, null, 100),
        everyone,
      );
      // The deep page starts after four fifths of what this account finds.
      for (const who of everyone) {
        const all = (
          await once(
            who[2],
            who[1],
            { run: [sql(matching("rowsx", list, null, null))] },
            { check: false },
          )
        ).results as { id: string; key: string }[];
        const at = all[Math.floor(all.length * 0.8)];
        const cursor = at ? { date: at.key, id: at.id } : null;
        await read(
          `${name}, deep page`,
          (v) => matching(v, list, cursor, 100),
          [who],
        );
      }
    }
  }
  await read("page of 100 with all values", pageWithValues);
  for (const [n, type] of [
    [29, "single"],
    [33, "multi"],
  ] as const) {
    await read(
      `count per group, ${type} select`,
      (v) => groups(v, n, []),
      everyone,
    );
    await read(
      `count per group, ${type} select, filtered`,
      (v) => groups(v, n, filters(1, false).concat(filters(3, false).slice(2))),
      everyone,
    );
  }
  await read("full text, rare word", (v) => fullText(v, "wort900"), everyone);
  await read("full text, frequent word", (v) => fullText(v, "wort1"), everyone);
  await read("page with formula and lookup, computed", (v) =>
    pageDerived(v, false),
  );
  await read("page with formula and lookup, stored", (v) =>
    pageDerived(v, true),
  );
  await read("sort by formula, computed", sortComputedFormula);
  await read("sort by formula, stored", (v) => sortStored(v, 39), everyone);
  await read("sort by lookup, computed", sortComputedLookup);
  // Computed on the way in with all rights, so an account sees values of targets it cannot reach.
  await read("sort by lookup, stored", (v) => sortStored(v, 40), everyone);

  const { rows: items } = await admin.query<{ payload: string }>(
    `SELECT jsonb_agg(jsonb_build_object('id', md5('import' || seq)::uuid, 'seq', ${BIG} + seq,
              'doc', doc) ORDER BY seq)::text AS payload
       FROM measure.doc_entry WHERE database_id = $1 AND seq <= 10000`,
    [BIG_DB],
  );
  const [account, actor] = actors[0]!;
  for (const [name, write] of writes(items[0]!.payload)) {
    if (!name.includes(only)) continue;
    const heavy = /convert|import|10000|filterable/.test(name);
    await line(name, account, async (v) => {
      const w = write(v);
      if (!w) return null;
      const vacuum = async () => {
        for (const table of [
          `${v}_entry`,
          ...(hasValues(v) ? [`${v}_value`] : []),
          "field",
        ]) {
          await admin.query(`VACUUM ANALYZE measure.${table}`);
        }
      };
      const outcome = await measure(
        w.admin ? admin : app,
        w.admin ? null : actor,
        w,
        vacuum,
        heavy,
      );
      await vacuum();
      return outcome;
    });
  }
  if (plans.length)
    console.log(`\n## Plans above 500 ms\n\n${plans.join("\n\n")}`);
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
  if (BIG < 1000 || SMALL < 2 || SMALL_ENTRIES < 3) {
    throw new Error(
      "MEASURE_BIG >= 1000, MEASURE_SMALL >= 2 and MEASURE_SMALL_ENTRIES >= 3",
    );
  }
  // As the connections of the app.
  const options = "-c jit=off";
  const admin = new Client({ connectionString: MEASURE_ADMIN_URL, options });
  const app = new Client({ connectionString: MEASURE_APP_URL, options });
  await admin.connect();
  try {
    if (mode === "fill") return await fill(admin);
    await app.connect();
    try {
      await run(admin, app, only);
    } finally {
      await app.end();
    }
  } finally {
    await admin.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

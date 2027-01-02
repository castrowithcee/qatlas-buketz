import type { Client } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseFieldOption,
  deleteBaseTable,
  getBaseTable,
  listBaseFieldOptions,
  restoreBaseTable,
} from "@/lib/bases";
import type { SearchFilter } from "@/lib/search";

/** The part of measure.ts that is about the entries of bases. */

type Id = (kind: string, n: number) => string;
type Find = (
  text: string,
  filter?: SearchFilter,
) => (actor: Actor) => Promise<unknown>;

const ENTRIES = Number(process.env.MEASURE_ENTRIES ?? 100_000);

/**
 * One table with entries of six fields, whose texts are those of the tasks of FILL. Every 200th holds
 * the same rare word, "seltenposten<n>". Account 1 manages the base, account 203 only sees it, without
 * the history. The entries wait for the worker, see fillBases.
 */
const fillSql = (tasks: number) => `
BEGIN;
CREATE FUNCTION pg_temp.id(kind text, n bigint) RETURNS uuid LANGUAGE sql IMMUTABLE
  AS $$ SELECT overlay(overlay(md5(kind || n) placing '4' from 13) placing '8' from 17)::uuid $$;
INSERT INTO app.base (id, workspace_id, name) VALUES (pg_temp.id('base', 1), pg_temp.id('workspace', 1), 'Lagerbestand');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT pg_temp.id('base', 1), pg_temp.id('workspace', 1), 'base', pg_temp.id('account', a), r.id
    FROM (VALUES (1, 'project_manager'), (203, 'project_viewer')) m (a, key)
    JOIN app.role r ON r.workspace_id IS NULL AND r.key = m.key;
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES (pg_temp.id('base table', 1), pg_temp.id('workspace', 1), pg_temp.id('base', 1), 'Posten', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format)
  SELECT pg_temp.id('base field', n), pg_temp.id('workspace', 1), pg_temp.id('base', 1), pg_temp.id('base table', 1),
         'Feld ' || n, type, n, CASE type WHEN 'number' THEN 'plain' END
    FROM unnest(ARRAY['text', 'text', 'long_text', 'number', 'single_select', 'date']) WITH ORDINALITY f (type, n);
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position)
  SELECT pg_temp.id('base option', n), pg_temp.id('workspace', 1), pg_temp.id('base', 1), pg_temp.id('base table', 1),
         pg_temp.id('base field', 5), 'Lagerort ' || n, 'gray', n FROM generate_series(1, 10) n;
SET LOCAL session_replication_role = replica;
INSERT INTO app.base_entry_with_trash (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by, updated_at)
  SELECT pg_temp.id('base entry', n), pg_temp.id('workspace', 1), pg_temp.id('base', 1), pg_temp.id('base table', 1),
         jsonb_build_object(pg_temp.id('base field', 1), 'Posten ' || n, pg_temp.id('base field', 2), 'seltenposten' || n % 200,
                            pg_temp.id('base field', 3), t.description, pg_temp.id('base field', 4), n + 0.25,
                            pg_temp.id('base field', 5), pg_temp.id('base option', 1 + n % 10),
                            pg_temp.id('base field', 6), '2026-01-01'),
         n, pg_temp.id('account', 1), pg_temp.id('account', 1), TIMESTAMPTZ '2024-01-01' + n * interval '9 minutes'
    FROM generate_series(1, ${ENTRIES}) n JOIN app.task t ON t.id = pg_temp.id('task', 1 + n % ${tasks});
SET LOCAL session_replication_role = origin;
INSERT INTO app.search_waiting_entry (entry_id) SELECT e.id FROM app.base_entry e;
COMMIT;
VACUUM ANALYZE app.base_entry_with_trash, app.search_waiting_entry;
`;

const seconds = (since: number) =>
  `${((performance.now() - since) / 1000).toFixed(1)} s`;

/** Does what the worker does until no entry waits any more, and tells how long that took. */
async function indexWaiting(admin: Client): Promise<string> {
  const start = performance.now();
  let [steps, longest] = [0, 0];
  for (;;) {
    const began = performance.now();
    const { rows } = await admin.query<{ more: boolean }>(
      "SELECT app.index_waiting_entries() AS more",
    );
    if (!rows[0]!.more) break;
    steps++;
    longest = Math.max(longest, performance.now() - began);
  }
  return `${seconds(start)} in ${steps} steps, the longest ${longest.toFixed(0)} ms`;
}

export async function fillBases(
  admin: Client,
  run: (script: string) => Promise<void>,
  /** How many tasks there are. */
  tasks: number,
): Promise<void> {
  await run(fillSql(tasks));
  console.log(`Indexing ${ENTRIES} entries: ${await indexWaiting(admin)}`);
  await run("VACUUM ANALYZE;\n");
}

export const baseCases = (
  id: Id,
  find: Find,
): [string, (actor: Actor) => Promise<unknown>][] => {
  const entries: SearchFilter = { kind: ["base_entry"] };
  return [
    ["bases, rare word", find("seltenposten7")],
    // Also in the tasks and pages of FILL.
    ["bases, frequent word everywhere", find("baba")],
    ["bases, frequent word, entries only", find("baba", entries)],
    ["bases, word in every entry", find("posten")],
    ["bases, frequent and rare word", find("baba seltenposten7")],
    ["bases, mistyped word in every entry", find("postne")],
    ["bases, mistyped frequent word", find("rechbuang")],
    ["bases, part of most texts", find("contains:ung")],
    ["bases, number", find("4711,25")],
    ["bases, option", find('"Lagerort 7"')],
    [
      "bases, frequent word, one base",
      find("baba", { place: [id("base", 1)] }),
    ],
    ["bases, without a text", find("")],
  ];
};

/** What concerns all entries of the table, one after the other. The table is there again at the end. */
export async function changeBases(
  admin: Client,
  id: Id,
  find: Find,
): Promise<void> {
  const actor = { accountId: id("account", 1) };
  const [base, table] = [id("base", 1), id("base table", 1)];
  const timed = async <T>(what: string, work: () => Promise<T>) => {
    const start = performance.now();
    const result = await work();
    console.log(`${what}: ${(performance.now() - start).toFixed(0)} ms`);
    return result;
  };
  const count = (text: string) =>
    find(text, { place: [base], kind: ["base_entry"] })(actor);
  const show = async (text: string) =>
    timed(
      `Search for ${text}, found ${String(await count(text))}, once more`,
      () => count(text),
    );
  const ok = <T extends { status: string }>(result: T, status: string) => {
    if (result.status !== status) throw new Error(JSON.stringify(result));
  };

  const field = id("base field", 5);
  const options = await listBaseFieldOptions(actor, base, table, field, {
    limit: 1,
    after: null,
  });
  const [option] = options!.items;
  ok(
    await timed("Renaming an option of a tenth of the entries", () =>
      changeBaseFieldOption(actor, base, table, field, option!.id, {
        version: option!.version,
        name: `Umlagerung ${option!.version}`,
      }),
    ),
    "changed",
  );
  console.log(`Indexing them again: ${await indexWaiting(admin)}`);
  await show(`Umlagerung ${option!.version}`);

  const { version } = (await getBaseTable(actor, base, table))!;
  const deleted = await timed("Deleting the table", () =>
    deleteBaseTable(actor, base, table, version),
  );
  if (deleted.status !== "deleted") throw new Error(JSON.stringify(deleted));
  await show("posten");
  await show("postne");
  ok(
    await timed("Restoring it", () =>
      restoreBaseTable(actor, base, table, deleted.table.version),
    ),
    "restored",
  );
  await show("posten");
}

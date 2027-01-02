import { psql, psqlSession } from "./stack";

// Finds everything that belongs to a workspace by the catalog of the database, so that no test has to know the tables.

/**
 * Tables that belong to no workspace: neither they nor what their foreign keys lead to has a workspace_id. A new table
 * that is in no workspace is named here with the reason. One whose rows name something of a workspace without a
 * foreign key also has to go in app.purge_workspace.
 */
export const IN_NO_WORKSPACE: Record<string, string> = {
  account_language: "a choice of the account",
  account_open_as: "a choice of the account",
  account_phone_bar: "a choice of the account",
  account_time_zone: "a choice of the account",
  audit_relinked: "empty again at the end of every transaction",
  audit_restored: "empty again at the end of every transaction",
  audit_salt: "one value for the lines of all workspaces",
  auth_account: "of the account",
  auth_jwks: "of the instance: signs the access of assistants",
  auth_oauth_access_token: "always empty",
  auth_oauth_client: "an assistant, as its document says",
  auth_oauth_client_assertion: "proofs of assistants that were used",
  auth_oauth_client_resource: "of an assistant",
  auth_oauth_consent: "of the account",
  auth_oauth_refresh_token: "of the account",
  auth_oauth_resource: "of the instance",
  auth_rate_limit: "counts by account, token or address",
  auth_session: "of the account",
  auth_two_factor: "of the account",
  auth_user: "the account itself",
  auth_verification: "of an address",
  base_history_change:
    "without foreign keys to be faster, goes with its line and entry",
  chat_search_rebuild: "where the worker is",
  calendar_feed:
    "of the account; a trigger on app.workspace takes a workspace that is gone for good off its list",
  calendar_source:
    "a calendar that people have entered, goes with the last one",
  calendar_source_month: "of such a calendar",
  bot_challenge_use:
    "challenges that were solved, forgotten two hours later, without what for",
  base_webhook_change: "empty again at the end of every transaction",
  file_removal: "contents that the storage still has to delete",
  file_open_count: "one row: since when opened files are counted",
  instance_admin: "of the account",
  instance_backup: "of the instance",
  instance_setting: "of the instance",
  instance_storage: "a sum of the instance",
  job: "of the worker; app.purge_workspace_jobs deletes those of the workspace",
  notification_quiet_hours: "a choice of the account",
  notification_setting: "a choice of the account",
  other_calendar: "of the account",
  other_calendar_month: "of the account",
  public_base_change: "a note for the worker, which it takes every second",
  public_domain_name:
    "names that were once confirmed, kept for good without whose they were",
  public_base_ended: "a note for the worker, which it takes every minute",
  push_device: "of the account",
  push_key: "of the instance",
  rate_limit_counter: "counts by account, token or address",
  rate_limit_place: "counts by account, token or address",
  release_check: "of the instance",
  search_kind: "the same for all",
  search_rebuild: "where the worker is",
  search_waiting_entry: "a note for the worker, goes with its entry",
  service_check: "of the instance",
  worker_heartbeat: "of the worker",
};

/**
 * Tables with a foreign key to app.api_token that is only for connections of assistants. A token can be of an agent of a
 * workspace and belong to that, but app.check_agent_token lets no connection be of one.
 */
const OF_CONNECTIONS = [
  "auth_oauth_access_token",
  "auth_oauth_consent",
  "auth_oauth_refresh_token",
];

/** Has a workspace_id, but only one row for all, which the worker moves on. */
export const MOVING: Record<string, string> = {
  search_word_round: "where the worker is in the words of all workspaces",
};

/** What may still name a workspace that was deleted for good, or something in it. */
export const MAY_STAY: Record<string, string> = {
  account_event:
    "the proof: that it was deleted and by whom, brought back and gone for good",
};

type Table = {
  name: string;
  /** Null without one, otherwise whether it is always set. */
  workspace: boolean | null;
  hasId: boolean;
  /** Foreign keys: the columns here and there. */
  keys: { to: string; own: string[]; other: string[] }[];
};

const tables = (): Table[] =>
  JSON.parse(
    psql(
      "postgres",
      `SELECT json_agg(json_build_object('name', c.relname,
         'workspace', (SELECT a.attnotnull FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'workspace_id'),
         'hasId', EXISTS (SELECT 1 FROM pg_attribute a
                           WHERE a.attrelid = c.oid AND a.attname = 'id' AND a.atttypid = 'uuid'::regtype),
         'keys', (SELECT COALESCE(json_agg(json_build_object('to', o.relname,
                     'own', (SELECT json_agg(a.attname ORDER BY k.n) FROM unnest(f.conkey) WITH ORDINALITY k (col, n)
                               JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = k.col),
                     'other', (SELECT json_agg(a.attname ORDER BY k.n) FROM unnest(f.confkey) WITH ORDINALITY k (col, n)
                                 JOIN pg_attribute a ON a.attrelid = f.confrelid AND a.attnum = k.col))
                   ORDER BY f.conname), '[]')
                   FROM pg_constraint f JOIN pg_class o ON o.oid = f.confrelid
                  WHERE f.conrelid = c.oid AND f.contype = 'f')) ORDER BY c.relname)
         FROM pg_class c WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r'`,
    ),
  );

/**
 * Per table a condition for its rows x that belong to the workspace: by their own workspace_id, or because a foreign
 * key leads to such a row. Without a table that can have none.
 */
function belonging(all: Table[], workspace: string): Map<string, string> {
  const byName = new Map(all.map((table) => [table.name, table]));
  const condition = (
    name: string,
    x: string,
    seen: string[],
  ): string | null => {
    const table = byName.get(name)!;
    if (name === "workspace") return `${x}.id = '${workspace}'`;
    const own =
      table.workspace === null ? [] : [`${x}.workspace_id = '${workspace}'`];
    if (table.workspace) return own[0]!;
    const parents = table.keys
      .filter(
        ({ to }) =>
          !seen.includes(to) &&
          !(to === "api_token" && OF_CONNECTIONS.includes(name)),
      )
      .flatMap(({ to, own, other }) => {
        const parent = `x${seen.length}`;
        const its = condition(to, parent, [...seen, name]);
        const joined = own.map(
          (col, i) => `${parent}.${other[i]} = ${x}.${col}`,
        );
        return its
          ? [
              `EXISTS (SELECT 1 FROM app.${to} ${parent} WHERE ${joined.join(" AND ")} AND ${its})`,
            ]
          : [];
      });
    const any = [...own, ...parents];
    return any.length ? `(${any.join(" OR ")})` : null;
  };
  return new Map(
    all.flatMap(({ name }) => {
      const its = condition(name, "x", [name]);
      return its ? [[name, its] as const] : [];
    }),
  );
}

// Below x.* and not x, because a table may have a column of that name.

function read<T>(text: string): T {
  const out = psqlSession("postgres", text);
  if (/ERROR|FATAL/.test(out)) throw new Error(out);
  return JSON.parse(out) as T;
}
/** One value per table. */
const perTable = <T>(
  entries: [string, string][],
  before = "",
): Record<string, T> =>
  read(
    `${before}SELECT json_object_agg(name, value) FROM (${entries
      .map(([name, value]) => `SELECT '${name}' AS name, (${value}) AS value`)
      .join("\nUNION ALL ")}) v;`,
  );

/** Tables outside of app, which nothing here looks at. The history of the migrations is in public. */
export const tablesElsewhere = (): string =>
  psql(
    "postgres",
    `SELECT COALESCE(string_agg(c.oid::regclass::text, ', '), '') FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND s.nspname !~ '^(app|public|information_schema|pg_.*)$'`,
  );

/** The tables that are neither in a workspace nor named above, and those named there that are in one or gone. */
export function unsortedTables(): string[] {
  const all = tables();
  const inWorkspace = belonging(all, "");
  return [
    ...all
      .map(({ name }) => name)
      .filter((name) => inWorkspace.has(name) === name in IN_NO_WORKSPACE),
    ...Object.keys(IN_NO_WORKSPACE).filter(
      (name) => !all.some((table) => table.name === name),
    ),
  ];
}

/** The tables that can have rows of a workspace. */
export const tablesOfWorkspaces = (): string[] => [
  ...belonging(tables(), "").keys(),
];

/** How many rows of the workspace each table has that can have some. */
export const rowsOf = (workspace: string): Record<string, number> =>
  perTable(
    [...belonging(tables(), workspace)].map(([name, its]) => [
      name,
      `SELECT count(*) FROM app.${name} x WHERE ${its}`,
    ]),
  );

/** The ids of everything in the workspace, and its own. */
export function idsOf(workspace: string): string[] {
  const all = tables();
  const conditions = belonging(all, workspace);
  const parts = all
    .filter(({ name, hasId }) => hasId && conditions.has(name))
    .map(
      ({ name }) =>
        `SELECT x.id FROM app.${name} x WHERE ${conditions.get(name)}`,
    );
  return read(
    `SELECT json_agg(DISTINCT i.id) FROM (${parts.join("\nUNION ALL ")}) i;`,
  );
}

/** How many rows name one of these ids or storage keys anywhere, by table. Without those that name none. */
export function namedIn(names: string[]): Record<string, number> {
  const found = perTable<number>(
    tables().map(({ name }) => [
      name,
      `SELECT count(*) FROM app.${name} x WHERE EXISTS (
         SELECT 1 FROM regexp_matches((x.*)::text, '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{2}/[0-9a-f]{2}/[0-9a-f]{32}', 'g') m (id)
           JOIN named n ON n.id = m.id[1])`,
    ]),
    `CREATE TEMP TABLE named (id text PRIMARY KEY);
INSERT INTO named SELECT DISTINCT unnest('{${names.join(",")}}'::text[]);
ANALYZE named;
`,
  );
  return Object.fromEntries(
    Object.entries(found).filter(([, count]) => count > 0),
  );
}

/** What the server changes by itself, and what counts requests. */
const RESTLESS = [
  "auth_rate_limit",
  "idempotency_key",
  "job",
  "rate_limit_counter",
  "rate_limit_place",
];

/** What the worker writes again and again although nothing changes, by table. */
const MADE_AGAIN: Record<string, string[]> = {
  public_base: [
    "due_at",
    "claim",
    "claimed_until",
    "read_at",
    "settled",
    "fence",
  ],
};

/** What names its workspace by no foreign key, so that belonging() cannot find it. */
const LOOSE: Record<string, (workspace: string) => string> = {
  base_history_change: (workspace) =>
    `x.table_id IN (SELECT t.id FROM app.base_table_with_trash t WHERE t.workspace_id = '${workspace}')`,
};

/** What comes with the installation, for all workspaces. */
const BUILT_IN: Record<string, string> = {
  role: "x.workspace_id IS NULL",
  role_permission:
    "EXISTS (SELECT 1 FROM app.role r WHERE r.id = x.role_id AND r.workspace_id IS NULL)",
};

/**
 * A checksum per table of everything that must stay when the workspace gone is deleted: the rows of the one beside it,
 * those that name one of the people, and the roles that are there for all.
 */
export function checksums(
  gone: string,
  beside: string,
  people: string[],
): Record<string, string> {
  const all = tables();
  const [going, staying] = [belonging(all, gone), belonging(all, beside)];
  return perTable(
    all
      .filter(({ name }) => !RESTLESS.includes(name))
      .map(({ name }) => [
        name,
        `SELECT count(*) || ' ' || COALESCE(md5(string_agg(r.one, '' ORDER BY r.one)), '')
           FROM (SELECT md5((to_jsonb(x.*) - '{${(MADE_AGAIN[name] ?? []).join(",")}}'::text[])::text) AS one FROM app.${name} x
                  WHERE ((x.*)::text ~ '${people.join("|")}' OR ${staying.get(name) ?? LOOSE[name]?.(beside) ?? "false"} OR ${BUILT_IN[name] ?? "false"})
                    AND NOT COALESCE(${going.get(name) ?? "false"}, false)) r`,
      ]),
  );
}

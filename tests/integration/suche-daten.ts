import { randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { search, type SearchFilter } from "@/lib/search";
import { createStorageKey } from "@/lib/storage";
import { psqlSession } from "./stack";

// What the tests of the search share: accounts, places and a short way to objects in them. Everything
// is created and removed with SQL. The operations run against the runtime role through psql-db.ts, so
// a test file mocks "@/lib/db" with it.

const run = randomBytes(4).toString("hex");
const uuids = <N extends string>(...names: N[]) =>
  Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<N, string>;

/** w1 and w2 share only the editor. Nobody but outsider is in other. */
export const ws = uuids("w1", "w2", "other");
/** a and b are projects of w1, t a teamspace of w1, c a project of w2, x one of other. */
export const places = uuids("a", "b", "t", "c", "x");
export type Place = keyof typeof places;
const homeOf = { a: "w1", b: "w1", t: "w1", c: "w2", x: "other" } as const;
export const home = (place: Place) => ws[homeOf[place]];

const members = {
  editor: { a: "editor", b: "editor", t: "editor", c: "editor" },
  viewer: { a: "viewer", t: "viewer" },
  none: {}, // member of w1 without a place
  admin: { a: "viewer" }, // administers w1 with a confirmed TOTP
  outsider: { x: "editor" }, // administers other with a confirmed TOTP
} as const satisfies Record<string, Partial<Record<Place, string>>>;
export type Name = keyof typeof members;
const names = Object.keys(members) as Name[];
const inWorkspaces: [keyof typeof ws, Name, string][] = [
  ["w1", "editor", "member"],
  ["w2", "editor", "member"],
  ["w1", "viewer", "member"],
  ["w1", "none", "member"],
  ["w1", "admin", "admin"],
  ["other", "outsider", "admin"],
];
export const accounts = uuids(...names);
/** Both belong to editor. */
export const tokens = uuids("onlyA", "onlyW2");

export const as = (name: Name | keyof typeof tokens): Actor =>
  name in tokens
    ? {
        accountId: accounts.editor,
        tokenId: tokens[name as keyof typeof tokens],
      }
    : { accountId: accounts[name as Name] };

export const literal = (value: string | null) =>
  value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`;

/** Runs SQL and fails on any error. */
export function sql(text: string): string {
  const out = psqlSession("postgres", text);
  expect(out).not.toMatch(/ERROR|FATAL/);
  return out;
}

export function setUp(): void {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const totp = ["admin", "outsider"];
  sql(`BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${accounts[n]}', 'Konto ${n}', '${n}-suche-${run}@buketz.test', true, ${totp.includes(n)})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 'x', 'x', id, true FROM app.auth_user WHERE id IN ('${accounts.admin}', '${accounts.outsider}');
INSERT INTO app.workspace (id, name) VALUES
  ('${ws.w1}', 'Eins ${run}'), ('${ws.w2}', 'Zwei ${run}'), ('${ws.other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inWorkspaces.map(([w, n, key]) => `('${ws[w]}', '${accounts[n]}', ${role(key)})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${(["a", "b", "c", "x"] as const).map((p) => `('${places[p]}', '${home(p)}', 'Projekt ${p}')`).join(",")};
INSERT INTO app.teamspace (id, workspace_id, name, description) VALUES ('${places.t}', '${ws.w1}', 'Handbuch', 'Wissen zum Büro');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${names
    .flatMap((n) =>
      Object.entries(members[n]).map(
        ([p, key]) =>
          `('${places[p as Place]}', '${home(p as Place)}', '${p === "t" ? "teamspace" : "project"}', '${accounts[n]}', ${role(`project_${key}`)})`,
      ),
    )
    .join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${tokens.onlyA}', '${accounts.editor}', 'nur a', 'a-${run}', 'x', '{}', ARRAY['${places.a}'::uuid]),
  ('${tokens.onlyW2}', '${accounts.editor}', 'nur w2', 'b-${run}', 'x', ARRAY['${ws.w2}'::uuid], '{}');
COMMIT;`);
}

export function tearDown(): void {
  sql(`DELETE FROM app.workspace WHERE id IN (${Object.values(ws).map(literal).join(",")});
DELETE FROM app.auth_user WHERE id IN (${Object.values(accounts).map(literal).join(",")});`);
}

export type TaskInput = {
  title: string;
  description?: string;
  in?: Place[];
  by?: Name;
  byToken?: keyof typeof tokens;
  changedAt?: string;
  deleted?: boolean;
};

/** Adds a task and returns its id. The first place decides the workspace. */
export function addTask(input: TaskInput): string {
  const id = randomUUID();
  const at = input.in ?? ["a"];
  const workspace = home(at[0]!);
  sql(`BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES
  ${at.map((p) => `('${id}', '${places[p]}', '${workspace}')`).join(",")};
INSERT INTO app.task (id, workspace_id, title, description, status_id, created_by, created_by_token, updated_at, deleted_at)
  SELECT '${id}', '${workspace}', ${literal(input.title)}, ${literal(input.description ?? "")}, id,
         '${accounts[input.by ?? "editor"]}', ${literal(input.byToken ? tokens[input.byToken] : null)},
         ${input.changedAt ? literal(input.changedAt) : "now()"}, ${input.deleted ? "now()" : "NULL"}
    FROM app.task_status WHERE workspace_id = '${workspace}' ORDER BY position LIMIT 1;
COMMIT;`);
  return id;
}

/** Adds a comment as the runtime role, because a trigger notes who acts. */
export function addComment(task: string, body: string, by: Name = "editor") {
  const id = randomUUID();
  sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${accounts[by]}', true);
INSERT INTO app.task_comment (id, task_id, workspace_id, body)
  SELECT '${id}', id, workspace_id, ${literal(body)} FROM app.task WHERE id = '${task}';
COMMIT;`);
  return id;
}

export function addFile(name: string, place: Place = "a"): string {
  const id = randomUUID();
  sql(`BEGIN;
INSERT INTO app.file (id, workspace_id, project_id, name, created_by)
  VALUES ('${id}', '${home(place)}', '${places[place]}', ${literal(name)}, '${accounts.editor}');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, created_by)
  VALUES ('${id}', '${home(place)}', 1, ${literal(name)}, 'application/pdf', 0, repeat('0', 64), '${createStorageKey()}', '${accounts.editor}');
COMMIT;`);
  return id;
}

export const find = (
  text: string,
  who: Name | keyof typeof tokens = "editor",
  filter: SearchFilter = {},
  limit = 100,
) => search(as(who), { text, filter, limit, after: null, counts: true });

/** The titles of what is found, sorted, of a comment with its text. */
export const titles = async (
  text: string,
  who: Name | keyof typeof tokens = "editor",
  filter: SearchFilter = {},
) =>
  (await find(text, who, filter)).items
    .map(({ kind, title, excerpt }) =>
      kind === "comment" ? `${title}: ${excerpt?.text}` : title,
    )
    .sort();

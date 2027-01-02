import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// What the tests of deleted places share: accounts, two workspaces and short ways through the API.
// Everything belongs to accounts and workspaces of the run of one test file and is removed with SQL.

const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, a member of no place
  "manager", // creates the places and manages them
  "member", // edits in the places it is put into
  "plain", // member of the workspace without a place
  "leaver", // member who leaves the workspace in a test
  "admin", // manages the members of the workspace, but no place
  "stranger", // in no workspace
  "outsider", // owner of the other workspace
] as const;
export type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
export const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const sessions = byName(() => randomBytes(24).toString("hex"));
export const cookies = {} as Record<Name, string>;
export const ws = { own: randomUUID(), other: randomUUID() };

export type Kind = "project" | "teamspace" | "base";
export const KINDS: Kind[] = ["project", "teamspace", "base"];
export type Method = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
/** A person with a session, or the agent of one with a token. */
export type Who = Name | `${Name}Agent`;
type Row = Record<string, unknown> & { id: string; version: number };

export const sql = (text: string) => psql("postgres", text);
/** Several statements as the owner of the tables. */
export function admin(text: string): string {
  const out = psqlSession("postgres", text);
  expect(out, text).not.toMatch(/ERROR|FATAL/);
  return out;
}
/** One transaction of the runtime role for the account, or for its agent. Errors stay in the output. */
export const acting = (who: Who, statements: string) => {
  const name = who.replace("Agent", "") as Name;
  const token = who.endsWith("Agent")
    ? sql(
        `SELECT id FROM app.api_token WHERE token_hash = '${tokens[name].hash}'`,
      )
    : "";
  return psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[name]}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${statements}
COMMIT;`,
  );
};
export const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

export function call(
  method: Method,
  path: string,
  who: Who = "manager",
  body?: object | string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const name = who.replace("Agent", "") as Name;
  return fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...(who.endsWith("Agent")
        ? { Authorization: `Bearer ${tokens[name].token}` }
        : { Cookie: cookies[name], Origin: new URL(baseUrl).origin }),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(typeof body === "object"
        ? { "Content-Type": "application/json" }
        : {}),
      ...headers,
    },
    body: typeof body === "object" ? JSON.stringify(body) : body,
  });
}
export async function ok<T = Row>(
  response: Response,
  status = 200,
): Promise<T> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return (text === "" ? null : JSON.parse(text)) as T;
}
export async function refusal(
  response: Response,
  status: number,
  code: string,
): Promise<{ currentVersion?: number }> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}
export const get = async <T = Row>(path: string, who: Who = "manager") =>
  ok<T>(await call("GET", path, who));
export const post = async <T = Row>(
  path: string,
  body: object | string,
  who: Who = "manager",
) => ok<T>(await call("POST", path, who, body), 201);

export const pathOf = (kind: Kind, id: string) => `/${kind}s/${id}`;

/** A new place with its manager. The API adds teamspaces and bases, but no projects. */
export async function newPlace(
  kind: Kind,
  name: string,
  by: Name = "manager",
): Promise<{ id: string; version: number }> {
  if (kind !== "project") {
    return post(`/workspaces/${ws.own}/${kind}s`, { name }, by);
  }
  const id = randomUUID();
  admin(
    `INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name}');`,
  );
  enter(kind, id, by, "manager");
  return { id, version: versionOf(kind, id) };
}
/** A new place of the manager, with others who edit in it. */
export async function place(
  kind: Kind,
  name: string,
  ...editors: Name[]
): Promise<string> {
  const { id } = await newPlace(kind, name);
  for (const n of editors) enter(kind, id, n);
  return id;
}
export const enter = (kind: Kind, id: string, n: Name, key = "editor") =>
  sql(
    `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
     VALUES ('${id}', '${ws.own}', '${kind}', '${ids[n]}', ${role(`project_${key}`)})`,
  );
export const leave = (id: string, n: Name) =>
  sql(
    `DELETE FROM app.place_member WHERE place_id = '${id}' AND user_id = '${ids[n]}'`,
  );

export const remove = async (
  kind: Kind,
  id: string,
  who: Who = "manager",
  version?: number,
) =>
  call("DELETE", pathOf(kind, id), who, undefined, {
    "If-Match": String(version ?? (await get(pathOf(kind, id))).version),
  });
export const versionOf = (kind: Kind, id: string) =>
  Number(sql(`SELECT version FROM app.${kind} WHERE id = '${id}'`));
export const restore = (
  kind: Kind,
  id: string,
  who: Who = "manager",
  version = versionOf(kind, id),
) => call("POST", `${pathOf(kind, id)}/restore`, who, { version });
export const preview = (kind: Kind, id: string, who: Who = "manager") =>
  call("GET", `${pathOf(kind, id)}/deletion-preview`, who);
export type Trashed = {
  id: string;
  kind: Kind;
  name: string;
  deletedAt: string;
  deletedBy: {
    type: string;
    tokenName: string | null;
    account: { id: string; name: string };
  };
  restorableUntil: string | null;
  version: number;
};
export const trash = async (who: Who = "manager", query = "?limit=100") =>
  get<{ data: Trashed[]; nextCursor: string | null }>(
    `/workspaces/${ws.own}/trash/places${query}`,
    who,
  );

export async function setUp(): Promise<void> {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  const inWorkspace: [string, Name, string][] = [
    [ws.own, "owner", "owner"],
    [ws.own, "manager", "member"],
    [ws.own, "member", "member"],
    [ws.own, "plain", "member"],
    [ws.own, "leaver", "member"],
    [ws.own, "admin", "admin"],
    [ws.other, "outsider", "owner"],
  ];
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-orte-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'Agent ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Orte 1 ${run}'), ('${ws.other}', 'Orte 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inWorkspace.map(([w, n, key]) => `('${w}', '${ids[n]}', ${role(key)})`).join(",")};`);
}

/** The same token with the right to automate. What a token may do is fixed once it exists, so a new one takes its place. */
export function letAutomate(who: Name): void {
  admin(`DELETE FROM app.api_token WHERE user_id = '${ids[who]}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix, can_automate) VALUES
  ('${ids[who]}', 'Agent ${who}', '${tokens[who].hash}', '${tokens[who].displayPrefix}', true);`);
}

/** Gives them a confirmed second factor. Turning it on ends their sessions, so they get theirs again. */
export function secure(...who: Name[]): void {
  const accounts = who.map((n) => `'${ids[n]}'`).join(",");
  admin(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${accounts});
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', u.id, true FROM app.auth_user u
   WHERE u.id IN (${accounts}) AND NOT EXISTS (SELECT 1 FROM app.auth_two_factor f WHERE f.user_id = u.id);
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${who.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")}
  ON CONFLICT (token) DO NOTHING;`);
}

export function tearDown(): void {
  const accounts = names.map((n) => `'${ids[n]}'`).join(",");
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
}

/** A project with 20,000 tasks, a thousand of which are in another one as well. */
export async function largeProject() {
  const large = await place("project", "Groß");
  const other = await place("project", "Teilt sich tausend");
  // The first thousand alone, and then ANALYZE: after another large project was deleted, the statistics know next to
  // no task, and the checks of every further one would read all that are new.
  const tasks = (
    which: string,
  ) => `INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT m.id, '${ws.own}', 'Aufgabe ' || m.n,
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'open' ORDER BY position LIMIT 1)
    FROM many m WHERE ${which};`;
  admin(`CREATE TEMP TABLE many AS SELECT gen_random_uuid() AS id, n FROM generate_series(1, 20000) n;
BEGIN;
${tasks("n <= 1000")}
ANALYZE app.task;
${tasks("n > 1000")}
INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${large}', '${ws.own}' FROM many;
INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${other}', '${ws.own}' FROM many WHERE n <= 1000;
COMMIT;
ANALYZE app.task; ANALYZE app.task_project;`);
  return { large, other };
}

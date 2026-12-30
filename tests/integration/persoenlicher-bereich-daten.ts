import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { createStorageKey } from "@/lib/storage";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// What the tests of the personal areas share. Accounts, workspaces and places are created and removed
// with SQL, everything in a personal area over the API or with the operations.

const run = randomBytes(4).toString("hex");
const names = [
  "member", // has the personal area the tests are about, editor of the team places
  "friend", // is invited into it
  "colleague", // member, editor of the team places
  "owner", // of the workspace, member of no place
  "admin", // of the workspace, viewer of the team places
  "guest", // of the workspace, in no place
  "outsider", // owner of another workspace
  "instance", // instance admin without any membership
] as const;
export type Name = (typeof names)[number];
export const ids = Object.fromEntries(
  names.map((n) => [n, randomUUID()]),
) as Record<Name, string>;
export const tokens = Object.fromEntries(
  names.map((n) => [n, createApiTokenValue()]),
) as Record<Name, ReturnType<typeof createApiTokenValue>>;
export const ws = { own: randomUUID(), other: randomUUID() };
/** What everybody of the workspace but the guest sees. */
export const team = {
  project: randomUUID(),
  teamspace: randomUUID(),
  base: randomUUID(),
  page: randomUUID(),
  task: randomUUID(),
  file: randomUUID(),
};

export const sql = (text: string) => psql("postgres", text);
export const admin = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out).not.toMatch(/ERROR|FATAL/);
  return out;
};
export const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
export const roleId = (key: string) => sql(`SELECT ${role(key)}`);
export const actor = (n: Name): Actor => ({ accountId: ids[n] });
export const as = (n: Name) => new Headers({ "x-account": ids[n] });

/** Changes the role in a place of the team, to take something into a personal area it is the one of a manager. */
export const setRole = (n: Name, key: string, place: string) =>
  admin(
    `UPDATE app.place_member SET role_id = ${role(key)} WHERE place_id = '${place}' AND user_id = '${ids[n]}';`,
  );

/** One transaction of the runtime role for the account, rolled back at the end. */
export const acting = (n: Name, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statements}
ROLLBACK;`,
  );

/** With the token of the account, or with another one. */
export function call(
  who: Name | { token: string },
  method: string,
  path: string,
  body?: object | string,
  headers: Record<string, string> = {},
) {
  return fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${typeof who === "string" ? tokens[who].token : who.token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(typeof body === "object"
        ? { "Content-Type": "application/json" }
        : {}),
      ...headers,
    },
    body: typeof body === "object" ? JSON.stringify(body) : body,
  });
}
export type Doc = { id: string; version: number } & Record<string, unknown>;
export async function ok<T = Doc>(
  response: Promise<Response>,
  status = 200,
): Promise<T> {
  const answer = await response;
  const text = await answer.text();
  expect(answer.status, text).toBe(status);
  return (text === "" ? undefined : JSON.parse(text)) as T;
}
/** What is seen of something else before, while and after a page of the member is in the trash. */
export async function throughTrash<T>(
  page: string,
  look: () => Promise<T>,
): Promise<[T, T, T]> {
  const version = () =>
    sql(`SELECT version FROM app.page WHERE id = '${page}'`);
  const before = await look();
  await ok(
    call("member", "DELETE", `/pages/${page}`, undefined, {
      "If-Match": version(),
    }),
  );
  const meanwhile = await look();
  await ok(
    call("member", "POST", `/pages/${page}/restore`, {
      version: Number(version()),
    }),
  );
  return [before, meanwhile, await look()];
}
export const status = async (response: Promise<Response>) =>
  (await response).status;

let position = 100;
export const newPage = (title: string, content = "") => ({
  title,
  content,
});
/** Pages that no job touches, by place, with their only version. */
export const pageRows = (
  workspace: string,
  pages: { id: string; place: string; title: string }[],
) => `BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title) VALUES
    ${pages.map(({ id, place, title }) => `('${id}', '${workspace}', '${place}', ${position++}, '${title}')`).join(",")}
  RETURNING id, workspace_id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, '' FROM added;
COMMIT;`;

export function setUp(): void {
  const { project, teamspace, base, page, task, file } = team;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-privat-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.instance}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.instance}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'privat', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Privat 1 ${run}'), ('${ws.other}', 'Privat 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.member}', ${role("member")}), ('${ws.own}', '${ids.friend}', ${role("member")}),
  ('${ws.own}', '${ids.colleague}', ${role("member")}), ('${ws.own}', '${ids.owner}', ${role("owner")}),
  ('${ws.own}', '${ids.admin}', ${role("admin")}), ('${ws.own}', '${ids.guest}', ${role("guest")}),
  ('${ws.other}', '${ids.outsider}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'Projekt');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'Handbuch');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', 'Lager');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id, p.workspace_id, p.kind, m.id::uuid, r.id
    FROM app.place p,
         (VALUES ('${ids.member}', 'project_editor'), ('${ids.colleague}', 'project_editor'), ('${ids.admin}', 'project_viewer')) m (id, key)
    JOIN app.role r ON r.workspace_id IS NULL AND r.key = m.key
   WHERE p.workspace_id = '${ws.own}';
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', 'Aufgabe', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1) FROM assigned;
BEGIN;
INSERT INTO app.file (id, workspace_id, teamspace_id, name) VALUES ('${file}', '${ws.own}', '${teamspace}', 'Team.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${file}', '${ws.own}', 1, 'Team.txt', 'application/octet-stream', 0, repeat('0', 64), '${createStorageKey()}');
COMMIT;`);
  admin(pageRows(ws.own, [{ id: page, place: teamspace, title: "Teamseite" }]));
}

/** Real sessions with the ids of their accounts, for what looks for one behind the stub of getSessionFor. */
export const openSessions = () =>
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  SELECT id, now() + interval '1 hour', id, now(), id FROM app.auth_user
   WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`);

/** The cookie of a new session, for requests in person. */
export function signedIn(who: Name): string {
  const key = compose([
    ...["exec", "-T", "app", "printenv", "BETTER_AUTH_SECRET"],
  ]).trim();
  const value = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", key).update(value).digest("base64");
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[who]}');`);
  return `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
}

export function tearDown(): void {
  const accounts = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.chat_channel WHERE workspace_id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
}

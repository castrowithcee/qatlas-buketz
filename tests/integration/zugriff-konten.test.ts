import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  deleteAccount,
  listAccountEventPeople,
  listAccountEvents,
  listAccounts,
  lockAccount,
  resetAccountPassword,
  resetSecondFactor,
  unlockAccount,
} from "@/lib/accounts/administration";
import { sendPasswordResetByAdmin } from "@/lib/auth/server";
import { recordVersion } from "@/lib/health/version-log";
import { createInvitation } from "@/lib/invitations";
import { createInvitationToken } from "@/lib/invitations/token";
import { createStorageKey } from "@/lib/storage";
import { createApiTokenValue } from "@/lib/tokens/token";
import { createWorkspace, listAllWorkspaces } from "@/lib/workspaces";
import { changeMemberRole, removeMember } from "@/lib/workspaces/members";
import { withTransaction } from "./psql-db";
import {
  baseUrl,
  compose,
  databaseSession,
  psql,
  psqlSession,
  waitFor,
} from "./stack";

// The operations run against the runtime role through psql-db.ts. The check of the session in front
// of them is that of the whole administration and covered by auth.test.ts; the database checks the
// instance admin once more, and that is real here.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => {
  const passes = (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  });
  return { checkInstanceAdmin: passes, checkWorkspacePermission: passes };
});
vi.mock("@/lib/auth/server", () => ({
  unusablePasswordHash: async () => "unusable",
  sendPasswordResetByAdmin: vi.fn(async () => true),
}));

// Accounts, workspaces and instance admins are created and removed with SQL.
const run = randomBytes(4).toString("hex");
const SESSION_COOKIE = "qatlas-one.session_token";
// An own rate limit budget per run, apart from the other test files.
const clientAddress = `198.19.${randomInt(256)}.${randomInt(256)}`;
let secret = "";

const admin = (sql: string) => {
  const out = psqlSession("postgres", sql);
  expect(out).not.toContain("ERROR");
  return out;
};
const scalar = (sql: string) => psql("postgres", sql);
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");

type Person = {
  id: string;
  name: string;
  email: string;
  token: string;
  tokenId: string;
  tokenName: string;
  cookie: string;
};
const people: Person[] = [];
const workspaces: string[] = [];

/** An account with a password, a session and a token. */
function person(label: string): Person {
  const { token, hash, displayPrefix } = createApiTokenValue();
  const session = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  const made: Person = {
    id: randomUUID(),
    name: `${label}-${run}`,
    email: `${label}-${run}@qatlas-one.test`,
    token,
    tokenId: randomUUID(),
    tokenName: `Agent ${label}-${run}`,
    cookie: `${SESSION_COOKIE}=${encodeURIComponent(`${session}.${signature}`)}`,
  };
  people.push(made);
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${made.id}', '${made.name}', '${made.email}', true);
INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at) VALUES ('${made.id}', 'credential', '${made.id}', 'hash', now());
INSERT INTO app.auth_session (expires_at, token, updated_at, user_id) VALUES (now() + interval '1 hour', '${session}', now(), '${made.id}');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES ('${made.tokenId}', '${made.id}', '${made.tokenName}', '${hash}', '${displayPrefix}');`);
  return made;
}

function workspace(label: string, members: [Person, string][]) {
  const made = { id: randomUUID(), name: `${label} ${run}` };
  workspaces.push(made.id);
  admin(`INSERT INTO app.workspace (id, name) VALUES ('${made.id}', '${made.name}');
${members.map(([who, key]) => join(made.id, who, key)).join("\n")}`);
  return made;
}
const join = (ws: string, who: Person, key: string) =>
  `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws}', '${who.id}', ${role(key)});`;
const joinPlace = (ws: string, place: string, who: Person, key: string) =>
  `INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id) VALUES ('${place}', '${ws}', '${who.id}', ${role(key)});`;

function project(ws: string, members: [Person, string][], name = "P") {
  const id = randomUUID();
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws}', '${name}');
${members.map(([who, key]) => joinPlace(ws, id, who, key)).join("\n")}`);
  return id;
}
const newTask = (id: string, ws: string, place: string) =>
  `BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${id}', '${ws}', 'T', id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' LIMIT 1;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${place}', '${ws}');
COMMIT;`;

const as = (who: Person) => new Headers({ "x-account": who.id });
const api = (path: string, headers: Record<string, string>, method = "GET") =>
  fetch(new URL(path, baseUrl), {
    method,
    headers: {
      ...headers,
      ...(method === "GET"
        ? {}
        : {
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID(),
          }),
    },
    body: method === "GET" ? undefined : "{}",
  });
const bearer = (who: Person) => ({ Authorization: `Bearer ${who.token}` });
const withToken = async (who: Person) =>
  (await api("/api/v1/me", bearer(who))).status;
const withSession = async (who: Person) =>
  (await api("/api/v1/me", { Cookie: who.cookie })).status;

/** Runs SQL as the runtime role for an account, in a transaction. */
const acting = (who: Person, sql: string, tokenId = "") =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${who.id}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${sql}
COMMIT;`,
  );
const promote = (who: Person, secondFactor = true) =>
  admin(`INSERT INTO app.instance_admin (user_id) VALUES ('${who.id}');
${
  secondFactor
    ? `INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${who.id}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${who.id}';`
    : ""
}`);
const activeManagers = (ws: string) =>
  scalar(
    `SELECT count(*) FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id
      WHERE m.workspace_id = '${ws}' AND u.locked_at IS NULL
        AND app.role_has_permission(m.role_id, 'members.manage')`,
  );

let boss: Person;
let deputy: Person;

beforeAll(() => {
  secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  boss = person("boss");
  deputy = person("deputy");
  promote(boss);
  promote(deputy);
});

afterAll(() => {
  const ids = list(people.map((p) => p.id));
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${ids}) UNION SELECT id::text FROM app.auth_user WHERE id IN (${ids}));
DELETE FROM app.account_event WHERE target_id IN (${ids});
DELETE FROM app.invitation WHERE email LIKE '%-${run}@qatlas-one.test';
${workspaces.length ? `DELETE FROM app.workspace WHERE id IN (${list(workspaces)});` : ""}
DELETE FROM app.auth_user WHERE id IN (${ids}) OR email LIKE '%-${run}@qatlas-one.test';`);
});

describe("locking an account", () => {
  it("ends sessions, tokens and claims, and unlocking brings none of them back", async () => {
    const chief = person("chief");
    const anna = person("anna");
    const ws = workspace("Sperre", [
      [chief, "admin"],
      [anna, "member"],
    ]);
    const place = project(ws.id, [
      [chief, "project_manager"],
      [anna, "project_editor"],
    ]);
    const task = randomUUID();
    admin(`${newTask(task, ws.id, place)}
UPDATE app.task SET assignee_id = '${anna.id}' WHERE id = '${task}';
INSERT INTO app.auth_verification (identifier, value, expires_at) VALUES ('reset-${run}', '${anna.id}', now() + interval '1 hour');`);
    expect(await withSession(anna)).toBe(200);
    expect(
      (await api(`/api/v1/tasks/${task}/claim`, bearer(anna), "POST")).status,
    ).toBe(201);
    const claims = () =>
      scalar(
        `SELECT count(*) FROM app.task_claim WHERE created_by = '${anna.id}'`,
      );
    expect(claims()).toBe("1");
    const changes = () =>
      Number(
        scalar(
          `SELECT count(*) FROM app.change WHERE workspace_id = '${ws.id}' AND object_id = '${task}'`,
        ),
      );
    const before = changes();

    expect(await lockAccount(as(boss), anna.id)).toEqual({ status: "locked" });
    expect(await withSession(anna)).toBe(401);
    expect(await withToken(anna)).toBe(401);
    expect(claims()).toBe("0");
    expect(changes()).toBe(before + 1);
    expect(
      scalar(
        `SELECT (SELECT count(*) FROM app.auth_session WHERE user_id = '${anna.id}') || ' ' ||
                (SELECT count(*) FROM app.auth_verification WHERE value = '${anna.id}')`,
      ),
    ).toBe("0 0");
    // No way in ends in a session or a token.
    const opened = acting(
      anna,
      `SAVEPOINT s;
INSERT INTO app.auth_session (expires_at, token, updated_at, user_id) VALUES (now() + interval '1 hour', 'x-${run}', now(), '${anna.id}');
ROLLBACK TO s;
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${anna.id}', 'neu', 'x-${run}', 'p');`,
    );
    expect(opened.match(/the account is locked or deleted/g)).toHaveLength(2);
    expect(await lockAccount(as(boss), anna.id)).toEqual({
      status: "already_locked",
    });

    expect(await unlockAccount(as(boss), anna.id)).toEqual({
      status: "unlocked",
    });
    expect(await withSession(anna)).toBe(401);
    expect(await withToken(anna)).toBe(401);
    expect(claims()).toBe("0");
    expect(await unlockAccount(as(boss), anna.id)).toEqual({
      status: "not_locked",
    });
    // The person comes back to the work they had.
    expect(
      scalar(`SELECT assignee_id FROM app.task WHERE id = '${task}'`),
    ).toBe(anna.id);
  });

  it("closes an invitation to complete the account", async () => {
    const late = person("late");
    const { token, hash } = createInvitationToken();
    admin(`DELETE FROM app.auth_account WHERE user_id = '${late.id}';
INSERT INTO app.invitation (email, token_hash, expires_at) VALUES ('${late.email}', '${hash}', now() + interval '1 day');`);
    await lockAccount(as(boss), late.id);
    expect((await accept(token)).status).toBe(400);
    expect(
      scalar(
        `SELECT count(*) FROM app.auth_account WHERE user_id = '${late.id}'`,
      ),
    ).toBe("0");
  });
});

const accept = (token: string) =>
  fetch(new URL("/einladung/annehmen", baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: new URL(baseUrl).origin,
      "X-Forwarded-For": clientAddress,
    },
    body: JSON.stringify({
      token,
      password: randomBytes(18).toString("base64url"),
    }),
  });

describe("resetting an account", () => {
  it("takes the password and every session and mails a link", async () => {
    const mail = vi.mocked(sendPasswordResetByAdmin);
    mail.mockClear();
    const paula = person("paula");
    expect(await resetAccountPassword(as(boss), paula.id)).toEqual({
      status: "reset",
      mailed: true,
    });
    expect(mail.mock.calls).toEqual([[paula.email]]);
    expect(await withSession(paula)).toBe(401);
    expect(
      scalar(
        `SELECT password FROM app.auth_account WHERE user_id = '${paula.id}'`,
      ),
    ).toBe("unusable");

    mail.mockResolvedValueOnce(false);
    expect(await resetAccountPassword(as(boss), paula.id)).toEqual({
      status: "reset",
      mailed: false,
    });
    mail.mockClear();
    await lockAccount(as(boss), paula.id);
    expect(await resetAccountPassword(as(boss), paula.id)).toEqual({
      status: "account_locked",
    });
    expect(mail).not.toHaveBeenCalled();
  });

  it("removes the second factor and every session", async () => {
    const otto = person("otto");
    admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${otto.id}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${otto.id}';
INSERT INTO app.auth_session (expires_at, token, updated_at, user_id) VALUES (now() + interval '1 hour', 'otto-${run}', now(), '${otto.id}');`);
    expect(await resetSecondFactor(as(boss), otto.id)).toEqual({
      status: "reset",
    });
    expect(
      scalar(
        `SELECT u.two_factor_enabled || ' ' ||
                (SELECT count(*) FROM app.auth_two_factor WHERE user_id = u.id) || ' ' ||
                (SELECT count(*) FROM app.auth_session WHERE user_id = u.id)
           FROM app.auth_user u WHERE u.id = '${otto.id}'`,
      ),
    ).toBe("false 0 0");
    expect(await resetSecondFactor(as(boss), otto.id)).toEqual({
      status: "no_second_factor",
    });
  });
});

describe("the last active holder", () => {
  it("of the member management of a workspace stays", async () => {
    const solo = person("solo");
    const heir = person("heir");
    const ws = workspace("Allein", [
      [solo, "admin"],
      [heir, "member"],
    ]);
    const refused = {
      status: "last_holder",
      instanceAdmin: false,
      workspaces: [{ ...ws, lastOwner: false }],
      places: [],
    };
    expect(await lockAccount(as(boss), solo.id)).toEqual(refused);
    expect(await deleteAccount(as(boss), solo.id)).toEqual(refused);
    expect(await withToken(solo)).toBe(200);

    admin(
      `UPDATE app.workspace_member SET role_id = ${role("admin")} WHERE workspace_id = '${ws.id}' AND user_id = '${heir.id}';`,
    );
    expect(await lockAccount(as(boss), solo.id)).toEqual({ status: "locked" });
    // The locked account does not make up for the one that would go.
    const member = scalar(`SELECT ${role("member")}`);
    expect(
      await changeMemberRole(as(heir), ws.id, heir.id, member),
    ).toMatchObject({ status: "last_admin" });
    expect(await removeMember(as(heir), ws.id, heir.id)).toMatchObject({
      status: "last_admin",
    });
    expect(await lockAccount(as(boss), heir.id)).toEqual(refused);
    expect(activeManagers(ws.id)).toBe("1");
  });

  it("of the ownership of a workspace stays, whoever else manages the members", async () => {
    const owner = person("owner");
    const second = person("owner2");
    const chief = person("chief3");
    const ws = workspace("Inhaber", [
      [owner, "owner"],
      [second, "owner"],
      [chief, "admin"],
    ]);
    const refused = {
      status: "last_holder",
      instanceAdmin: false,
      workspaces: [{ ...ws, lastOwner: true }],
      places: [],
    };
    expect(await lockAccount(as(boss), second.id)).toEqual({
      status: "locked",
    });
    // The locked one does not make up for the one that would go.
    expect(await lockAccount(as(boss), owner.id)).toEqual(refused);
    expect(await deleteAccount(as(boss), owner.id)).toEqual(refused);
    const admins = scalar(`SELECT ${role("admin")}`);
    expect(
      await changeMemberRole(as(owner), ws.id, owner.id, admins),
    ).toMatchObject({ status: "last_owner" });
    expect(await removeMember(as(owner), ws.id, owner.id)).toMatchObject({
      status: "last_owner",
    });
    // The database keeps them on every other way too.
    for (const statement of [
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.id}' AND user_id = '${owner.id}';`,
      `UPDATE app.workspace_member SET role_id = '${admins}' WHERE workspace_id = '${ws.id}' AND user_id = '${owner.id}';`,
      `DELETE FROM app.auth_user WHERE id = '${owner.id}';`,
    ]) {
      expect(psqlSession("postgres", statement), statement).toContain(
        "the last owner of a workspace stays",
      );
    }
    expect(await unlockAccount(as(boss), second.id)).toEqual({
      status: "unlocked",
    });
    expect(await deleteAccount(as(boss), owner.id)).toEqual({
      status: "deleted",
    });
    expect(await deleteAccount(as(boss), second.id)).toEqual(refused);
  });

  it("of a place stays, and the instance admin learns only how many there are", async () => {
    const chief = person("chief2");
    const lead = person("lead");
    const second = person("second");
    const ws = workspace("Orte", [
      [chief, "admin"],
      [lead, "member"],
      [second, "member"],
    ]);
    const places = [1, 2].map(() =>
      project(ws.id, [[lead, "project_manager"]], `Geheim ${run}`),
    );
    const refused = {
      status: "last_holder",
      instanceAdmin: false,
      workspaces: [],
      places: [{ ...ws, places: 2 }],
    };
    expect(await lockAccount(as(boss), lead.id)).toEqual(refused);
    expect(await deleteAccount(as(boss), lead.id)).toEqual(refused);

    admin(
      places
        .map((id) => joinPlace(ws.id, id, second, "project_manager"))
        .join("\n"),
    );
    expect(await lockAccount(as(boss), lead.id)).toEqual({ status: "locked" });
    for (const statement of [
      `DELETE FROM app.place_member WHERE place_id = '${places[0]}' AND user_id = '${second.id}';`,
      `UPDATE app.place_member SET role_id = ${role("project_editor")} WHERE place_id = '${places[0]}' AND user_id = '${second.id}';`,
      `DELETE FROM app.workspace_member WHERE user_id = '${second.id}';`,
    ]) {
      expect(psqlSession("postgres", statement), statement).toContain(
        "the last manager of a place stays",
      );
    }
    // The locked one may go.
    expect(await deleteAccount(as(boss), lead.id)).toEqual({
      status: "deleted",
    });
  });

  it("of the instance administration stays", () => {
    // Without the others only inside this transaction, so no other instance admin is touched.
    const attempt = (action: string) =>
      psqlSession(
        "postgres",
        `BEGIN;
DELETE FROM app.instance_admin WHERE user_id <> '${boss.id}';
SET LOCAL ROLE buketz_app;
SELECT set_config('buketz.acting_account', '${boss.id}', true) \\g /dev/null
SELECT 'result ' || (app.${action}('${boss.id}') - 'workspaces' - 'places')::text;
ROLLBACK;`,
      );
    for (const action of ["lock_account", "delete_account"]) {
      expect(attempt(action)).toBe(
        'result {"status": "last_holder", "instanceAdmin": true}',
      );
    }
  });

  it.each(["admin", "owner"])(
    "stays when two are locked at the same moment, %s",
    async (key) => {
      const one = person(`eins-${key}`);
      const two = person(`zwei-${key}`);
      const ws = workspace("Zugleich", [
        [one, key],
        [two, key],
      ]);
      const results = await Promise.all([
        lockAccount(as(boss), one.id),
        lockAccount(as(deputy), two.id),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([
        "last_holder",
        "locked",
      ]);
      expect(activeManagers(ws.id)).toBe("1");
    },
  );

  it.each(["admin", "owner"])(
    "stays when one is locked while the other leaves, %s",
    async (key) => {
      const one = person(`drei-${key}`);
      const two = person(`vier-${key}`);
      const ws = workspace("Kreuz", [
        [one, key],
        [two, key],
      ]);
      const [locked, left] = await Promise.all([
        lockAccount(as(boss), one.id),
        removeMember(as(two), ws.id, two.id),
      ]);
      expect([locked.status, left.status]).toSatisfy(
        ([a, b]: string[]) =>
          (a === "locked" && b === `last_${key}`) ||
          (a === "last_holder" && b === "removed"),
      );
      expect(activeManagers(ws.id)).toBe("1");
    },
  );
});

describe("deleting an account", () => {
  it("removes the person and keeps what they wrote", async () => {
    const chief = person("leitung");
    const paul = person("paul");
    const ws = workspace("Grabstein", [
      [chief, "admin"],
      [paul, "member"],
    ]);
    const members: [Person, string][] = [
      [chief, "project_manager"],
      [paul, "project_editor"],
    ];
    const open = project(ws.id, members);
    const archived = project(ws.id, members);
    const field = randomUUID();
    const file = randomUUID();
    const pages = { byAgent: randomUUID(), inPerson: randomUUID() };
    const tasks = {
      active: randomUUID(),
      trashed: randomUUID(),
      archived: randomUUID(),
    };
    const all = Object.values(tasks);
    const token = createInvitationToken();
    // What paul did in person and what his agent did; the database stamps both.
    admin(`${newTask(tasks.active, ws.id, open)}
${newTask(tasks.trashed, ws.id, open)}
${newTask(tasks.archived, ws.id, archived)}
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.id}', 'Person', 'person');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ('${ws.id}', '${open}', '${field}', 'task', 1), ('${ws.id}', '${archived}', '${field}', 'task', 1), ('${ws.id}', '${open}', '${field}', 'project', 2);
UPDATE app.task SET assignee_id = '${paul.id}' WHERE id IN (${list(all)});
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, account_id)
  SELECT '${ws.id}', '${field}', 'person', id, '${paul.id}' FROM app.task WHERE id IN (${list(all)});
INSERT INTO app.field_value (workspace_id, definition_id, type, project_id, account_id) VALUES ('${ws.id}', '${field}', 'person', '${open}', '${paul.id}');
UPDATE app.project SET archived_at = now() WHERE id = '${archived}';
INSERT INTO app.invitation (email, name, token_hash, expires_at, accepted_at) VALUES ('${paul.email}', '${paul.name}', '${token.hash}-alt', now(), now());
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title)
    SELECT p.id::uuid, '${ws.id}', '${open}', 1, 'S'
      FROM unnest(ARRAY[${list(Object.values(pages))}]) p (id)
  RETURNING id, workspace_id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, '' FROM added;
INSERT INTO app.idempotency_key (account_id, key, request_hash, response_status, response_body) VALUES
  ('${paul.id}', 'eigen', 'h', 200, '{"name":"${paul.name}"}'),
  ('${chief.id}', 'fremd', 'h', 200, '{"author":{"type":"agent","tokenName":"${paul.tokenName}","account":{"id":"${paul.id}","name":"${paul.name}"}}}');
INSERT INTO app.watch (account_id, task_id, state) VALUES ('${chief.id}', '${tasks.active}', 'watching');
BEGIN;
SELECT set_config('buketz.acting_account', '${paul.id}', true) \\g /dev/null
INSERT INTO app.task_comment (task_id, workspace_id, body) VALUES ('${tasks.active}', '${ws.id}', 'in Person');
UPDATE app.page SET deleted_at = now() WHERE id = '${pages.inPerson}';
SELECT set_config('buketz.acting_token', '${paul.tokenId}', true) \\g /dev/null
INSERT INTO app.task_comment (task_id, workspace_id, body) VALUES ('${tasks.active}', '${ws.id}', 'als Agent');
INSERT INTO app.task_history (task_id, workspace_id, field) VALUES ('${tasks.active}', '${ws.id}', 'title');
INSERT INTO app.file (id, workspace_id, project_id, name) VALUES ('${file}', '${ws.id}', '${open}', 'A.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${file}', '${ws.id}', 1, 'A.txt', 'application/octet-stream', 0, repeat('0', 64), '${createStorageKey()}');
INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id) VALUES ('${tasks.active}', '${ws.id}', '${open}', '${file}');
UPDATE app.task SET description = 'neu' WHERE id = '${tasks.active}';
UPDATE app.task SET deleted_at = now() WHERE id = '${tasks.trashed}';
UPDATE app.page SET deleted_at = now() WHERE id = '${pages.byAgent}';
COMMIT;`);
    // The worker tells of what the agent did, and copies the name of the token.
    const told = async () =>
      scalar(
        `SELECT token_name FROM app.notification WHERE account_id = '${chief.id}' AND task_id = '${tasks.active}'`,
      );
    expect(
      await waitFor(told, (name) => name === paul.tokenName, 30_000, 200),
    ).toBe(paul.tokenName);
    // Every table that still names the person.
    const naming = () =>
      scalar(
        `SELECT COALESCE(string_agg(t.table_name::text, ',' ORDER BY t.table_name::text), '')
           FROM information_schema.tables t
          -- CASE keeps the lookup away from the tables of other schemas.
          WHERE CASE WHEN t.table_schema = 'app' AND t.table_type = 'BASE TABLE'
                THEN query_to_xml(format('SELECT 1 AS hit FROM app.%I x WHERE x::text LIKE %L LIMIT 1',
                                         t.table_name, '%paul-${run}%'), false, true, '')::text LIKE '%hit%' END`,
      );
    expect(naming().split(",")).toEqual([
      "agent",
      "api_token",
      "audit_entry",
      "auth_user",
      "idempotency_key",
      "invitation",
      "notification",
      "page",
      "search_entry",
      "search_trash_entry",
      "task",
      "task_attachment",
      "task_comment",
      "task_history",
      "task_version",
      "task_version_actor",
    ]);
    const versions = () =>
      scalar(
        `SELECT string_agg(version::text, ',' ORDER BY id) FROM app.task_comment WHERE task_id = '${tasks.active}'`,
      );
    const comments = versions();
    const last = scalar(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.id}'`,
    );

    expect(await deleteAccount(as(boss), paul.id)).toEqual({
      status: "deleted",
    });

    expect(naming()).toBe("");
    expect(await told()).toBe("Gelöschtes Token");
    expect(
      scalar(
        `SELECT name || '|' || email || '|' || (locked_at IS NOT NULL) || '|' || (deleted_at IS NOT NULL)
           FROM app.auth_user WHERE id = '${paul.id}'`,
      ),
    ).toBe(`Gelöschtes Konto|deleted:${paul.id}|true|true`);
    expect(await withToken(paul)).toBe(401);
    expect(await withSession(paul)).toBe(401);
    expect(
      JSON.parse(
        scalar(
          `SELECT response_body FROM app.idempotency_key WHERE account_id = '${chief.id}' AND key = 'fremd'`,
        ),
      ).author,
    ).toEqual({
      type: "agent",
      tokenName: "Gelöschtes Token",
      account: { id: paul.id, name: "Gelöschtes Konto" },
    });

    // Nothing points to the person any more, and each loss has its entry.
    expect(
      scalar(
        `SELECT (SELECT count(*) FROM app.task WHERE assignee_id = '${paul.id}') || ' ' ||
                (SELECT count(*) FROM app.field_value WHERE account_id = '${paul.id}') || ' ' ||
                (SELECT count(*) FROM app.workspace_member WHERE user_id = '${paul.id}') || ' ' ||
                (SELECT count(*) FROM app.place_member WHERE user_id = '${paul.id}')`,
      ),
    ).toBe("0 0 0 0");
    for (const id of all) {
      expect(
        scalar(
          `SELECT string_agg(field, ',' ORDER BY field) FROM app.task_history
            WHERE task_id = '${id}' AND old_value = to_jsonb('${paul.id}'::text)
              AND new_value IS NULL AND created_by = '${boss.id}'`,
        ),
      ).toBe(`assignee,customFields.${field}`);
    }
    expect(
      scalar(
        `SELECT string_agg(DISTINCT object_type || ' ' || object_id, ',') FROM app.change
          WHERE workspace_id = '${ws.id}' AND seq > ${last} AND kind = 'upsert'
            AND object_type IN ('task', 'project')`,
      ).split(","),
    ).toEqual(
      expect.arrayContaining([
        `task ${tasks.active}`,
        `task ${tasks.archived}`,
        `project ${open}`,
      ]),
    );
    expect(
      scalar(
        `SELECT count(*) FROM app.change WHERE workspace_id = '${ws.id}' AND seq > ${last} AND object_id = '${tasks.trashed}'`,
      ),
    ).toBe("0");

    // The pages of others show a deleted account, and still what an agent did.
    expect(versions()).toBe(comments);
    const read = async (
      part: string,
      who: "author" | "actor" | "attachedBy",
    ) => {
      const response = await api(
        `/api/v1/tasks/${tasks.active}/${part}`,
        bearer(chief),
      );
      expect(response.status, part).toBe(200);
      const { data } = (await response.json()) as {
        data: Record<
          string,
          { type: string; tokenName: string | null; account: { id: string } }
        >[];
      };
      return data
        .map((entry) => entry[who])
        .filter((actor) => actor?.account?.id === paul.id);
    };
    const agent = {
      type: "agent",
      tokenName: "Gelöschtes Token",
      account: { id: paul.id, name: "Gelöschtes Konto" },
    };
    const inPerson = { ...agent, type: "account", tokenName: null };
    const authors = await read("comments", "author");
    expect(authors).toHaveLength(2);
    expect(authors).toEqual(expect.arrayContaining([agent, inPerson]));
    expect(await read("history", "actor")).toContainEqual(agent);
    expect(await read("attachments", "attachedBy")).toEqual([agent]);
    expect(await read("versions", "author")).toContainEqual(agent);
    const trash = await api(
      `/api/v1/projects/${open}/trash/pages?fields=id,deletedBy`,
      bearer(chief),
    );
    expect(trash.status).toBe(200);
    const { data: trashed } = await trash.json();
    expect(trashed).toHaveLength(2);
    expect(trashed).toEqual(
      expect.arrayContaining([
        { id: pages.byAgent, deletedBy: agent },
        { id: pages.inPerson, deletedBy: inPerson },
      ]),
    );

    // For good.
    for (const action of [
      deleteAccount,
      lockAccount,
      unlockAccount,
      resetAccountPassword,
      resetSecondFactor,
    ]) {
      expect(await action(as(boss), paul.id)).toEqual({ status: "not_found" });
    }
    expect(psqlSession("postgres", join(ws.id, paul, "member"))).toContain(
      "the account is locked or deleted",
    );
  });

  it("frees the address for a new account", async () => {
    const old = person("wieder");
    expect(await deleteAccount(as(boss), old.id)).toEqual({
      status: "deleted",
    });
    const { token, hash } = createInvitationToken();
    admin(
      `INSERT INTO app.invitation (email, token_hash, expires_at) VALUES ('${old.email}', '${hash}', now() + interval '1 day');`,
    );
    expect((await accept(token)).status).toBe(200);
    expect(
      scalar(
        `SELECT count(*) || ' ' || bool_and(id <> '${old.id}') FROM app.auth_user WHERE email = '${old.email}'`,
      ),
    ).toBe("1 true");
    expect(
      scalar(
        `SELECT deleted_at IS NOT NULL FROM app.auth_user WHERE id = '${old.id}'`,
      ),
    ).toBe("t");
  });
});

describe("the administration of accounts", () => {
  it("lists accounts with search, status, workspaces and pages", async () => {
    const [a, b, c] = ["liste-a", "liste-b", "liste-c"].map(person) as [
      Person,
      Person,
      Person,
    ];
    const ws = workspace("Liste", [
      [a, "admin"],
      [b, "member"],
    ]);
    admin(
      `UPDATE app.auth_user SET last_sign_in_at = '2026-01-02T03:04:05Z' WHERE id = '${a.id}';`,
    );
    await lockAccount(as(boss), b.id);
    await deleteAccount(as(boss), c.id);
    const get = async (input: Partial<Parameters<typeof listAccounts>[1]>) => {
      const result = await listAccounts(as(boss), {
        search: run,
        limit: 50,
        after: null,
        ...input,
      });
      if (result.status !== "ok") throw new Error(result.status);
      return result;
    };

    const found = await get({ search: ` LISTE-A-${run}` });
    expect(found).toMatchObject({
      next: null,
      items: [
        {
          id: a.id,
          name: a.name,
          email: a.email,
          status: "active",
          instanceAdmin: false,
          secondFactor: false,
          workspaces: [ws],
        },
      ],
    });
    // Independent of the sessions, which may all have ended.
    expect(new Date(found.items[0]!.lastSignInAt!).toISOString()).toBe(
      "2026-01-02T03:04:05.000Z",
    );
    expect((await get({ status: "locked" })).items).toContainEqual(
      expect.objectContaining({ id: b.id, status: "locked", workspaces: [ws] }),
    );
    expect((await get({})).items.map(({ id }) => id)).not.toContain(c.id);
    expect((await get({ search: "liste-c-" + run })).items).toEqual([]);
    const gone = await get({ search: "gelöschtes", status: "deleted" });
    expect(gone.items.length).toBeGreaterThan(0);
    for (const { status, email } of gone.items) {
      expect([status, email]).toEqual(["deleted", null]);
    }
    expect((await get({ search: boss.email })).items[0]).toMatchObject({
      instanceAdmin: true,
      secondFactor: true,
    });

    const whole = (await get({})).items.map(({ id }) => id);
    const paged: string[] = [];
    let after: Parameters<typeof listAccounts>[1]["after"] = null;
    do {
      const page = await get({ limit: 2, after });
      paged.push(...page.items.map(({ id }) => id));
      after = page.next;
    } while (after);
    expect(paged).toEqual(whole);
  });

  it("refuses to lock or delete the account one acts with", async () => {
    const own = { status: "own_account" };
    expect(await lockAccount(as(boss), boss.id)).toEqual(own);
    expect(await deleteAccount(as(boss), boss.id.toUpperCase())).toEqual(own);
    expect(
      await listAccountEvents(as(boss), { limit: 1, before: null }),
    ).toMatchObject({ status: "ok", timeZone: "Europe/Berlin" });
  });

  it("is closed to everybody else", async () => {
    const target = person("ziel");
    const weak = person("ohnefaktor");
    const owner = person("wsadmin");
    promote(weak, false);
    workspace("Fremd", [
      [owner, "admin"],
      [target, "member"],
    ]);
    const calls = [
      `app.lock_account('${target.id}')`,
      `app.unlock_account('${target.id}')`,
      `app.reset_account_password('${target.id}', 'x')`,
      `app.reset_account_second_factor('${target.id}')`,
      `app.delete_account('${target.id}')`,
    ];
    for (const [who, tokenId] of [
      [owner, ""],
      [weak, ""],
      [target, ""],
      [boss, boss.tokenId],
    ] as const) {
      for (const call of calls) {
        expect(
          acting(who, `SELECT ${call};`, tokenId),
          `${who.name} ${call}`,
        ).toContain("only an instance admin manages accounts");
      }
      expect(
        acting(
          who,
          `SELECT count(*) || ' ' || cardinality(app.workspaces_of_account('${target.id}')) FROM app.account_event;`,
          tokenId,
        ),
      ).toBe("0 0");
    }
    expect(await withToken(target)).toBe(200);

    const agent = as(boss);
    agent.set("authorization", `Bearer ${boss.token}`);
    expect(await lockAccount(agent, target.id)).toEqual({
      status: "token_not_allowed",
    });
    expect(await listAccounts(agent, { limit: 10, after: null })).toEqual({
      status: "token_not_allowed",
    });
    expect(await listAccountEvents(agent, { limit: 10, before: null })).toEqual(
      { status: "token_not_allowed" },
    );
    expect(await listAccountEventPeople(agent)).toEqual({
      status: "token_not_allowed",
    });
    for (const who of [owner, weak, target]) {
      expect(await listAccountEventPeople(as(who)), who.name).toEqual({
        status: "ok",
        items: [],
      });
    }
  });

  it("logs every action for good, without the name of a deleted account", async () => {
    const nora = person("nora");
    await lockAccount(as(boss), nora.id);
    await unlockAccount(as(deputy), nora.id);
    await resetAccountPassword(as(boss), nora.id);
    // Refusals do nothing and leave nothing.
    await unlockAccount(as(boss), nora.id);
    const events = async () => {
      const found = [];
      let before: string | null = null;
      do {
        const page = await listAccountEvents(as(boss), { limit: 5, before });
        if (page.status !== "ok") throw new Error(page.status);
        found.push(...page.items.filter((e) => e.target?.id === nora.id));
        before = page.next;
      } while (before);
      return found.map((e) => [e.action, e.actor?.name, e.target?.name]);
    };
    expect(await events()).toEqual([
      ["password_reset", boss.name, nora.name],
      ["unlocked", deputy.name, nora.name],
      ["locked", boss.name, nora.name],
    ]);
    await deleteAccount(as(boss), nora.id);
    const gone = "Gelöschtes Konto";
    expect(await events()).toEqual([
      ["deleted", boss.name, gone],
      ["password_reset", boss.name, gone],
      ["unlocked", deputy.name, gone],
      ["locked", boss.name, gone],
    ]);

    for (const [statement, relation] of [
      [
        `INSERT INTO app.account_event (actor_id, target_id, action) VALUES ('${boss.id}', '${nora.id}', 'locked');`,
        "account_event",
      ],
      ["UPDATE app.account_event SET action = 'locked';", "account_event"],
      ["DELETE FROM app.account_event;", "account_event"],
      // Nor does anything get around the functions that write the log.
      [
        `UPDATE app.auth_user SET locked_at = NULL WHERE id = '${nora.id}';`,
        "auth_user",
      ],
      [`DELETE FROM app.auth_user WHERE id = '${nora.id}';`, "auth_user"],
    ] as const) {
      expect(acting(boss, statement), statement).toContain(
        `permission denied for table ${relation}`,
      );
    }
  });
});

describe("workspaces and guests in the lists of the instance", () => {
  const listed = async (who: Person, id: string) => {
    const result = await listAllWorkspaces(as(who));
    if (result.status !== "ok") throw new Error(result.status);
    return result.workspaces.find((it) => it.id === id)!;
  };
  const accounts = async (
    input: Partial<Parameters<typeof listAccounts>[1]>,
  ) => {
    const result = await listAccounts(as(boss), {
      limit: 50,
      after: null,
      ...input,
    });
    if (result.status !== "ok") throw new Error(result.status);
    return result;
  };
  const found = async (input: Partial<Parameters<typeof listAccounts>[1]>) =>
    (await accounts(input)).items.map(({ id }) => id).sort();
  const sorted = (...who: Person[]) => who.map(({ id }) => id).sort();

  it("count every membership and tell the storage that the owner sees", async () => {
    const [owner, member, guest, locked, gone] = [
      "zahl-owner",
      "zahl-member",
      "zahl-guest",
      "zahl-locked",
      "zahl-gone",
    ].map(person) as [Person, Person, Person, Person, Person];
    const ws = workspace("Zahl", [
      [owner, "owner"],
      [member, "member"],
      [guest, "guest"],
      [locked, "member"],
      [gone, "member"],
    ]);
    // The usage of a workspace is read with a second factor alone.
    admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${owner.id}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${owner.id}';`);
    const place = project(ws.id, [], `Geheimort ${run}`);
    const file = randomUUID();
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, project_id, name, version) VALUES ('${file}', '${ws.id}', '${place}', 'Datei.bin', 1);
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scanned_at)
  VALUES ('${file}', '${ws.id}', 1, 'Datei.bin', 'application/octet-stream', 1234, repeat('0', 64), '${createStorageKey()}', 'clean', now());
COMMIT;
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${randomUUID()}', '${ws.id}', 'Geheimgruppe ${run}');
INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id)
  VALUES ('geheim-${run}@qatlas-one.test', 'geheim-${run}', now() + interval '1 day', '${ws.id}', ${role("member")});`);
    // Nothing is calculated for a workspace that somebody holds, and what the worker did before is taken back.
    const holding = databaseSession();
    const lock = `hashtextextended('workspace-usage:${ws.id}', 0)`;
    try {
      await holding.run(`SELECT pg_advisory_lock(${lock});
DELETE FROM app.workspace_usage WHERE workspace_id = '${ws.id}';`);
      expect((await listed(boss, ws.id)).bytes).toBeNull();
      const out = await holding.run(
        `SELECT app.refresh_workspace_usage('${ws.id}');`,
      );
      expect(out).not.toContain("ERROR");
    } finally {
      await holding.end();
    }

    await lockAccount(as(boss), locked.id);
    expect((await listed(boss, ws.id)).members).toBe(5);
    await deleteAccount(as(boss), gone.id);

    const row = await listed(boss, ws.id);
    expect(row).toEqual({
      id: ws.id,
      name: ws.name,
      owners: [{ name: owner.name, email: owner.email }],
      members: 4,
      bytes: 1234,
      deletion: null,
    });
    expect(
      acting(
        owner,
        `SELECT app.read_workspace_usage('${ws.id}') -> 'storage' ->> 'totalBytes';`,
      ),
    ).toBe("1234");
    expect(
      acting(
        boss,
        `SELECT w ->> 'bytes' FROM jsonb_array_elements(app.read_instance_overview() -> 'storage' -> 'workspaces') w WHERE w ->> 'id' = '${ws.id}';`,
      ),
    ).toBe("1234");

    const text = JSON.stringify([row, await accounts({ search: ws.name })]);
    expect(text).not.toMatch(/Geheim|geheim|Datei/);
    expect(text).not.toContain(place);
  });

  it("filter guests and search by the name of a workspace, page by page", async () => {
    const [only, mixed, locked, member] = [
      "gast-only",
      "gast-mixed",
      "gast-locked",
      "gast-member",
    ].map(person) as [Person, Person, Person, Person];
    const one = workspace("Nordlicht", [
      [only, "guest"],
      [mixed, "guest"],
      [locked, "guest"],
      [member, "member"],
    ]);
    const two = workspace("Suedwind", [
      [only, "guest"],
      [mixed, "member"],
    ]);
    await lockAccount(as(boss), locked.id);

    expect(await found({ search: ` ${one.name.toUpperCase()} ` })).toEqual(
      sorted(only, mixed, locked, member),
    );
    expect(await found({ search: two.name })).toEqual(sorted(only, mixed));
    expect(await found({ search: one.name, guests: true })).toEqual(
      sorted(only, locked),
    );
    expect(
      await found({ search: one.name, guests: true, status: "locked" }),
    ).toEqual(sorted(locked));
    expect(await found({ search: one.name, status: "active" })).toEqual(
      sorted(only, mixed, member),
    );

    const whole = (await accounts({ search: one.name, guests: true })).items;
    const first = await accounts({ search: one.name, guests: true, limit: 1 });
    const second = await accounts({
      search: one.name,
      guests: true,
      limit: 1,
      after: first.next,
    });
    expect([...first.items, ...second.items]).toEqual(whole);
    expect(second.next).toBeNull();
  });

  it("are closed to members, strangers, other workspaces and tokens", async () => {
    const [owner, member, stranger, other, weak] = [
      "liste-owner",
      "liste-member",
      "liste-stranger",
      "liste-other",
      "liste-weak",
    ].map(person) as [Person, Person, Person, Person, Person];
    promote(weak, false);
    const ws = workspace("Verschlossen", [
      [owner, "owner"],
      [member, "guest"],
    ]);
    workspace("Daneben", [[other, "owner"]]);
    const reads = `SELECT (SELECT count(*) FROM app.read_workspace_totals()) || ' ' ||
  (SELECT count(*) FROM app.guest_accounts()) || ' ' || cardinality(app.workspaces_of_account('${member.id}'));`;
    for (const [who, tokenId] of [
      [owner, ""],
      [member, ""],
      [stranger, ""],
      [other, ""],
      [weak, ""],
      [boss, boss.tokenId],
    ] as const) {
      expect(acting(who, reads, tokenId), who.name).toBe("0 0 0");
    }
    expect(acting(boss, reads)).toMatch(/^[1-9]\d* [1-9]\d* 1$/);

    const agent = as(boss);
    agent.set("authorization", `Bearer ${boss.token}`);
    expect(await listAllWorkspaces(agent)).toEqual({
      status: "token_not_allowed",
    });
    expect(
      await listAccounts(agent, {
        search: ws.name,
        guests: true,
        limit: 10,
        after: null,
      }),
    ).toEqual({ status: "token_not_allowed" });

    for (const path of [
      "/admin",
      "/admin/speicher",
      `/admin/konten?suche=${run}`,
    ]) {
      for (const who of [owner, member, stranger, other]) {
        expect(
          (await api(path, { Cookie: who.cookie })).status,
          `${who.name} ${path}`,
        ).toBe(404);
      }
      expect((await api(path, bearer(boss))).url).not.toContain("/admin");
    }
  });
});

describe("new entries of the log of the instance", () => {
  const events = async (
    input: Partial<Parameters<typeof listAccountEvents>[1]> = {},
    who = boss,
  ) => {
    const page = await listAccountEvents(as(who), {
      limit: 100,
      before: null,
      ...input,
    });
    if (page.status !== "ok") throw new Error(page.status);
    return page;
  };

  it("tells of a new workspace once, with its first owner, and of a refused one not", async () => {
    const owner = person("erstbesitzer");
    const name = `Neuraum ${run}`;
    expect(
      await createWorkspace(as(boss), {
        name,
        ownerEmail: `niemand-${run}@qatlas-one.test`,
      }),
    ).toEqual({ status: "unknown_account" });
    expect(await events({ search: name })).toMatchObject({ total: 0 });

    const made = await createWorkspace(as(boss), {
      name,
      ownerEmail: owner.email,
    });
    if (made.status !== "created") throw new Error(made.status);
    workspaces.push(made.id);
    expect((await events({ search: name })).items).toMatchObject([
      {
        action: "workspace_created",
        actor: { id: boss.id },
        target: { id: owner.id, name: owner.name },
        workspace: { id: made.id, name },
      },
    ]);
  });

  it("tells of an invitation without keeping the address", async () => {
    vi.stubEnv("PUBLIC_URL", baseUrl);
    vi.stubEnv("BETTER_AUTH_SECRET", secret);
    const email = `gast-${run}@qatlas-one.test`;
    const stays = `bleibt-${run}@qatlas-one.test`;
    let link = "";
    const deliver = async (mail: { text: string }) => {
      link = mail.text.match(/https?:\/\/\S+/)![0];
    };
    const failing = async () => {
      throw new Error("no mail");
    };

    expect(await createInvitation(as(boss), { email }, failing)).toEqual({
      status: "mail_failed",
    });
    expect(await events({ search: email })).toMatchObject({ total: 0 });
    await createInvitation(as(boss), { email: stays }, deliver);
    await createInvitation(as(boss), { email }, deliver);
    expect((await events({ search: email })).items).toMatchObject([
      {
        action: "account_invited",
        actor: { id: boss.id },
        target: { id: null, name: email },
      },
    ]);

    const accepted = await fetch(new URL("/einladung/annehmen", baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: new URL(baseUrl).origin,
        "X-Forwarded-For": clientAddress,
      },
      body: JSON.stringify({
        token: link.split("/").pop(),
        password: randomBytes(18).toString("base64url"),
      }),
    });
    expect(accepted.ok).toBe(true);
    const id = scalar(
      `SELECT id FROM app.auth_user WHERE email = '${email}'`,
    ) as string;
    expect((await events({ person: id })).items).toMatchObject([
      { action: "account_invited", target: { id } },
    ]);
    expect(await events({ person: [id, randomUUID()] })).toMatchObject({
      total: 1,
    });
    const named = await listAccountEventPeople(as(boss));
    expect(named.status === "ok" && named.items).toEqual(
      expect.arrayContaining([
        { id, name: expect.any(String) },
        { id: boss.id, name: boss.name },
      ]),
    );

    await deleteAccount(as(boss), id);
    expect(await events({ search: email })).toMatchObject({ total: 0 });
    expect(
      (await events({ person: id, actions: ["account_invited"] })).items,
    ).toMatchObject([{ target: { id, name: "Gelöschtes Konto" } }]);

    const invitationId = scalar(
      `SELECT id FROM app.invitation WHERE email = '${stays}'`,
    );
    admin(`DELETE FROM app.invitation WHERE id = '${invitationId}';`);
    expect(
      scalar(
        `SELECT target_id IS NULL FROM app.account_event WHERE invitation_id = '${invitationId}'`,
      ),
    ).toBe("t");
    const gone = (await events({ actions: ["account_invited"] })).items;
    expect(gone.map(({ target }) => target)).toContainEqual({
      id: null,
      name: null,
    });
    expect(
      scalar(
        "SELECT string_agg(to_jsonb(e)::text, '') FROM app.account_event e",
      ),
    ).not.toContain(`${run}@qatlas-one.test`);
    admin(
      `DELETE FROM app.account_event WHERE invitation_id = '${invitationId}' OR target_id = '${id}';
DELETE FROM app.auth_user WHERE id = '${id}';`,
    );
  });

  it("tells once that an account set up its second factor", async () => {
    const who = person("faktor");
    const on = `UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${who.id}';`;
    admin(`${on}\n${on}`);
    expect((await events({ person: who.id })).items).toMatchObject([
      {
        action: "second_factor_enabled",
        actor: { id: who.id },
        target: { id: who.id },
      },
    ]);
  });

  it("searches and filters, page by page", async () => {
    const who = person("gesucht");
    await lockAccount(as(boss), who.id);
    await unlockAccount(as(boss), who.id);
    const actions = async (input: Parameters<typeof events>[0]) =>
      (await events(input)).items.map(({ action }) => action);
    expect(await actions({ search: who.email.toUpperCase() })).toEqual([
      "unlocked",
      "locked",
    ]);
    expect(await actions({ person: who.id, search: "entsperrt" })).toEqual([
      "unlocked",
    ]);
    expect(await actions({ person: who.id, groups: ["accounts"] })).toEqual([
      "unlocked",
      "locked",
    ]);
    expect(await actions({ person: who.id, groups: ["workspaces"] })).toEqual(
      [],
    );
    expect(
      await actions({ person: who.id, actions: ["locked"], action: "deleted" }),
    ).toEqual(["locked"]);
    expect(await actions({ person: who.id, to: "2000-01-01" })).toEqual([]);

    const first = await events({ person: who.id, limit: 1 });
    expect(first).toMatchObject({ total: 2, items: [{ action: "unlocked" }] });
    expect(
      await events({ person: who.id, limit: 1, before: first.next }),
    ).toMatchObject({ total: 2, next: null, items: [{ action: "locked" }] });
  });

  it("gives nothing to members, strangers and tokens", async () => {
    const chief = person("chefin");
    const member = person("mitglied");
    const stranger = person("fremd");
    const elsewhere = person("anderswo");
    workspace("Still", [
      [chief, "owner"],
      [member, "member"],
    ]);
    workspace("Anderswo", [[elsewhere, "member"]]);
    for (const [who, tokenId] of [
      [chief, ""],
      [member, ""],
      [stranger, ""],
      [elsewhere, ""],
      [boss, boss.tokenId],
    ] as const) {
      if (!tokenId) {
        expect(await events({}, who)).toMatchObject({ total: 0, items: [] });
      }
      expect(
        acting(who, "SELECT count(*) FROM app.account_event;", tokenId),
      ).toBe("0");
      expect(
        acting(
          who,
          `SELECT app.record_account_invited('${who.email}');`,
          tokenId,
        ),
      ).toContain("only an instance admin invites accounts");
      expect(acting(who, "SELECT app.record_version('x');", tokenId)).toContain(
        "only the worker does this",
      );
    }
  });

  it("tells of another version once, also when two workers start together", async () => {
    const version = `test-${run}`;
    const count = () =>
      scalar(
        `SELECT count(*) FROM app.account_event WHERE details ->> 'after' = '${version}'`,
      );
    vi.stubEnv("APP_VERSION", version);
    try {
      let second: Promise<void> | undefined;
      await withTransaction(async (client) => {
        await client.query("SELECT app.record_version($1)", [version]);
        second = recordVersion();
        await waitFor(
          async () =>
            scalar(
              "SELECT count(*) FROM pg_stat_activity WHERE wait_event = 'advisory' AND query LIKE '%record_version%'",
            ),
          (waiting) => waiting !== "0",
          20_000,
          200,
        );
      });
      await second;
      await recordVersion();
      expect(count()).toBe("1");
      expect((await events({ groups: ["operation"] })).items[0]).toMatchObject({
        action: "version_changed",
        actor: null,
        details: { secret: false, after: version },
      });
    } finally {
      vi.unstubAllEnvs();
      admin(
        `DELETE FROM app.account_event WHERE details ->> 'after' = '${version}';`,
      );
    }
  });
});

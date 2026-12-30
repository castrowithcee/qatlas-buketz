import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  countUnreadNotifications,
  listNotifications,
  markNotificationUnread,
  removeNotification,
  restoreNotification,
} from "@/lib/notifications";
import { psql, psqlSession } from "./stack";

// Marking as unread, removing and restoring, as the runtime role through psql-db.ts. Everything is
// created and removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const ids = { ada: randomUUID(), ben: randomUUID() };
const ws = randomUUID();
const project = randomUUID();
const task = randomUUID();
const ada: Actor = { accountId: ids.ada };
const ben: Actor = { accountId: ids.ben };
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");

/** A notification about the task, as the worker writes it. */
function tell(read = false) {
  const id = randomUUID();
  admin(
    `INSERT INTO app.notification (id, account_id, event, events, task_id, read_at)
     VALUES ('${id}', '${ids.ada}', 'status', '{status}', '${task}', ${read ? "now()" : "NULL"});`,
  );
  return id;
}
const row = (id: string) =>
  sql(
    `SELECT in_app, read_at IS NULL FROM app.notification WHERE id = '${id}'`,
  );
const listed = async (actor: Actor) =>
  (await listNotifications(actor, { limit: 100, after: null })).items.map(
    ({ id }) => id,
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const names = Object.entries(ids);
  admin(
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map(([n, id]) => `('${id}', 'Konto ${n}', '${n}-bearbeiten-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Bearbeiten ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map(([, id]) => `('${ws}', '${id}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'P');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${names.map(([, id]) => `('${project}', '${ws}', 'project', '${id}', ${role("project_editor")})`).join(",")};
BEGIN;
WITH placed AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${ws}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws}', 'Dach', (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND name = 'Offen') FROM placed;
COMMIT;`,
  );
});

beforeEach(() => {
  admin(`DELETE FROM app.notification WHERE account_id = '${ids.ada}';`);
});

afterAll(() => {
  admin(`DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN ('${ids.ada}', '${ids.ben}');`);
});

it("marks as unread, but keeps it read beside a newer unread one", async () => {
  const old = tell(true);
  expect(await markNotificationUnread(ada, old)).toBe(true);
  expect(row(old)).toBe("t|t");
  admin(`UPDATE app.notification SET read_at = now() WHERE id = '${old}';`);
  const newer = tell();
  expect(await markNotificationUnread(ada, old)).toBe(false);
  expect(row(old)).toBe("t|f");
  expect(row(newer)).toBe("t|t");
});

it("removes from the list and the number, and restores", async () => {
  const id = tell();
  expect(await removeNotification(ada, id)).toBe(true);
  expect(row(id)).toBe("f|f");
  expect(await listed(ada)).toEqual([]);
  expect(await countUnreadNotifications(ada)).toBe(0);
  // Nothing is sent for what is removed, also when a message was given up.
  admin(`SELECT app.give_up_push('${id}', '${randomUUID()}', false);`);
  expect(row(id)).toBe("f|f");

  expect(await restoreNotification(ada, id, true)).toBe(true);
  expect(row(id)).toBe("t|t");
  expect(await listed(ada)).toEqual([id]);

  await removeNotification(ada, id);
  const newer = tell();
  expect(await restoreNotification(ada, id, true)).toBe(false);
  expect(row(id)).toBe("t|f");
  expect((await listed(ada)).sort()).toEqual([id, newer].sort());
});

it("lets no other account change them", async () => {
  const id = tell(true);
  expect(await markNotificationUnread(ben, id)).toBeNull();
  expect(await removeNotification(ben, id)).toBe(false);
  expect(await restoreNotification(ben, id, true)).toBeNull();
  expect(row(id)).toBe("t|f");
});

it("does not let its account change them without seeing the task", async () => {
  const id = tell(true);
  admin(
    `DELETE FROM app.place_member WHERE place_id = '${project}' AND user_id = '${ids.ada}';`,
  );
  expect(await markNotificationUnread(ada, id)).toBeNull();
  expect(await removeNotification(ada, id)).toBe(false);
  expect(row(id)).toBe("t|f");
});

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  deleteWorkspace,
  restoreWorkspace,
  type DeleteWorkspaceResult,
  type RestoreWorkspaceResult,
} from "@/lib/workspaces";
import {
  admin,
  as,
  ids,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { compose } from "./stack";

// What the tests of a deleted workspace share: the workspace of persoenlicher-bereich-daten.ts with a second
// owner, and beside it one of the same people that nothing may happen to. Whoever uses this mocks
// "@/lib/db", "@/lib/auth/access" and "@/lib/auth/confirm-code" as workspace-loeschen.test.ts does.

/** The workspace beside it, of owner and member. */
export const near = {
  id: randomUUID(),
  project: randomUUID(),
  task: randomUUID(),
};
export const stranger = { id: randomUUID(), token: createApiTokenValue() };
/** What the mocked check takes for right. */
export const CODE = "123456";
export const cookies = {} as Record<Name, string>;

const nameOf = (id: string) =>
  sql(`SELECT name FROM app.workspace WHERE id = '${id}'`);

export const remove = (
  who: Name = "owner",
  {
    id = ws.own,
    name = nameOf(id),
    code = CODE,
    headers = as(who),
  }: { id?: string; name?: string; code?: string; headers?: Headers } = {},
): Promise<DeleteWorkspaceResult> =>
  deleteWorkspace(headers, id, { name, code });
export const bringBack = (
  who: Name = "colleague",
  id = ws.own,
  headers = as(who),
): Promise<RestoreWorkspaceResult> => restoreWorkspace(headers, id);

/** Deletes it for the time of the work. */
export async function whileDeleted<T>(work: () => Promise<T>): Promise<T> {
  expect(await remove()).toEqual({ status: "deleted" });
  try {
    return await work();
  } finally {
    expect(await bringBack()).toEqual({ status: "restored" });
  }
}

export const tokenActor = (n: Name): Actor => ({
  accountId: ids[n],
  tokenId: sql(`SELECT id FROM app.api_token WHERE user_id = '${ids[n]}'`),
});

export function setUpDeletion(): void {
  setUp();
  const inPerson = ["owner", "colleague", "outsider"] as const;
  const list = inPerson.map((n) => `'${ids[n]}'`).join(",");
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const rows = (Object.keys(ids) as Name[]).map((who) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(value)
      .digest("base64");
    cookies[who] =
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[who]}')`;
  });
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${inPerson.map((n) => `('s', 'b', '${ids[n]}', true)`).join(",")};
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${list});
UPDATE app.workspace_member SET role_id = ${role("owner")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.colleague}';
INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${stranger.id}', 'Fremd', '${stranger.id}@qatlas-one.test', true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${stranger.id}', 'fremd', '${stranger.token.hash}', '${stranger.token.displayPrefix}');
INSERT INTO app.workspace (id, name) VALUES ('${near.id}', 'Nebenan ${near.id}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${near.id}', '${ids.owner}', ${role("owner")}), ('${near.id}', '${ids.member}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${near.project}', '${near.id}', 'Nebenprojekt');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${near.project}', '${near.id}', 'project', '${ids.member}', ${role("project_editor")});
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ('${near.task}', '${near.project}', '${near.id}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${near.id}', 'Nebenaufgabe',
         (SELECT id FROM app.task_status WHERE workspace_id = '${near.id}' AND category = 'open' LIMIT 1) FROM assigned;
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${rows.join(",")};`);
}

export function tearDownDeletion(): void {
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id = '${stranger.id}');
DELETE FROM app.account_event WHERE workspace_id IN ('${ws.own}', '${ws.other}', '${near.id}');
DELETE FROM app.account_event WHERE target_id = '${ids.outsider}';
DELETE FROM app.workspace WHERE id = '${near.id}';
DELETE FROM app.auth_user WHERE id = '${stranger.id}';`);
  tearDown();
}

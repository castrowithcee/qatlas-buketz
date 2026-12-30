import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { databaseSession, isWaiting, psql, psqlSession } from "./stack";

// A workspace is deleted while its audit log is counted, checked or cleaned up. All of it is called with SQL here, so
// that both overlap for sure. A deletion locks the workspace, then its notifications, entries and alerts.
const owner = randomUUID();
const workspaces: string[] = [];

function admin(sql: string): string {
  const out = psqlSession("postgres", sql);
  expect(out).not.toContain("ERROR");
  return out;
}

beforeAll(() => {
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled)
  VALUES ('${owner}', 'Sperrfolge', '${owner}@qatlas-one.test', true, true);
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${owner}', true);`);
});
afterAll(() => {
  admin(`DELETE FROM app.workspace WHERE id IN (${workspaces.map((id) => `'${id}'`).join(",")});
DELETE FROM app.auth_user WHERE id = '${owner}';`);
});

/** A workspace with an alert that its owner was told of, and an entry that is still to be counted in it. */
function fixture(monthsAgo = 0) {
  const workspace = randomUUID();
  const account = randomUUID();
  workspaces.push(workspace);
  // The worker of the stack must not count them, so their jobs go in the same transaction.
  const entry = (minutesAgo: number) => {
    const line = randomUUID();
    admin(`BEGIN;
WITH entry AS (
  INSERT INTO app.audit_entry (line_id, line_key, starts_line, workspace_id, action, actor, account_id, channel,
                               object_kind, is_final, objects, at)
  VALUES ('${line}', '${line}', true, '${workspace}', 'deleted', 'person', '${account}', 'app', 'task', false, 1,
          now() - interval '${monthsAgo} months ${minutesAgo} minutes')
  RETURNING id, workspace_id)
INSERT INTO app.audit_item (entry_id, workspace_id, object_id, title, title_id, contents)
  SELECT e.id, e.workspace_id, gen_random_uuid(), 'Inhalt', gen_random_uuid(), 100 FROM entry e;
DELETE FROM app.job j USING app.audit_entry e
 WHERE e.line_id = '${line}' AND j.type = 'audit_log.count' AND j.payload ->> 'entryId' = e.id::text;
COMMIT;`);
    return psql(
      "postgres",
      `SELECT id FROM app.audit_entry WHERE line_id = '${line}'`,
    );
  };
  admin(`INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Sperrfolge');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${workspace}', '${owner}', id FROM app.role WHERE workspace_id IS NULL AND key = 'owner';`);
  admin(`SELECT app.count_audit_entry(${entry(1)});`);
  const alert = psql(
    "postgres",
    `SELECT id FROM app.audit_alert WHERE workspace_id = '${workspace}' AND told_contents = 100`,
  );
  expect(alert).not.toBe("");
  return { workspace, alert, open: entry(0) };
}
type Fixture = ReturnType<typeof fixture>;

const left = (workspace: string) =>
  psql(
    "postgres",
    `SELECT (SELECT count(*) FROM app.workspace WHERE id = '${workspace}')
          + (SELECT count(*) FROM app.audit_entry WHERE workspace_id = '${workspace}')
          + (SELECT count(*) FROM app.audit_item WHERE workspace_id = '${workspace}')
          + (SELECT count(*) FROM app.audit_alert WHERE workspace_id = '${workspace}')
          + (SELECT count(*) FROM app.notification WHERE workspace_id = '${workspace}')`,
  );

const count = ({ open }: Fixture) => `SELECT app.count_audit_entry(${open})`;
const check = ({ workspace, alert }: Fixture) =>
  `SELECT set_config('buketz.acting_account', '${owner}', true);
SELECT app.check_audit_alert('${workspace}', '${alert}', 100)`;
const purge = () => "SELECT app.purge_audit_log(500)";

it.each([
  ["counted", count],
  ["checked", check],
])(
  "deletes a workspace whose audit log is about to be %s",
  async (_, change) => {
    const its = fixture();
    const deletion = databaseSession();
    const other = databaseSession();
    try {
      await deletion.run(
        `BEGIN; SELECT 1 FROM app.workspace WHERE id = '${its.workspace}' FOR UPDATE;
DELETE FROM app.notification WHERE workspace_id = '${its.workspace}';`,
      );
      const marker = randomUUID();
      const changed = other.run(
        `BEGIN; ${change(its)} /* ${marker} */; COMMIT;`,
      );
      expect(await isWaiting(marker)).toBe("1");
      const deleted = await deletion.run(
        `DELETE FROM app.workspace WHERE id = '${its.workspace}'; COMMIT;`,
      );
      expect(deleted).not.toContain("ERROR");
      expect(await changed).not.toContain("ERROR");
    } finally {
      await Promise.all([deletion.end(), other.end()]);
    }
    expect(left(its.workspace)).toBe("0");
  },
);

it("leaves the audit log of a workspace that is being deleted to that", async () => {
  const { workspace } = fixture(30);
  const deletion = databaseSession();
  const worker = databaseSession();
  try {
    await deletion.run(
      `BEGIN; SELECT 1 FROM app.workspace WHERE id = '${workspace}' FOR UPDATE;
DELETE FROM app.notification WHERE workspace_id = '${workspace}';`,
    );
    expect(await worker.run(`BEGIN; ${purge()};`)).not.toContain("ERROR");
    const deleted = await deletion.run(
      `DELETE FROM app.workspace WHERE id = '${workspace}'; COMMIT;`,
    );
    expect(deleted).not.toContain("ERROR");
    expect(await worker.run("COMMIT;")).not.toContain("ERROR");
  } finally {
    await Promise.all([deletion.end(), worker.end()]);
  }
  expect(left(workspace)).toBe("0");
});

it.each([
  ["counted", count, 0],
  ["checked", check, 0],
  ["cleaned up", purge, 30],
])(
  "waits with the deletion while the audit log is being %s",
  async (_, change, monthsAgo) => {
    const its = fixture(monthsAgo);
    const deletion = databaseSession();
    const other = databaseSession();
    try {
      expect(await other.run(`BEGIN; ${change(its)};`)).not.toContain("ERROR");
      const marker = randomUUID();
      const deleted = deletion.run(
        `DELETE FROM app.workspace WHERE id = '${its.workspace}' /* ${marker} */;`,
      );
      expect(await isWaiting(marker)).toBe("1");
      expect(await other.run("COMMIT;")).not.toContain("ERROR");
      expect(await deleted).not.toContain("ERROR");
    } finally {
      await Promise.all([deletion.end(), other.end()]);
    }
    expect(left(its.workspace)).toBe("0");
  },
);

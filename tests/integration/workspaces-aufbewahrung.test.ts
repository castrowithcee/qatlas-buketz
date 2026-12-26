import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { changeInstanceSetting } from "@/lib/instance-settings";
import { listTrashedPages } from "@/lib/pages";
import { listTrashedTasks } from "@/lib/tasks";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  changeWorkspaceTrash,
  getWorkspaceTrash,
} from "@/lib/workspaces/trash";
import { psql, psqlSession, waitFor } from "./stack";

vi.mock("@/lib/db", () => import("./psql-db"));

// How long the trash keeps something, per workspace and up to the limit of the instance. The tests
// build on each other. The limit counts for the whole stack: it never goes below 200 days, so
// workspaces of others, which keep 30, notice nothing, and it is put back at the end.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspaces a, b and c
  "admin", // of a
  "noTotp", // admin of a without a second factor
  "member", // of a
  "guest", // of a
  "outsider", // admin of another workspace
  "instance", // instance admin without a membership
  "instanceNoTotp",
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const as = (name: Name): Actor => ({ accountId: ids[name] });
const token = { id: randomUUID(), ...createApiTokenValue() }; // of the owner
const ws = {
  a: randomUUID(),
  b: randomUUID(),
  c: randomUUID(),
  other: randomUUID(),
};
const projects = { a: randomUUID(), b: randomUUID(), c: randomUUID() };
type Place = keyof typeof projects;
const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const LIMIT = "trash.max_days";
let limitBefore = "";

const ago = (days: number) => `now() - interval '${days} days'`;
/** Tasks and pages in the trash, called after their age in days. A second one of the same age is below the first. */
const trashed = (at: Place, tasks: number[], pages: number[]) =>
  [
    ...tasks.map((days, index) => {
      const id = randomUUID();
      return `INSERT INTO app.task (id, workspace_id, title, status_id, deleted_at)
  SELECT '${id}', '${ws[at]}', 'task ${days}${tasks.indexOf(days) < index ? " below" : ""}', id, ${ago(days)}
    FROM app.task_status WHERE workspace_id = '${ws[at]}' AND name = 'Offen';
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${projects[at]}', '${ws[at]}');`;
    }),
    ...pages.map(
      (
        days,
        index,
      ) => `WITH added AS (INSERT INTO app.page (workspace_id, place_id, position, title, type_id, deleted_at)
  SELECT workspace_id, '${projects[at]}', ${index + 1}, 'page ${days}${pages.indexOf(days) < index ? " below" : ""}', id, ${ago(days)}
    FROM app.page_type WHERE workspace_id = '${ws[at]}' LIMIT 1 RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;`,
    ),
    `UPDATE app.task c SET deleted_with = r.id FROM app.task r
  WHERE c.workspace_id = '${ws[at]}' AND r.workspace_id = c.workspace_id AND c.title = r.title || ' below';
UPDATE app.page c SET deleted_with = r.id, parent_id = r.id FROM app.page r
  WHERE c.workspace_id = '${ws[at]}' AND r.workspace_id = c.workspace_id AND c.title = r.title || ' below';`,
  ].join("\n");

/** What of the workspace is still in the database, whether its time is over or not. */
const stored = (at: Place) =>
  psql(
    "postgres",
    `SELECT string_agg(title, ',' ORDER BY title) FROM (
       SELECT title FROM app.task WHERE workspace_id = '${ws[at]}'
       UNION ALL SELECT title FROM app.page WHERE workspace_id = '${ws[at]}') e`,
  );
/** What the trash of the project shows. */
async function shown(at: Place) {
  const part = { limit: 100, after: null };
  const tasks = await listTrashedTasks(as("owner"), projects[at], part);
  const pages = await listTrashedPages(
    as("owner"),
    { kind: "project", id: projects[at] },
    part,
  );
  if (tasks.status !== "ok" || pages.status !== "ok") throw new Error("Denied");
  return [...tasks.items, ...pages.items];
}
const titles = async (at: Place) =>
  (await shown(at)).map(({ title }) => title).sort();

const change = (
  who: Name,
  at: keyof typeof ws,
  days: unknown,
  version: number,
  confirmed: number | null = null,
) => changeWorkspaceTrash(as(who), ws[at], { days, version, confirmed });
const limitVersion = () =>
  psql(
    "postgres",
    `SELECT updated_at FROM app.instance_setting WHERE key = '${LIMIT}'`,
  );
const changeLimit = (
  actor: Actor,
  days: unknown,
  confirmed: number | null = null,
  version = limitVersion(),
) => changeInstanceSetting(actor, LIMIT, days, version, confirmed);

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (at: keyof typeof ws, n: Name, key: string) =>
    `('${ws[at]}', '${ids[n]}', ${role(key)})`;
  const confirmed: Name[] = names.filter((n) => !/NoTotp|noTotp/.test(n));
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-aufbewahrung-${run}@buketz.test', true, ${confirmed.includes(n)})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${confirmed.map((n) => `('s', 'b', '${ids[n]}', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}'), ('${ids.instanceNoTotp}');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${token.id}', '${ids.owner}', 'Agent ${run}', '${token.hash}', '${token.displayPrefix}');
BEGIN;
INSERT INTO app.workspace (id, name) VALUES
  ${Object.entries(ws)
    .map(([name, id]) => `('${id}', 'Aufbewahrung ${name} ${run}')`)
    .join(",")};
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member("a", "owner", "owner"),
    member("b", "owner", "owner"),
    member("c", "owner", "owner"),
    member("a", "admin", "admin"),
    member("a", "noTotp", "admin"),
    member("a", "member", "member"),
    member("a", "guest", "guest"),
    member("other", "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${(["a", "b", "c"] as const).map((at) => `('${projects[at]}', '${ws[at]}', 'P')`).join(",")};
UPDATE app.workspace_setting SET trash_days = 365 WHERE workspace_id = '${ws.a}';
${trashed("a", [5, 100, 100], [5, 100, 100])}
${trashed("b", [5], [5])}
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  limitBefore = psql(
    "postgres",
    `WITH before AS (SELECT value FROM app.instance_setting WHERE key = '${LIMIT}')
     UPDATE app.instance_setting SET value = '365' WHERE key = '${LIMIT}' RETURNING (SELECT value FROM before)`,
  );
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `UPDATE app.instance_setting SET value = '${limitBefore || "365"}' WHERE key = '${LIMIT}';
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("the time a workspace keeps its trash", () => {
  it("is 30 days in a new workspace, and up to the limit of the instance", async () => {
    expect(await getWorkspaceTrash(as("owner"), ws.b)).toEqual({
      status: "ok",
      workspaceName: `Aufbewahrung b ${run}`,
      days: 30,
      effectiveDays: 30,
      maxDays: 365,
      version: 1,
    });
    for (const days of [0, -1, 1.5, "30", null, 36_501]) {
      expect(await change("owner", "b", days, 1)).toEqual({
        status: "invalid",
      });
    }
    for (const days of [366, "unlimited"]) {
      expect(await change("owner", "b", days, 1)).toEqual({
        status: "above_limit",
        maxDays: 365,
      });
    }
  });

  it("is changed only by an admin of the workspace in person with a second factor", async () => {
    for (const [who, status] of [
      ["member", "forbidden"],
      ["guest", "forbidden"],
      ["noTotp", "totp_required"],
      ["outsider", "not_found"],
      ["instance", "not_found"],
    ] as const) {
      expect(await change(who, "a", 1, 2, 99), who).toEqual({ status });
      expect(await getWorkspaceTrash(as(who), ws.a), who).toEqual({ status });
    }
    expect(
      await changeWorkspaceTrash(
        { accountId: ids.owner, tokenId: token.id },
        ws.a,
        { days: 1, version: 2, confirmed: 99 },
      ),
    ).toEqual({ status: "forbidden" });

    // The database refuses the detour, and what it tells about others.
    const out = psqlSession(
      "buketz_app",
      `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.admin}', true) \\g /dev/null
SAVEPOINT s;
UPDATE workspace_setting SET trash_days = 1;
ROLLBACK TO s;
SELECT app.unconfirmed_trash_loss(NULL, NULL, '1', true, NULL);
ROLLBACK TO s;
SELECT app.change_trash_days('${ws.b}', 1, 1, 99);
ROLLBACK TO s;
SELECT set_config('buketz.acting_account', '${ids.noTotp}', true) \\g /dev/null
\\echo without second factor
SELECT app.change_trash_days('${ws.a}', 1, 2, 99);
ROLLBACK TO s;
\\echo rest
SELECT count(*), max(trash_days) FROM workspace_setting;
ROLLBACK;`,
    );
    expect(out).toContain("permission denied for table workspace_setting");
    expect(out).toContain(
      "permission denied for function unconfirmed_trash_loss",
    );
    expect(out).toContain("only an admin of the workspace");
    expect(
      out.slice(out.indexOf("without second factor"), out.indexOf("rest\n")),
    ).toContain("only an admin of the workspace");
    expect(out.split("\n").at(-1)).toBe("1|365");
  });

  it("gets shorter only when exactly the loss was confirmed", async () => {
    // Whatever went along with another deletion counts as well.
    expect(await change("admin", "a", 90, 2)).toEqual({
      status: "confirmation_required",
      entries: 4,
    });
    const out = psqlSession("postgres", trashed("a", [], [120]));
    expect(out).not.toContain("ERROR");
    expect(await change("admin", "a", 90, 2, 4)).toEqual({
      status: "confirmation_required",
      entries: 5,
    });
    // A number that is too high is not the one that goes either.
    expect(await change("admin", "a", 90, 2, 6)).toEqual({
      status: "confirmation_required",
      entries: 5,
    });
    // Nothing would go, but the time is shorter.
    expect(await change("admin", "a", 364, 2)).toEqual({
      status: "confirmation_required",
      entries: 0,
    });
    expect(await getWorkspaceTrash(as("admin"), ws.a)).toMatchObject({
      days: 365,
      version: 2,
    });
    expect(await titles("a")).toHaveLength(7);

    expect(await change("admin", "a", 90, 1, 5)).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    expect(await change("admin", "a", 90, 2, 5)).toEqual({ status: "changed" });
    const left = await shown("a");
    expect(left.map(({ title }) => title)).toEqual(["task 5", "page 5"]);
    for (const { deletedAt, restorableUntil } of left) {
      expect(Date.parse(restorableUntil!) - Date.parse(deletedAt!)).toBe(
        90 * 24 * 3600 * 1000,
      );
    }
    expect(await titles("b")).toEqual(["page 5", "task 5"]);
  });

  it("saves what has expired but is not deleted yet when it gets longer", () => {
    // In one transaction that the worker never sees.
    const visible = `SET LOCAL ROLE buketz_app;
SELECT count(*) FROM app.task WHERE workspace_id = '${ws.b}';
SELECT count(*) FROM app.page WHERE workspace_id = '${ws.b}';
RESET ROLE;`;
    const out = psqlSession(
      "postgres",
      `BEGIN;
${trashed("b", [40], [40])}
${visible}
\\echo limit that cannot be read
UPDATE app.instance_setting SET value = '0' WHERE key = '${LIMIT}';
${visible}
\\echo no limit stored
DELETE FROM app.instance_setting WHERE key = '${LIMIT}';
${visible}
INSERT INTO app.instance_setting (key, value) VALUES ('${LIMIT}', '365');
\\echo longer
SET LOCAL ROLE buketz_app;
SELECT set_config('buketz.acting_account', '${ids.owner}', true) \\g /dev/null
SELECT app.change_trash_days('${ws.b}', 41, 1, NULL) ->> 'status';
SELECT set_config('buketz.acting_account', '', true) \\g /dev/null
${visible}
ROLLBACK;`,
    );
    expect(out.split("\n")).toEqual([
      "1",
      "1",
      "limit that cannot be read",
      "0",
      "0",
      "no limit stored",
      "0",
      "0",
      "longer",
      "changed",
      "0",
      "0",
    ]);
  });
});

describe("the limit of the instance", () => {
  it("is changed only by an instance admin in person with a second factor", async () => {
    for (const actor of [
      as("owner"),
      as("instanceNoTotp"),
      { accountId: ids.instance, tokenId: randomUUID() },
    ]) {
      // Without the code of the error, which psql-db.ts does not know, it is not "forbidden" here.
      await expect(changeLimit(actor, "unlimited", 99)).rejects.toThrow(
        "only an instance admin",
      );
    }
    for (const days of [0, 1.5, "365", null, 36_501]) {
      expect(await changeLimit(as("instance"), days, 99, "")).toMatchObject({
        status: "invalid",
      });
    }
  });

  it("allows to keep without an end, and the worker deletes by the time of each workspace", async () => {
    expect(await changeLimit(as("instance"), "unlimited")).toEqual({
      status: "changed",
    });
    expect(await change("owner", "c", "unlimited", 1)).toEqual({
      status: "changed",
    });
    expect(await change("owner", "b", 300, 1)).toEqual({ status: "changed" });
    const out = psqlSession(
      "postgres",
      `${trashed("b", [250], [])}
${trashed("c", [5, 5000], [5000])}
INSERT INTO app.job (type) VALUES ('tasks.purge'), ('pages.purge');`,
    );
    expect(out).not.toContain("ERROR");
    expect(
      await waitFor(
        async () => stored("a"),
        (left) => left === "page 5,task 5",
        30_000,
        500,
      ),
    ).toBe("page 5,task 5");
    expect(stored("b")).toBe("page 5,task 250,task 5");
    expect(stored("c")).toBe("page 5000,task 5,task 5000");
    expect(
      (await shown("c")).map(({ restorableUntil }) => restorableUntil),
    ).toEqual([null, null, null]);
  });

  it("counts for every workspace above it, once the loss was confirmed", async () => {
    const version = limitVersion();
    // One of b, two of c.
    for (const confirmed of [null, 2]) {
      expect(await changeLimit(as("instance"), 200, confirmed)).toEqual({
        status: "confirmation_required",
        entries: 3,
      });
    }
    expect(limitVersion()).toBe(version);
    expect(await titles("c")).toHaveLength(3);

    expect(await changeLimit(as("instance"), 200, 3)).toEqual({
      status: "changed",
    });
    expect(await changeLimit(as("instance"), 365, 3, version)).toEqual({
      status: "conflict",
    });
    expect(await getWorkspaceTrash(as("owner"), ws.c)).toMatchObject({
      days: "unlimited",
      effectiveDays: 200,
      maxDays: 200,
    });
    expect(await getWorkspaceTrash(as("owner"), ws.a)).toMatchObject({
      days: 90,
      effectiveDays: 90,
    });
    expect(await titles("b")).toEqual(["page 5", "task 5"]);
    expect(await titles("c")).toEqual(["task 5"]);
  });
});

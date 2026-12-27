import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listAuditContents, listAuditLines } from "@/lib/audit";
import {
  acting,
  admin,
  call,
  get,
  ids,
  ok,
  refusal,
  setUp,
  sql,
  tearDown,
  ws,
  type Who,
} from "./ort-loeschen-daten";
import { psqlSession } from "./stack";

// How long a workspace keeps its audit log, who decides it, and what the worker deletes then.
vi.mock("@/lib/db", async () => import("./psql-db"));

const path = () => `/workspaces/${ws.own}/audit-log/retention`;
const read = () => get<{ months: number; version: number }>(path(), "owner");
const change = async (who: Who, months: number, confirmed?: number) =>
  call("PATCH", path(), who, {
    months,
    version: (await read()).version,
    confirmed,
  });

/** A line with an entry and two contents for each of the given ages in months, the first one begins it. */
function line(workspace: string, ...ages: number[]): string {
  const id = randomUUID();
  admin(
    ages
      .map(
        (age, n) => `WITH entry AS (
  INSERT INTO app.audit_entry (line_id, line_key, starts_line, workspace_id, action, actor, account_id, channel,
                               object_kind, is_final, objects, at)
  VALUES ('${id}', '${id}', ${n === 0}, '${workspace}', 'deleted', 'person', '${ids.owner}', 'app', 'task', false, 2,
          now() - interval '${age} months')
  RETURNING id, workspace_id)
INSERT INTO app.audit_item (entry_id, workspace_id, object_id, title, title_id)
  SELECT e.id, e.workspace_id, gen_random_uuid(), 'Alt', gen_random_uuid() FROM entry e, generate_series(1, 2);`,
      )
      .join("\n"),
  );
  return id;
}
const rows = (id: string) =>
  sql(
    `SELECT count(DISTINCT e.id), count(i.id), count(DISTINCT e.id) FILTER (WHERE e.starts_line)
       FROM app.audit_entry e LEFT JOIN app.audit_item i ON i.entry_id = e.id WHERE e.line_id = '${id}'`,
  );
/** As the worker, until nothing is left. */
const purge = () => {
  for (let turn = 0; turn < 1000; turn++) {
    const out = psqlSession("buketz_app", "SELECT app.purge_audit_log(3);");
    expect(out).not.toContain("ERROR");
    if (!/^\s*t\s*$/m.test(out)) return;
  }
  throw new Error("The worker does not end");
};

const secure = (...names: (keyof typeof ids)[]) => {
  const accounts = names.map((n) => `'${ids[n]}'`).join(",");
  admin(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${accounts});
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${accounts});`);
};

beforeAll(async () => {
  await setUp();
  secure("admin", "member", "stranger", "outsider");
});
afterAll(tearDown);

describe("the time of the audit log", () => {
  it("is 24 months, and only an owner with a second factor changes it", async () => {
    await refusal(
      await call("PATCH", path(), "owner", { months: 36, version: 1 }),
      403,
      "totp_required",
    );
    secure("owner");
    expect((await read()).months).toBe(24);
    expect(await get(path(), "admin")).toMatchObject({ months: 24 });
    expect(await get(path(), "ownerAgent")).toMatchObject({ months: 24 });
    await refusal(await call("GET", path(), "member"), 403, "forbidden");
    for (const who of ["stranger", "outsider"] as const) {
      await refusal(await call("GET", path(), who), 404, "not_found");
      await refusal(await change(who, 36), 404, "not_found");
    }
    for (const who of ["admin", "member"] as const) {
      await refusal(await change(who, 36), 403, "forbidden");
    }
    await refusal(await change("ownerAgent", 36), 403, "token_not_allowed");
    await refusal(await change("owner", 0), 400, "invalid_request");
    const agent = `user_id = '${ids.owner}'`;
    admin(
      `UPDATE app.api_token SET workspace_ids = '{}', project_ids = '{${randomUUID()}}' WHERE ${agent};`,
    );
    await refusal(await call("GET", path(), "ownerAgent"), 403, "forbidden");
    await refusal(await change("ownerAgent", 36), 403, "token_not_allowed");
    admin(
      `UPDATE app.api_token SET workspace_ids = NULL, project_ids = NULL WHERE ${agent};`,
    );
    // The database refuses as well.
    for (const who of ["admin", "member", "ownerAgent", "outsider"] as const) {
      expect(
        acting(
          who,
          `SELECT app.change_audit_months('${ws.own}', 36, 1, NULL);`,
        ),
        who,
      ).toContain("ERROR");
    }
    expect(
      acting(
        "owner",
        `UPDATE app.workspace_setting SET audit_months = 1 WHERE workspace_id = '${ws.own}';`,
      ),
    ).toContain("ERROR");
    expect((await read()).months).toBe(24);
  });

  it("is shortened only with the number of lines that are lost", async () => {
    line(ws.own, 30);
    line(ws.own, 18);
    line(ws.own, 18, 13);
    line(ws.own, 18, 1);
    line(ws.own, 1);
    const shorter = async (confirmed?: number) => {
      const response = await change("owner", 12, confirmed);
      return refusal(response, 409, "confirmation_required");
    };
    expect(await shorter()).toMatchObject({ lines: 2 });
    expect(await shorter(3)).toMatchObject({ lines: 2 });
    expect((await read()).months).toBe(24);
    await refusal(
      await call("PATCH", path(), "owner", { months: 36, version: 999 }),
      409,
      "version_conflict",
    );
    expect(await ok(await change("owner", 12, 2))).toMatchObject({
      months: 12,
    });
    expect(await ok(await change("owner", 36))).toMatchObject({ months: 36 });
    const { lines } = (await shorter()) as { lines?: number };
    await ok(await change("owner", 12, lines));
  });

  it("tells of its changes in the log, with the value before and after", async () => {
    const page = await listAuditLines({ accountId: ids.admin }, ws.own, {
      actions: ["settings"],
      limit: 10,
      after: null,
    });
    if (page.status !== "ok") throw new Error(page.status);
    // Within ten minutes, so they are one line.
    expect(page.items).toMatchObject([
      { count: 3, place: null, actor: { type: "person" }, channel: "app" },
    ]);
    const contents = await listAuditContents(
      { accountId: ids.admin },
      ws.own,
      page.items[0]!.id,
      { limit: 10, after: null },
    );
    if (contents.status !== "ok") throw new Error(contents.status);
    expect(contents.items.map((it) => [it.before, it.after])).toEqual([
      [{ months: 24 }, { months: 12 }],
      [{ months: 12 }, { months: 36 }],
      [{ months: 36 }, { months: 12 }],
    ]);
    expect(contents.items[0]).toMatchObject({
      kind: "audit_retention",
      hidden: false,
      places: [],
    });
  });
});

describe("the worker", () => {
  it("deletes whole lines that are over, a part at a time and never seen in part", async () => {
    const large = line(ws.own, 20, 19, 18, 17, 16);
    const goesOn = line(ws.own, 20, 2);
    const recent = line(ws.own, 2);
    expect(acting("owner", "SELECT app.purge_audit_log(3);")).toContain(
      "ERROR",
    );
    // In one transaction, so that the worker of the stack does not get in between.
    const step = psqlSession(
      "postgres",
      `BEGIN;
UPDATE app.audit_entry SET starts_line = false, is_expiring = true WHERE line_id = '${large}' AND starts_line;
SELECT app.purge_audit_log(3);
SELECT 'items ' || count(*) FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id WHERE e.line_id = '${large}';
ROLLBACK;`,
    );
    expect(step).toContain("items 7");
    // Between two steps nobody finds it.
    psqlSession(
      "postgres",
      `UPDATE app.audit_entry SET starts_line = false, is_expiring = true WHERE line_id = '${large}' AND starts_line;`,
    );
    expect(
      await listAuditContents({ accountId: ids.owner }, ws.own, large, {
        limit: 10,
        after: null,
      }),
    ).toEqual({ status: "not_found" });
    purge();
    expect(rows(large)).toBe("0|0|0");
    expect(rows(goesOn)).toBe("2|4|1");
    expect(rows(recent)).toBe("1|2|1");
  });

  it("leaves nothing of a workspace that is deleted", () => {
    const begun = line(ws.other, 30, 29);
    admin(`UPDATE app.audit_entry SET starts_line = false, is_expiring = true WHERE line_id = '${begun}' AND starts_line;
UPDATE app.workspace_setting SET audit_months = 6 WHERE workspace_id = '${ws.other}';
DELETE FROM app.workspace WHERE id = '${ws.other}';`);
    expect(
      sql(
        `SELECT count(*) FROM app.audit_entry WHERE workspace_id = '${ws.other}'`,
      ),
    ).toBe("0");
  });
});

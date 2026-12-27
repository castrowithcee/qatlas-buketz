import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getAuditLine, listAuditContents, listAuditLines } from "@/lib/audit";
import {
  changeAuditAlertThreshold,
  checkAuditAlert,
  getAuditAlertThreshold,
  listOpenAuditAlerts,
} from "@/lib/audit/alerts";
import { countAuditEntry } from "@/lib/audit/count";
import {
  countUnreadNotifications,
  getNotification,
  listNotifications,
  markNotificationRead,
  removeNotification,
} from "@/lib/notifications";
import { notificationTarget, notificationText } from "@/lib/notifications/text";
import { workspaceLogPath } from "@/lib/auth/routes";
import {
  acting,
  admin,
  get,
  ids,
  newPlace,
  ok,
  remove,
  role,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./ort-loeschen-daten";
import { killWorker, psqlSession, startWorker, waitFor } from "./stack";

// What the owners of a workspace are told when somebody deletes, moves or exports much in a short time. The worker of the
// stack counts. Most entries of the log are written here, because their times decide.
vi.mock("@/lib/db", async () => import("./psql-db"));

/** Owners are "owner" and "plain". */
const OWNERS = ["owner", "plain"] as const;
const OTHERS = ["admin", "member", "stranger", "outsider"] as const;
const places = { first: "", second: "", personal: "" };
const agents = { one: randomUUID(), other: randomUUID(), owner: randomUUID() };

const actor = (n: Name, tokenId?: string) => ({
  accountId: ids[n],
  ...(tokenId && { tokenId }),
});
const setRole = (n: Name, key: string) =>
  admin(
    `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );

type Entry = {
  who?: Name;
  token?: string;
  action?: string;
  place?: string | null;
  /** Minutes ago. */
  ago?: number;
  line?: string;
  /** What it is about, or how many objects. */
  objects?: string[] | number;
  kind?: string;
  contents?: number;
};
/** Writes an entry of the log as a statement of this actor would, and returns its line. */
function entry({
  who = "manager",
  token,
  action = "deleted",
  place = places.first,
  ago = 0,
  line,
  objects = 1,
  kind = "task",
  contents,
}: Entry): string {
  const its = typeof objects === "number" ? many(objects) : objects;
  const id = line ?? randomUUID();
  admin(`WITH entry AS (
  INSERT INTO app.audit_entry (line_id, line_key, starts_line, workspace_id, action, place_id, actor, account_id, token_id,
                               channel, object_kind, is_final, objects, at)
  VALUES ('${id}', '${id}', ${line === undefined}, '${ws.own}', '${action}', ${place ? `'${place}'` : "NULL"},
          '${token ? "token" : "person"}', '${ids[who]}', ${token ? `'${token}'` : "NULL"}, '${token ? "api" : "app"}',
          '${kind}', false, ${its.length}, now() - interval '1 minute' * ${ago})
  RETURNING id, workspace_id, place_id)
INSERT INTO app.audit_item (entry_id, workspace_id, place_id, object_id, title, title_id, contents)
  SELECT e.id, e.workspace_id, e.place_id, o.id, 'Geheimes', o.id, ${contents ?? "NULL"}
    FROM entry e, unnest('{${its.join(",")}}'::uuid[]) o (id);`);
  return id;
}
const many = (count: number) => Array.from({ length: count }, randomUUID);

/** Waits until the worker has counted everything. */
async function counted() {
  const jobs = (states: string) =>
    sql(
      `SELECT count(*) FROM app.audit_entry e JOIN app.job j ON j.type = 'audit_log.count' AND j.payload ->> 'entryId' = e.id::text
        WHERE e.workspace_id = '${ws.own}' AND j.status IN (${states})`,
    );
  expect(
    await waitFor(
      async () => jobs("'queued', 'running'"),
      (left) => left === "0",
      60_000,
      100,
    ),
  ).toBe("0");
  expect(jobs("'failed'")).toBe("0");
}
const alerts = () =>
  sql(
    `SELECT contents || ' ' || action || CASE WHEN checked_at IS NULL THEN '' ELSE ' checked' END
       FROM app.audit_alert WHERE workspace_id = '${ws.own}' ORDER BY started_at, id`,
  )
    .split("\n")
    .filter(Boolean);
const notices = async (n: Name, tokenId?: string) =>
  (
    await listNotifications(actor(n, tokenId), { limit: 100, after: null })
  ).items.filter(({ event }) => event === "mass_action");
const notice = async (n: Name) => {
  const found = await notices(n);
  expect(found, n).toHaveLength(1);
  return found[0]!;
};
async function open(n: Name = "owner") {
  const found = await listOpenAuditAlerts(actor(n), ws.own);
  if (found.status !== "ok") throw new Error(found.status);
  return found;
}
const lineOf = async (n: Name, line: string) => {
  const found = await getAuditLine(actor(n), ws.own, line);
  if (found.status !== "ok") throw new Error(found.status);
  return found.line;
};
const check = (n: Name, alert: { id: string; contents: number }) =>
  checkAuditAlert(actor(n), ws.own, alert.id, alert.contents);
async function setThreshold(contents: number | null) {
  const now = await getAuditAlertThreshold(actor("owner"), ws.own);
  if (now.status !== "ok") throw new Error(now.status);
  expect(
    await changeAuditAlertThreshold(actor("owner"), ws.own, {
      contents,
      version: now.version,
    }),
  ).toEqual({ status: "changed", contents, version: now.version + 1 });
}

const clean = () =>
  admin(`UPDATE app.workspace_setting SET audit_alert_from = 20 WHERE workspace_id = '${ws.own}';
DELETE FROM app.notification WHERE workspace_id = '${ws.own}';
DELETE FROM app.audit_alert WHERE workspace_id = '${ws.own}';
DELETE FROM app.audit_entry WHERE workspace_id = '${ws.own}';`);

beforeAll(async () => {
  await setUp();
  setRole("plain", "owner");
  // Nobody is refused for want of a second factor alone.
  secure("owner", "plain", "admin", "member", "stranger", "outsider");
  places.first = (await newPlace("project", "Katalog")).id;
  places.second = (await newPlace("project", "Lager")).id;
  places.personal = (await newPlace("project", "Wird persönlich")).id;
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${agents.one}', '${ids.manager}', 'Nachtlauf', '${randomUUID()}', 'x'),
  ('${agents.other}', '${ids.manager}', 'Tagelauf', '${randomUUID()}', 'x'),
  ('${agents.owner}', '${ids.owner}', 'Aufräumer', '${randomUUID()}', 'x');`);
});
beforeEach(clean);
afterAll(tearDown);

describe("counting", () => {
  it("adds up what one actor did in ten minutes, wherever and in however many requests", async () => {
    entry({ objects: 10, ago: 9 });
    entry({ objects: 9, place: places.second });
    await counted();
    expect(alerts()).toEqual([]);
    expect(await notices("owner")).toEqual([]);

    const line = entry({ place: places.second, ago: 1 });
    await counted();
    expect(alerts()).toEqual(["20 deleted"]);
    for (const n of OWNERS) {
      const item = await notice(n);
      expect(item).toMatchObject({
        workspaceId: ws.own,
        readAt: null,
        count: 1,
        actor: {
          type: "account",
          tokenName: null,
          account: { id: ids.manager, name: "Konto manager" },
        },
        alert: {
          action: "deleted",
          contents: 20,
          place: { state: "available", id: places.first, name: "Katalog" },
          morePlaces: 1,
          open: 1,
        },
      });
      expect(notificationText(item)).toMatch(
        /^hat innerhalb von \d+ Minuten 20 Inhalte im Projekt „Katalog“ und an einem weiteren Ort gelöscht\. .*Protokoll einstellen/,
      );
      const { lineId } = item.alert!;
      expect(notificationTarget(item)).toBe(
        `${workspaceLogPath(ws.own)}?vorgang=${lineId}`,
      );
      expect((await lineOf(n, lineId)).count).toBe(10);
      expect((await lineOf(n, line)).alert).toMatchObject({
        id: item.alert!.id,
        contents: 20,
        checkedAt: null,
        checkedBy: null,
      });
    }
  });

  it("begins anew after a pause, and does not add up kinds of actions", async () => {
    entry({ objects: 15, ago: 14 });
    entry({ objects: 15, ago: 3 });
    entry({ objects: 15, ago: 2, action: "moved" });
    entry({ objects: 100, ago: 1, action: "restored" });
    await counted();
    expect(alerts()).toEqual([]);
    entry({ objects: 5, action: "moved" });
    await counted();
    expect(alerts()).toEqual(["20 moved"]);
  });

  it("tells a person and each token apart", async () => {
    entry({ objects: 12, token: agents.one });
    entry({ objects: 12, token: agents.other });
    entry({ objects: 12 });
    await counted();
    expect(alerts()).toEqual([]);
    entry({ objects: 8, token: agents.one });
    await counted();
    expect(alerts()).toEqual(["20 deleted"]);
    expect((await notice("owner")).actor).toEqual({
      type: "agent",
      tokenName: "Nachtlauf",
      account: { id: ids.manager, name: "Konto manager" },
    });
  });

  it("counts a deleted project with what was in it, and an empty one as one", async () => {
    const { id } = await newPlace("project", "Voll");
    admin(`BEGIN;
CREATE TEMP TABLE many AS SELECT gen_random_uuid() AS id FROM generate_series(1, 19);
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT m.id, '${ws.own}', 'Geheimes', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1) FROM many m;
INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT m.id, '${id}', '${ws.own}' FROM many m;
COMMIT;`);
    await ok(await remove("project", id));
    await counted();
    expect(alerts()).toEqual([]);
    const empty = await newPlace("project", "Leer");
    await ok(await remove("project", empty.id));
    await counted();
    expect(alerts()).toEqual(["20 deleted"]);
    expect((await notice("plain")).alert).toMatchObject({
      place: { state: "trashed", name: "Voll" },
      morePlaces: 1,
    });
  });

  it("counts an export with what it held", async () => {
    entry({
      action: "exported",
      kind: "project",
      objects: [places.first],
      contents: 214,
      token: agents.one,
    });
    await counted();
    expect(alerts()).toEqual(["214 exported"]);
  });

  it("counts the same object once in a line", async () => {
    const same = many(19);
    const line = entry({ objects: same, ago: 5 });
    entry({ objects: same, line, ago: 4 });
    await counted();
    expect(alerts()).toEqual([]);
    entry({ line, ago: 3 });
    entry({ objects: same, line, ago: 2 });
    await counted();
    expect(alerts()).toEqual(["20 deleted"]);
  });

  it("leaves out what Buketz itself deletes", async () => {
    admin(`WITH entry AS (
  INSERT INTO app.audit_entry (line_id, line_key, starts_line, workspace_id, action, place_id, actor, channel, reason,
                               object_kind, is_final, objects, at)
  VALUES (gen_random_uuid(), gen_random_uuid(), true, '${ws.own}', 'deleted', '${places.first}', 'system', 'app',
          'trash_expired', 'task', true, 100, now()) RETURNING id, workspace_id, place_id)
INSERT INTO app.audit_item (entry_id, workspace_id, place_id, object_id, title_id)
  SELECT e.id, e.workspace_id, e.place_id, gen_random_uuid(), gen_random_uuid() FROM entry e, generate_series(1, 100);`);
    expect(
      sql(
        `SELECT count(*) FROM app.audit_entry e JOIN app.job j ON j.type = 'audit_log.count' AND j.payload ->> 'entryId' = e.id::text
          WHERE e.workspace_id = '${ws.own}'`,
      ),
    ).toBe("0");
    // Nor when somebody else gives a cause to look.
    entry({ objects: 19 });
    await counted();
    expect(alerts()).toEqual([]);
  });

  it("finds it as well when the worker stood still", async () => {
    await killWorker();
    try {
      for (let ago = 65; ago > 60; ago--) entry({ objects: 5, ago });
      entry({ objects: 19, ago: 40 });
      entry({ objects: 21, ago: 20 });
      expect(alerts()).toEqual([]);
    } finally {
      await startWorker();
    }
    await counted();
    expect(alerts()).toEqual(["25 deleted", "21 deleted"]);
    for (const n of OWNERS) {
      const item = await notice(n);
      expect(item).toMatchObject({
        count: 2,
        alert: { contents: 21, open: 2 },
      });
      expect(notificationText(item)).toContain("Ein früherer Vorgang ist");
    }
  });

  it("tells once when several workers count at the same time", async () => {
    const line = entry({ objects: 10, ago: 2 });
    entry({ objects: 10, line, ago: 1 });
    entry({ objects: 10, place: places.second });
    const entries = sql(
      `SELECT id FROM app.audit_entry WHERE workspace_id = '${ws.own}' AND action = 'deleted'`,
    ).split("\n");
    await Promise.all(
      [...entries, ...entries, ...entries].map((entryId) =>
        countAuditEntry({ entryId }),
      ),
    );
    await counted();
    expect(alerts()).toEqual(["30 deleted"]);
    for (const n of OWNERS) {
      await notice(n);
      expect(await countUnreadNotifications(actor(n))).toBe(1);
    }
  });
});

describe("the notification", () => {
  it("grows while it is unread, and opens again only for a new cause", async () => {
    const line = entry({ objects: 20, ago: 8 });
    await counted();
    const { id } = await notice("owner");
    entry({ objects: 5, line, ago: 6 });
    await counted();
    expect(await notice("owner")).toMatchObject({
      id,
      alert: { contents: 25 },
    });

    expect(await markNotificationRead(actor("owner"), id)).toBe(true);
    entry({ objects: 5, line, ago: 4 });
    await counted();
    expect(await notice("owner")).toMatchObject({
      id,
      readAt: expect.any(String),
      alert: { contents: 30 },
    });
    // Twenty more than when they were told last.
    entry({ objects: 10, line, ago: 2 });
    await counted();
    expect(await notice("owner")).toMatchObject({
      id,
      readAt: null,
      alert: { contents: 40 },
    });
    expect(await notice("plain")).toMatchObject({ alert: { contents: 40 } });

    // Also one that was removed.
    expect(await removeNotification(actor("owner"), id)).toBe(true);
    expect(await notices("owner")).toEqual([]);
    entry({ objects: 20, line });
    await counted();
    expect(await notice("owner")).toMatchObject({ id, readAt: null });
    expect(alerts()).toEqual(["60 deleted"]);
  });

  it("does not come to an owner for what they did, but for what their agent did", async () => {
    entry({ who: "owner", objects: 20 });
    await counted();
    expect(await notices("owner")).toEqual([]);
    expect(await open("owner")).toMatchObject({ alerts: [], total: 0 });
    expect(await notice("plain")).toMatchObject({
      actor: { account: { id: ids.owner } },
    });
    expect(await open("plain")).toMatchObject({ total: 1 });

    clean();
    entry({ who: "owner", token: agents.owner, objects: 20 });
    await counted();
    for (const n of OWNERS) {
      expect(await notice(n)).toMatchObject({
        actor: { type: "agent", tokenName: "Aufräumer" },
      });
      expect(await open(n)).toMatchObject({ total: 1 });
    }
  });

  it("comes to nobody when the only owner did it, and the line is marked", async () => {
    setRole("plain", "member");
    try {
      const line = entry({ who: "owner", objects: 20 });
      await counted();
      expect(
        sql(
          `SELECT count(*) FROM app.notification WHERE workspace_id = '${ws.own}' AND event = 'mass_action'`,
        ),
      ).toBe("0");
      expect((await lineOf("owner", line)).alert).toMatchObject({
        contents: 20,
        checkedAt: null,
      });
    } finally {
      setRole("plain", "owner");
    }
  });

  it("names no place that became personal, only how many there were", async () => {
    entry({ objects: 15, place: places.personal });
    entry({ objects: 5 });
    await counted();
    const area = randomUUID();
    expect(
      psqlSession(
        "postgres",
        `INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${area}', '${ws.own}', '${ids.manager}');
SET session_replication_role = replica;
DELETE FROM app.place_member WHERE place_id = '${places.personal}';
UPDATE app.place SET area_id = '${area}' WHERE id = '${places.personal}';`,
      ),
    ).not.toContain("ERROR");
    const item = await notice("owner");
    expect(item.alert).toMatchObject({
      place: { state: "hidden", id: null, name: null },
      morePlaces: 1,
    });
    expect(notificationText(item)).toContain("20 Inhalte an 2 Orten gelöscht");
    expect(JSON.stringify([item, await open()])).not.toMatch(
      new RegExp(`persönlich|${places.personal}`),
    );
  });

  it("ends with the lines that it is about", async () => {
    entry({ objects: 20 });
    await counted();
    await notice("owner");
    admin(
      `UPDATE app.audit_entry SET at = at - interval '30 months' WHERE workspace_id = '${ws.own}';`,
    );
    for (let turn = 0; turn < 100; turn++) {
      const out = psqlSession("buketz_app", "SELECT app.purge_audit_log(7);");
      expect(out).not.toContain("ERROR");
      if (!/^\s*t\s*$/m.test(out)) break;
    }
    expect(alerts()).toEqual([]);
    expect(await open()).toMatchObject({ alerts: [], total: 0 });
    expect(
      sql(
        `SELECT count(*) FROM app.notification WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe("0");
  });
});

describe("checking an alert", () => {
  it("ends it for all owners, names who did it and when, and leaves the lines", async () => {
    const line = entry({ objects: 20 });
    await counted();
    const before = await lineOf("owner", line);
    const [alert] = (await open()).alerts;
    expect(alert).toMatchObject({
      lineId: line,
      action: "deleted",
      actor: { type: "person", account: { id: ids.manager } },
      contents: 20,
      place: { name: "Katalog" },
      morePlaces: 0,
    });
    const checked = await check("plain", alert!);
    const mark = {
      id: alert!.id,
      contents: 20,
      checkedAt: expect.stringMatching(/Z$/),
      checkedBy: { id: ids.plain, name: "Konto plain", deleted: false },
    };
    expect(checked).toEqual({ status: "checked", alert: mark });
    for (const n of OWNERS) {
      expect(await notices(n)).toEqual([]);
      expect(await open(n)).toMatchObject({ alerts: [], total: 0 });
      expect(await lineOf(n, line)).toEqual({ ...before, alert: mark });
    }
    // Whoever was first stays.
    expect(await check("owner", alert!)).toEqual(checked);
  });

  it("stays open when more came since, and what follows can be the next one", async () => {
    const line = entry({ objects: 20, ago: 8 });
    await counted();
    const [alert] = (await open()).alerts;
    entry({ objects: 4, line, ago: 6 });
    await counted();
    expect(await check("owner", alert!)).toMatchObject({
      status: "changed",
      alert: { contents: 24, checkedAt: null },
    });
    expect(await check("owner", { id: alert!.id, contents: 24 })).toMatchObject(
      { status: "checked" },
    );

    // What was checked does not count again.
    entry({ objects: 19, line, ago: 4 });
    await counted();
    expect(alerts()).toEqual(["24 deleted checked"]);
    expect(await notices("owner")).toEqual([]);
    entry({ line, ago: 2 });
    await counted();
    expect(alerts()).toEqual(["24 deleted checked", "20 deleted"]);
    expect(await notice("owner")).toMatchObject({
      alert: { contents: 20, open: 1 },
    });
    // Of both the one that is open.
    expect((await lineOf("owner", line)).alert).toMatchObject({
      contents: 20,
      checkedAt: null,
    });
  });

  it("leaves the notification of another one of the same actor", async () => {
    entry({ objects: 20, ago: 30 });
    await counted();
    entry({ objects: 21 });
    await counted();
    const [last, first] = (await open()).alerts;
    expect([last, first]).toMatchObject([{ contents: 21 }, { contents: 20 }]);
    await check("owner", last!);
    expect(await notice("plain")).toMatchObject({
      alert: { id: first!.id, open: 1 },
    });
    await check("owner", first!);
    expect(await notices("plain")).toEqual([]);
  });
});

describe("the number from which on it is told", () => {
  it("can be another one or none, and is a line of the log", async () => {
    expect(await getAuditAlertThreshold(actor("owner"), ws.own)).toMatchObject({
      status: "ok",
      contents: 20,
    });
    await setThreshold(50);
    entry({ objects: 49 });
    await counted();
    expect(alerts()).toEqual([]);
    entry({});
    await counted();
    expect(alerts()).toEqual(["50 deleted"]);

    await setThreshold(null);
    entry({ objects: 500, action: "moved" });
    await counted();
    expect(alerts()).toEqual(["50 deleted"]);

    const page = await listAuditLines(actor("admin"), ws.own, {
      actions: ["settings"],
      limit: 1,
      after: null,
    });
    if (page.status !== "ok") throw new Error(page.status);
    expect(page.items).toMatchObject([
      { actor: { account: { id: ids.owner } }, place: null },
    ]);
    const contents = await listAuditContents(
      actor("admin"),
      ws.own,
      page.items[0]!.id,
      { limit: 10, after: null },
    );
    if (contents.status !== "ok") throw new Error(contents.status);
    expect(contents.items.map((it) => [it.kind, it.before, it.after])).toEqual([
      ["audit_alert", { contents: 20 }, { contents: 50 }],
      ["audit_alert", { contents: 50 }, { contents: null }],
    ]);
  });

  it("opens nothing again that was checked, however low it gets", async () => {
    entry({ objects: 30, ago: 5 });
    await counted();
    await check("owner", (await open()).alerts[0]!);
    await setThreshold(2);
    entry({});
    await counted();
    expect(alerts()).toEqual(["30 deleted checked"]);
    expect(await notices("owner")).toEqual([]);
  });

  it("takes whole numbers, and the state that the person saw", async () => {
    for (const contents of [0, -1, 1.5, 10_001, "20", undefined]) {
      expect(
        await changeAuditAlertThreshold(actor("owner"), ws.own, {
          ...{ contents, version: 1 },
        }),
      ).toEqual({ status: "invalid" });
    }
    expect(
      await changeAuditAlertThreshold(actor("owner"), ws.own, {
        ...{ contents: 50, version: 999_999 },
      }),
    ).toMatchObject({
      status: "version_conflict",
      currentVersion: expect.any(Number),
    });
  });
});

describe("nobody but an owner in person", () => {
  const LOG = `/workspaces/${ws.own}/audit-log`;
  type Page = { data: Record<string, unknown>[] };

  it("learns of it or decides about it", async () => {
    const line = entry({ objects: 20 });
    await counted();
    const item = await notice("owner");
    const { id, contents } = item.alert!;
    const refusedTo = {
      admin: "forbidden",
      member: "forbidden",
      stranger: "not_found",
      outsider: "not_found",
    };
    const all = [
      ...OTHERS.map((n) => [actor(n), refusedTo[n]] as const),
      [actor("owner", agents.owner), "forbidden"] as const,
    ];
    for (const [who, status] of all) {
      expect(await listOpenAuditAlerts(who, ws.own)).toEqual({ status });
      expect(await checkAuditAlert(who, ws.own, id, contents)).toEqual({
        status,
      });
      expect(await getAuditAlertThreshold(who, ws.own)).toEqual({ status });
      expect(
        await changeAuditAlertThreshold(who, ws.own, {
          ...{ contents: 50, version: 1 },
        }),
      ).toEqual({ status });
      expect(await getNotification(who, item.id)).toBeNull();
      expect(await markNotificationRead(who, item.id)).toBe(false);
    }
    // An owner reaches it through no other workspace.
    expect(
      await checkAuditAlert(actor("outsider"), ws.other, id, contents),
    ).toEqual({ status: "not_found" });

    // The database refuses as well.
    for (const who of [...OTHERS, "ownerAgent"] as const) {
      for (const call of [
        `app.read_open_audit_alerts('${ws.own}', 10)`,
        `app.check_audit_alert('${ws.own}', '${id}', ${contents})`,
        `app.change_audit_alert('${ws.own}', 50, 1)`,
      ]) {
        expect(acting(who, `SELECT ${call};`), who).toContain(
          "only for an owner",
        );
      }
      expect(
        acting(
          who,
          `SELECT 'line ' || (app.read_audit_line_alerts('${ws.own}', '{${line}}') IS NULL);
SELECT 'open ' || count(*) FROM app.open_alert_series();
SELECT 'sees ' || count(*) FROM app.notification WHERE event = 'mass_action';`,
        ).split("\n"),
        who,
      ).toEqual([
        // The token of an owner reads the log like them, but decides nothing.
        `line ${who !== "ownerAgent"}`,
        ...["open 0", "sees 0"],
      ]);
    }
    for (const who of ["owner", "admin"] as const) {
      for (const statement of [
        "SELECT * FROM app.audit_alert;",
        "SELECT * FROM app.audit_alert_line;",
        "UPDATE app.audit_alert SET checked_at = now();",
        "SELECT app.end_audit_notices('{}');",
      ]) {
        expect(acting(who, statement)).toContain("permission denied");
      }
      expect(acting(who, "SELECT app.count_audit_entry(1);")).toContain(
        "only the worker",
      );
    }
    expect(alerts()).toEqual(["20 deleted"]);
  });

  it("finds a trace of it in the API", async () => {
    const line = entry({ objects: 20 });
    await counted();
    for (const n of [...OWNERS, "ownerAgent"] as const) {
      const { data } = await get<Page>(`${LOG}?fields=id,alert`, n);
      expect(data).toEqual([
        {
          id: line,
          alert: {
            id: expect.any(String),
            ...{ contents: 20, checkedAt: null, checkedBy: null },
          },
        },
      ]);
    }
    for (const who of ["admin", "adminAgent", "ownerAgent"] as const) {
      if (who !== "ownerAgent") {
        const { data } = await get<Page>(LOG, who);
        expect(data, who).toHaveLength(1);
        expect(data[0], who).not.toHaveProperty("alert");
        expect((await get<Page>(`${LOG}?fields=id,alert`, who)).data).toEqual([
          { id: line },
        ]);
      }
      const told = await get<{ data: { event: string }[]; unread: number }>(
        "/notifications",
        who,
      );
      expect(told.data.map(({ event }) => event)).not.toContain("mass_action");
    }
  });

  it("once the right is lost, at once", async () => {
    const line = entry({ objects: 20 });
    await counted();
    const { id } = await notice("plain");
    try {
      setRole("plain", "admin");
      expect(await notices("plain")).toEqual([]);
      expect(await getNotification(actor("plain"), id)).toBeNull();
      expect(await countUnreadNotifications(actor("plain"))).toBe(0);
      expect(await listOpenAuditAlerts(actor("plain"), ws.own)).toEqual({
        status: "forbidden",
      });
      expect(await lineOf("plain", line)).not.toHaveProperty("alert");
      // Nor of what happens from then on.
      entry({ objects: 20, action: "moved" });
      await counted();
      expect(
        sql(
          `SELECT count(*) FROM app.notification WHERE account_id = '${ids.plain}' AND event = 'mass_action'`,
        ),
      ).toBe("1");
    } finally {
      setRole("plain", "owner");
    }
    await notice("plain");
  });

  it("needs the second factor to look into it, but not to hear of it", async () => {
    entry({ objects: 20 });
    await counted();
    const [alert] = (await open()).alerts;
    const secondFactor = (on: boolean) =>
      sql(
        `UPDATE app.auth_user SET two_factor_enabled = ${on} WHERE id = '${ids.plain}'`,
      );
    secondFactor(false);
    try {
      const status = "totp_required";
      expect(await listOpenAuditAlerts(actor("plain"), ws.own)).toEqual({
        status,
      });
      expect(await check("plain", alert!)).toEqual({ status });
      expect(await getAuditAlertThreshold(actor("plain"), ws.own)).toEqual({
        status,
      });
      await notice("plain");
    } finally {
      secondFactor(true);
    }
  });
});

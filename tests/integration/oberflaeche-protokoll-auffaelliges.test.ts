import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeThresholdAction,
  checkAlertAction,
} from "@/app/(app)/workspaces/[id]/protokoll/alert-actions";
import { changeRetentionAction } from "@/app/(app)/workspaces/[id]/protokoll/retention-actions";
import { currentActor } from "@/app/(app)/own-workspaces";
import { workspaceLogPath } from "@/lib/auth/routes";
import {
  acting,
  admin,
  cookies,
  enter,
  ids,
  newPlace,
  role,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./ort-loeschen-daten";
import { baseUrl, waitFor } from "./stack";

// What an owner sees of much that was deleted in a short time on the overview and the audit log, and that nobody else
// does. The worker of the stack counts; the server actions are called directly.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/app/(app)/own-workspaces", () => ({ currentActor: vi.fn() }));

const logPath = workspaceLogPath(ws.own);
const overviewPath = `/workspaces/${ws.own}/einstellungen/uebersicht`;
const CONTENTS = 20;
/** "Auffälligem" stands in the line of a changed setting, which everybody who reads the log sees. */
const MARK = /Auffällig(?!em)/;
const OTHERS: Name[] = ["admin", "member", "plain", "stranger", "outsider"];
let alertId = "";

const page = async (path: string, who: Name) => {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
  return { status: response.status, text: await response.text() };
};
const setting = (column: string) =>
  sql(
    `SELECT COALESCE(${column}::text, 'null') FROM app.workspace_setting WHERE workspace_id = '${ws.own}'`,
  );
const checkedAt = () =>
  sql(
    `SELECT COALESCE(checked_at::text, '') FROM app.audit_alert WHERE id = '${alertId}'`,
  );
const as = (who: Name) =>
  vi.mocked(currentActor).mockResolvedValue({ accountId: ids[who] });
const setRole = (who: Name, key: string) =>
  admin(
    `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids[who]}';`,
  );
function threshold(who: Name, value: string, version: string, id = ws.own) {
  as(who);
  const form = new FormData();
  form.set("choice", value);
  form.set("version", version);
  return changeThresholdAction(id, null, form);
}
const shownVersion = () =>
  `${setting("version")}:${setting("audit_alert_from").replace("null", "unlimited")}`;

beforeAll(async () => {
  await setUp();
  secure("owner", "admin", "member", "plain", "stranger", "outsider");
  // "plain" was an owner once.
  setRole("plain", "owner");
  setRole("plain", "member");
  const { id: project } = await newPlace("project", "Offenes Projekt");
  enter("project", project, "member");
  enter("project", project, "admin", "viewer");
  // Lower than the preset, so that fewer contents are enough.
  admin(
    `UPDATE app.workspace_setting SET audit_alert_from = ${CONTENTS} WHERE workspace_id = '${ws.own}';`,
  );
  const tasks = Array.from({ length: CONTENTS }, () => randomUUID());
  admin(`BEGIN;
WITH placed AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id)
    VALUES ${tasks.map((id) => `('${id}', '${project}', '${ws.own}')`).join(",")} RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', 'Angebot', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1) FROM placed;
COMMIT;`);
  expect(
    acting(
      "member",
      `UPDATE app.task SET deleted_at = clock_timestamp() WHERE id IN (${tasks.map((id) => `'${id}'`).join(",")});`,
    ),
  ).not.toContain("ERROR");
  alertId = await waitFor(
    async () =>
      sql(
        `SELECT id FROM app.audit_alert WHERE workspace_id = '${ws.own}' AND contents = ${CONTENTS}`,
      ),
    (id) => id !== "",
    60_000,
    200,
  );
  expect(alertId).not.toBe("");
});
afterAll(tearDown);

describe("much deleted in a short time", () => {
  it("is shown to an owner on the overview and in the log", async () => {
    for (const path of [logPath, overviewPath]) {
      const { status, text } = await page(path, "owner");
      expect(status, path).toBe(200);
      expect(text, path).toContain("Konto member hat 20 Inhalte gelöscht");
      expect(text, path).toContain("Im Protokoll ansehen");
      expect(text, path).toContain("Geprüft");
    }
    const log = await page(logPath, "owner");
    expect(log.text).toContain(">Auffällig</span>");
    expect(log.text).toContain("Protokoll einstellen");
    // Not above a search or the line that the hint leads to.
    const line = /\?vorgang=([0-9a-f-]+)"/.exec(log.text)![1];
    for (const query of [`?vorgang=${line}`, "?art=deleted"]) {
      const { text } = await page(logPath + query, "owner");
      expect(text, query).toContain(">Auffällig</span>");
      expect(text, query).not.toContain("Im Protokoll ansehen");
    }
  });

  it.each(OTHERS)("is nowhere in a page for %s", async (who) => {
    for (const path of [logPath, overviewPath]) {
      const { text } = await page(path, who);
      expect(text, path).not.toMatch(MARK);
      expect(text, path).not.toContain("Geprüft");
      expect(text, path).not.toContain("Protokoll einstellen");
      expect(text, path).not.toContain(alertId);
    }
  });

  it("is nowhere in a page for the owner of another workspace", async () => {
    const { text } = await page(workspaceLogPath(ws.other), "outsider");
    expect(text).not.toContain(alertId);
    expect(text).not.toContain("Im Protokoll ansehen");
  });

  it.each(OTHERS)("is neither checked nor set by %s", async (who) => {
    as(who);
    expect(await checkAlertAction(ws.own, alertId, CONTENTS)).toBeNull();
    for (const id of [ws.own, randomUUID()]) {
      const answer = await threshold(who, "50", shownVersion(), id);
      expect(answer?.message).toMatch(/Berechtigung|gibt es nicht/);
    }
    expect(checkedAt()).toBe("");
    expect(setting("audit_alert_from")).toBe("20");
  });

  it("is not reached through the own workspace of another owner", async () => {
    as("outsider");
    expect(await checkAlertAction(ws.other, alertId, CONTENTS)).toBeNull();
    expect(checkedAt()).toBe("");
  });

  it("keeps both settings savable, though they share a version", async () => {
    const before = shownVersion();
    const months = `${setting("version")}:${setting("audit_months")}`;
    expect((await threshold("owner", "50", before))?.message).toBe(
      "Gespeichert.",
    );
    as("owner");
    const form = new FormData();
    form.set("choice", "36");
    form.set("version", months);
    expect((await changeRetentionAction(ws.own, null, form))?.message).toBe(
      "Gespeichert.",
    );
    expect(setting("audit_months")).toBe("36");
    // A change of the same setting is still reported.
    expect((await threshold("owner", "100", before))?.message).toContain(
      "inzwischen geändert",
    );
    expect(setting("audit_alert_from")).toBe("50");
    expect(
      (await threshold("owner", "unlimited", shownVersion()))?.message,
    ).toBe("Gespeichert.");
    expect(setting("audit_alert_from")).toBe("null");
  });

  it("is checked by an owner, after what more came was told", async () => {
    as("owner");
    expect(await checkAlertAction(ws.own, alertId, CONTENTS - 1)).toMatchObject(
      { status: "changed", alert: { contents: CONTENTS } },
    );
    expect(checkedAt()).toBe("");
    expect(await checkAlertAction(ws.own, alertId, CONTENTS)).toMatchObject({
      status: "checked",
    });
    const { text } = await page(logPath, "owner");
    expect(text).not.toContain(">Auffällig</span>");
    expect(text).not.toContain("Im Protokoll ansehen");
    const line = sql(
      `SELECT line_id FROM app.audit_alert_line WHERE alert_id = '${alertId}' LIMIT 1`,
    );
    const open = await page(`${logPath}?vorgang=${line}`, "owner");
    expect(open.text).toContain("Geprüft");
    expect(open.text).toContain("Konto owner, ");
  });
});

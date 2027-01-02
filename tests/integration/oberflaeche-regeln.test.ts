import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callWithValues } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { RULE_COLUMNS, ruleValues } from "./rule-samples";

// Who sees the rules of a project in its settings, and whom the server actions of that page obey.
const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "editor", // a second member of the project, without project.manage
  "foreign", // in no workspace
  "elsewhere", // manages a project of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = { own: randomUUID(), other: randomUUID() };
const rule = randomUUID();
const cookies = {} as Record<Name, string>;
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const path = `/workspaces/${ws.own}/projekte/${project.own}/einstellungen/regeln`;
const get = (who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
const sql = (query: string) => psql("postgres", query);

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n} ${run}', '${n}-regeln-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'RG 1 ${run}'), ('${ws.other}', 'RG 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.manager}', ${role("member")}),
  ('${ws.own}', '${ids.editor}', ${role("member")}),
  ('${ws.other}', '${ids.elsewhere}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project.own}', '${ws.own}', 'P ${run}'), ('${project.other}', '${ws.other}', 'Q ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project.own}', '${ws.own}', '${ids.manager}', ${role("project_manager")}),
  ('${project.own}', '${ws.own}', '${ids.editor}', ${role("project_editor")}),
  ('${project.other}', '${ws.other}', '${ids.elsewhere}', ${role("project_manager")});
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS}) VALUES
  ('${rule}', '${ws.own}', '${project.own}', '${ids.manager}', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "notify", accountId: null } })});`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

/** Everything a refused request could have changed. */
const state = () =>
  sql(
    `SELECT string_agg(a::text, ';' ORDER BY id) FROM app.automation a WHERE workspace_id IN ('${ws.own}', '${ws.other}')`,
  );
const act = (action: string, who: Name, values: unknown[]) =>
  // The rules of a base have actions of the same names.
  callWithValues(`einstellungen/regeln/:${action}`, path, cookies[who], values);
const created = {
  trigger: { type: "task.created" },
  action: { type: "notify", accountId: null },
};

describe("the rules in the settings of a project", () => {
  it("shows them to who manages the project alone", async () => {
    const response = await get("manager");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Aufgabe angelegt");
    for (const who of ["editor", "foreign", "elsewhere"] as const) {
      expect(await (await get(who)).text(), who).not.toContain(
        "Aufgabe angelegt",
      );
    }
  });

  it("refuses every action of the others without a change", async () => {
    const before = state();
    for (const who of ["editor", "foreign", "elsewhere"] as const) {
      await act("saveRuleAction", who, [project.own, null, created]);
      await act("saveRuleAction", who, [
        project.own,
        { id: rule, version: 1 },
        created,
      ]);
      await act("setRuleActiveAction", who, [project.own, rule, 1, false]);
      await act("removeRuleAction", who, [project.own, rule, 1]);
      const log = await act("loadRunsAction", who, [
        ws.own,
        project.own,
        rule,
        null,
      ]);
      expect(log, who).not.toContain('"items"');
    }
    expect(state()).toBe(before);
  });

  it("obeys the manager", async () => {
    await act("setRuleActiveAction", "manager", [project.own, rule, 1, false]);
    expect(
      sql(`SELECT pause_reason FROM app.automation WHERE id = '${rule}'`),
    ).toBe("manual");
  });
});

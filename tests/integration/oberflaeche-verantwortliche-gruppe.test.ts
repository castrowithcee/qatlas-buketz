import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { actionId, formOf, invoke, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The forms for the group responsible for a project and for the lead of a group, used the way a
// browser without JavaScript uses them. Everything belongs to this run and is removed with SQL.
const run = randomBytes(4).toString("hex");
const boss = randomUUID(); // admin of the workspace, member of the team
const head = randomUUID(); // member of the team, leads it
const ws = randomUUID();
const team = randomUUID();
let cookie = "";

const sql = (query: string) => psql("postgres", query);
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

async function html(path: string): Promise<string> {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  expect(response.status, path).toBe(200);
  return response.text();
}

/** Submits the form of the page that holds all markers. */
async function send(path: string, markers: string[], entered: Entered = {}) {
  const found = (await html(path))
    .match(/<form[^>]*>[\s\S]*?<\/form>/g)
    ?.find((candidate) => markers.every((m) => candidate.includes(m)));
  expect(found, `form with ${markers.join(", ")}`).toBeDefined();
  const response = await postForm(
    path,
    cookie,
    formOf(found!, markers[0]!),
    entered,
  );
  return {
    location: response.headers.get("location"),
    html: await response.text(),
  };
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const token = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  cookie = `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ('${boss}', 'boss', 'boss-responsible-${run}@qatlas-one.test', true, true),
  ('${head}', 'head', 'head-responsible-${run}@qatlas-one.test', true, false);
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${boss}', true);
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${boss}');
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Leitung ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${boss}', ${role("admin")}), ('${ws}', '${head}', ${role("member")});
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${team}', '${ws}', 'Team ${run}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES
  ('${team}', '${ws}', '${boss}'), ('${team}', '${ws}', '${head}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN ('${boss}', '${head}');`,
  );
});

describe("the responsible group in the pages", () => {
  it("is named on creating, changed in the settings, and its lead is given and ended", async () => {
    const viewer = sql(`SELECT ${role("project_viewer")}`);
    const created = await send(
      `/workspaces/${ws}/projekte`,
      ['name="workspaceId"'],
      { name: `Plan ${run}`, groupId: team, roleId: viewer },
    );
    const project = created.location!.split("/").at(-1)!;
    const responsible = () =>
      sql(
        `SELECT group_id FROM app.place_group WHERE place_id = '${project}' AND responsible`,
      );
    expect(responsible()).toBe(team);

    const settings = `/workspaces/${ws}/projekte/${project}/einstellungen/personen`;
    const form = ['data-setting="responsibleGroupId"'];
    const changed = await send(settings, form, { value: "" });
    expect(changed.html).toContain("Ohne Gruppe verwalten hier nur");
    expect(responsible()).toBe("");
    await send(settings, form, { value: team });
    expect(responsible()).toBe(team);

    const group = `/workspaces/${ws}/gruppen/${team}`;
    const lead = () =>
      sql(
        `SELECT lead FROM app.account_group_member WHERE group_id = '${team}' AND user_id = '${head}'`,
      );
    const action = await actionId(group, cookie, "changeGroupLeadAction");
    const setLead = (value: boolean) =>
      invoke(group, cookie, action, [
        ["workspaceId", ws],
        ["groupId", team],
        ["userId", head],
        ["lead", String(value)],
      ]);
    expect(await setLead(true)).toContain("Leitung gegeben.");
    expect(lead()).toBe("t");
    expect(await html(settings)).toContain("verwaltet deshalb mit");
    expect(await setLead(false)).toContain("Leitung beendet.");
    expect(lead()).toBe("f");
  });
});

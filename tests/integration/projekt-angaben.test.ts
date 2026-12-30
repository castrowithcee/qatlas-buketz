import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Status, lead, period, color, description, links and progress of a project through the API, and
// the end of the lead with the membership. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "editor",
  "viewer",
  "grouped", // a member only through the group
  "plain", // member of the workspace, of no project
  "outsider", // member of another workspace
  "stranger", // account without any membership
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = { main: randomUUID(), second: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

const send = (
  method: "GET" | "PATCH",
  url: string,
  who: Name = "manager",
  body?: object,
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      "Content-Type": "application/json",
      ...(method === "PATCH" ? { "Idempotency-Key": randomUUID() } : {}),
    },
    body: body && JSON.stringify(body),
  });
type Project = {
  version: number;
  name: string;
  statusId: string | null;
  lead: { id: string } | null;
  progress: { done: number; total: number };
};
async function read(id = project.main, who: Name = "manager") {
  const response = await send("GET", `/projects/${id}`, who);
  expect(response.status).toBe(200);
  return (await response.json()) as Project;
}
async function change(body: object, who: Name = "manager") {
  const { version } = await read();
  return send("PATCH", `/projects/${project.main}`, who, { version, ...body });
}
async function changed(body: object) {
  const response = await change(body);
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return answer as Project;
}
async function refusedField(body: object, field: string) {
  const response = await change(body);
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(400);
  expect(answer.error.field).toBe(field);
  return answer.error.message as string;
}
const statusId = (name: string, workspace = ws.own) =>
  psql(
    "postgres",
    `SELECT id FROM app.project_status WHERE workspace_id = '${workspace}' AND name = '${name}'`,
  );
const sql = (statements: string) => {
  const out = psqlSession("postgres", statements);
  expect(out).not.toContain("ERROR");
  return out;
};

const group = randomUUID();
/** The account gets into the main project on its own, through the group, or both. */
const join = {
  own: (n: Name) =>
    `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
  VALUES ('${project.main}', '${ws.own}', '${ids[n]}', ${role("project_editor")}) ON CONFLICT DO NOTHING;`,
  group: () =>
    `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'G') ON CONFLICT DO NOTHING;
INSERT INTO app.account_group_member (group_id, workspace_id, user_id)
  VALUES ('${group}', '${ws.own}', '${ids.grouped}') ON CONFLICT DO NOTHING;
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${project.main}', '${ws.own}', 'project', '${group}', ${role("project_viewer")}) ON CONFLICT (place_id, group_id) DO NOTHING;`,
};
const lead = () =>
  psql(
    "postgres",
    `SELECT coalesce(lead_id::text, '') FROM app.project WHERE id = '${project.main}'`,
  );
const changesOfProject = () =>
  Number(
    psql(
      "postgres",
      `SELECT count(*) FROM app.change WHERE object_type = 'project' AND object_id = '${project.main}' AND kind = 'upsert'`,
    ),
  );

beforeAll(() => {
  sql(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-angaben-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Angaben 1 ${run}'), ('${ws.other}', 'Angaben 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["manager", "editor", "viewer", "grouped", "plain"] as const)
    .map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`)
    .join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project.main}', '${ws.own}', 'Eins'), ('${project.second}', '${ws.own}', 'Zwei');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project.main}', '${ws.own}', '${ids.manager}', ${role("project_manager")}),
  ('${project.main}', '${ws.own}', '${ids.editor}', ${role("project_editor")}),
  ('${project.main}', '${ws.own}', '${ids.viewer}', ${role("project_viewer")}),
  ('${project.second}', '${ws.own}', '${ids.manager}', ${role("project_manager")});
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'angaben ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

describe("the details of a project", () => {
  it("are empty at first, and a client that knows none changes it as before", async () => {
    expect(await read()).toMatchObject({
      statusId: null,
      lead: null,
      startDate: null,
      targetDate: null,
      color: null,
      description: "",
      webLinks: [],
    });
    expect((await changed({ name: "Erstes" })).name).toBe("Erstes");
  });

  it("are changed by the manager alone", async () => {
    const body = { description: "Nein", statusId: statusId("Neu") };
    for (const who of ["editor", "viewer"] as const) {
      const { version } = await read();
      const response = await send("PATCH", `/projects/${project.main}`, who, {
        version,
        ...body,
      });
      expect(response.status, who).toBe(403);
    }
    for (const who of ["plain", "outsider", "stranger"] as const) {
      expect(
        (await send("GET", `/projects/${project.main}`, who)).status,
        who,
      ).toBe(404);
      const response = await send("PATCH", `/projects/${project.main}`, who, {
        version: 1,
        ...body,
      });
      expect(response.status, who).toBe(404);
    }
    const details = {
      statusId: statusId("Im Plan"),
      startDate: "2027-01-01",
      targetDate: "2027-03-31",
      color: "teal",
      description: "# Ziel",
      webLinks: [{ label: "Repo", url: "https://example.com/repo" }],
    };
    expect(await changed({ ...details, leadId: ids.editor })).toMatchObject({
      ...details,
      lead: { id: ids.editor, name: "editor" },
    });
    expect(await read(project.main, "viewer")).toMatchObject(details);
  });

  it("refuse what does not belong to the project or its workspace, without telling whether it exists", async () => {
    const foreign = await refusedField(
      { statusId: statusId("Neu", ws.other) },
      "statusId",
    );
    expect(await refusedField({ statusId: randomUUID() }, "statusId")).toBe(
      foreign,
    );
    const nobody = await refusedField({ leadId: randomUUID() }, "leadId");
    for (const who of ["plain", "outsider", "stranger"] as const) {
      expect(await refusedField({ leadId: ids[who] }, "leadId")).toBe(nobody);
    }
    await refusedField({ targetDate: "2026-12-31" }, "targetDate");
    await refusedField({ startDate: "2027-02-30" }, "startDate");
    await refusedField(
      { webLinks: [{ label: "X", url: "javascript:alert(1)" }] },
      "webLinks",
    );
    for (const statement of [
      `web_links = '[{"label": "X", "url": "ftp://example.com"}]'`,
      `lead_id = '${ids.plain}'`,
      `status_id = '${statusId("Neu", ws.other)}'`,
    ]) {
      expect(
        psqlSession(
          "postgres",
          `UPDATE app.project SET ${statement} WHERE id = '${project.main}';`,
        ),
        statement,
      ).toContain("ERROR");
    }
  });

  it("keep a deactivated status, which nobody chooses anew", async () => {
    const id = statusId("Gefährdet");
    await changed({ statusId: id });
    sql(`UPDATE app.project_status SET active = false WHERE id = '${id}';`);
    expect((await changed({ statusId: id, color: null })).statusId).toBe(id);
    await changed({ statusId: null });
    await refusedField({ statusId: id }, "statusId");
  });
});

describe("the lead", () => {
  const ends: [string, () => Name, () => string][] = [
    [
      "removal from the project",
      () => "editor",
      () =>
        `DELETE FROM app.project_member WHERE project_id = '${project.main}' AND user_id = '${ids.editor}';`,
    ],
    [
      "leaving the group",
      () => "grouped",
      () =>
        `DELETE FROM app.account_group_member WHERE group_id = '${group}' AND user_id = '${ids.grouped}';`,
    ],
    [
      "the group losing its role",
      () => "grouped",
      () => `DELETE FROM app.place_group WHERE group_id = '${group}';`,
    ],
    [
      "the end of the group",
      () => "grouped",
      () => `DELETE FROM app.account_group WHERE id = '${group}';`,
    ],
    [
      "the end of the workspace membership",
      () => "grouped",
      () =>
        `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.grouped}';`,
    ],
  ];

  it.each(ends)("empties with %s", async (_, who, end) => {
    sql(who() === "grouped" ? join.group() : join.own(who()));
    await changed({ leadId: ids[who()] });
    const before = changesOfProject();
    const { version } = await read();
    sql(end());
    expect(lead()).toBe("");
    expect(changesOfProject()).toBe(before + 1);
    expect((await read()).version).toBe(version + 1);
  });

  it("stays while another way into the project remains", async () => {
    sql(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${ws.own}', '${ids.grouped}', ${role("member")}) ON CONFLICT DO NOTHING;
${join.group()}
${join.own("grouped")}`);
    await changed({ leadId: ids.grouped });
    sql(
      `DELETE FROM app.project_member WHERE project_id = '${project.main}' AND user_id = '${ids.grouped}';`,
    );
    expect(lead()).toBe(ids.grouped);
    sql(join.own("grouped"));
    sql(`DELETE FROM app.account_group WHERE id = '${group}';`);
    expect(lead()).toBe(ids.grouped);
  });
});

describe("the progress", () => {
  it("counts done and all tasks, without discarded and deleted ones, in every project of a task", async () => {
    const task = (category: string, deleted: boolean, projects: string[]) => {
      const id = randomUUID();
      return `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ${projects.map((p) => `('${id}', '${p}', '${ws.own}')`).join(",")} RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, deleted_at)
  SELECT '${id}', '${ws.own}', 'T', id, ${deleted ? "now()" : "NULL"} FROM app.task_status
   WHERE workspace_id = '${ws.own}' AND category = '${category}' ORDER BY position LIMIT 1;`;
    };
    sql(
      [
        task("done", false, [project.main, project.second]),
        task("open", false, [project.main]),
        task("discarded", false, [project.main]),
        task("done", true, [project.main]),
      ].join("\n"),
    );
    expect((await read()).progress).toEqual({ done: 1, total: 2 });
    const response = await send(
      "GET",
      `/workspaces/${ws.own}/projects?fields=id,progress`,
    );
    const { data } = await response.json();
    expect(data).toEqual(
      expect.arrayContaining([
        { id: project.main, progress: { done: 1, total: 2 } },
        { id: project.second, progress: { done: 1, total: 1 } },
      ]),
    );
  });
});

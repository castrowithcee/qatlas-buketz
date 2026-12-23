import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Who sees history and earlier versions of a project, through the API with tokens and in the
// database. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, member of no project
  "manager", // manages both projects
  "editor", // edits the restricted project only
  "double", // edits both projects
  "member", // member of the workspace without a project
  "outsider", // manages a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const restricted = randomUUID();
const open = randomUUID();
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = { id: string; version: number };

const send = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  who: Name,
  body?: object,
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
    body: body && JSON.stringify(body),
  });
async function ok<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
}

const projectUrl = (id: string) => `/api/v1/projects/${id}`;
const settings = async (who: Name, id = restricted) =>
  ok<{ version: number; historyAccess: string | null }>(
    await send("GET", `${projectUrl(id)}?fields=version,historyAccess`, who),
  );
const set = async (who: Name, historyAccess: string, version?: number) =>
  send("PATCH", projectUrl(restricted), who, {
    version: version ?? (await settings("manager")).version,
    historyAccess,
  });
const restrict = async (value: "editors" | "managers") =>
  ok(await set("manager", value));

/** A task of the restricted project with two versions. */
async function createTask(): Promise<Task> {
  const created = await ok<Task>(
    await send("POST", `${projectUrl(restricted)}/tasks`, "manager", {
      title: "Erste",
    }),
    201,
  );
  return ok<Task>(
    await send("PATCH", `/api/v1/tasks/${created.id}`, "manager", {
      version: created.version,
      title: "Zweite",
    }),
  );
}

/** A page of the restricted project with one version. */
async function createPage(): Promise<string> {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1`,
  );
  const page = await ok<{ id: string }>(
    await send("POST", `${projectUrl(restricted)}/pages`, "manager", {
      title: "Seite",
      type,
      content: "eins",
    }),
    201,
  );
  await ok(
    await send("POST", `/api/v1/pages/${page.id}/versions`, "manager", {
      name: "a",
    }),
    201,
  );
  return page.id;
}

const taskReads = ({ id }: Task) => [
  `/api/v1/tasks/${id}/history`,
  `/api/v1/tasks/${id}/versions`,
  `/api/v1/tasks/${id}/versions/1`,
  `/api/v1/tasks/${id}/versions/compare?from=1&to=2`,
];
const pageReads = (id: string) => [`/api/v1/pages/${id}/versions`];

async function reaches(who: Name, urls: string[]) {
  for (const url of urls) await ok(await send("GET", url, who));
}
async function refused(who: Name, urls: string[], status = 403) {
  for (const url of urls) {
    await refusal(
      await send("GET", url, who),
      status,
      status === 403 ? "forbidden" : "not_found",
    );
  }
}

/** Rows the runtime role sees in the three tables, for an account that acts in person. */
const rows = (who: Name, task: Task, page: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
SELECT (SELECT count(*) > 0 FROM app.task_history WHERE task_id = '${task.id}')::int
  || ',' || (SELECT count(*) > 0 FROM app.task_version WHERE task_id = '${task.id}')::int
  || ',' || (SELECT count(*) > 0 FROM app.page_version WHERE page_id = '${page}')::int;
COMMIT;`,
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (
    project: string,
    workspace: string,
    n: Name,
    key: "manager" | "editor",
  ) => `('${project}', '${workspace}', '${ids[n]}', ${role(`project_${key}`)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-verlauf-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Verlauf 1 ${run}'), ('${ws.other}', 'Verlauf 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["owner", "manager", "editor", "double", "member"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role(n === "owner" ? "owner" : "member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${restricted}', '${ws.own}', 'E'), ('${open}', '${ws.own}', 'O'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    at(restricted, ws.own, "manager", "manager"),
    at(open, ws.own, "manager", "manager"),
    at(restricted, ws.own, "editor", "editor"),
    at(restricted, ws.own, "double", "editor"),
    at(open, ws.own, "double", "editor"),
    at(foreignProject, ws.other, "outsider", "manager"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'verlauf ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("rights", () => {
  it("restricts history and versions to managers and owners at once, and opens again", async () => {
    const task = await createTask();
    const page = await createPage();
    const reads = [...taskReads(task), ...pageReads(page)];
    await reaches("editor", reads);

    await restrict("managers");
    await refused("editor", reads);
    await refusal(
      await send(
        "POST",
        `/api/v1/tasks/${task.id}/versions/1/restore`,
        "editor",
        { version: task.version },
      ),
      403,
      "forbidden",
    );
    await reaches("manager", reads);
    await reaches("owner", reads);
    await refused("member", reads, 404);
    await refused("outsider", reads, 404);
    expect(rows("editor", task, page)).toBe("0,0,0");
    expect(rows("manager", task, page)).toBe("1,1,1");
    expect(rows("owner", task, page)).toBe("1,1,1");
    expect(rows("member", task, page)).toBe("0,0,0");
    expect(rows("outsider", task, page)).toBe("0,0,0");
    // Every other right stays.
    await ok(await send("GET", `/api/v1/tasks/${task.id}`, "editor"));
    await ok(
      await send("PATCH", `/api/v1/tasks/${task.id}`, "editor", {
        version: task.version,
        title: "Dritte",
      }),
    );

    await restrict("editors");
    await reaches("editor", reads);
    expect(rows("editor", task, page)).toBe("1,1,1");
  });

  it("lets only managers and owners see and change the setting", async () => {
    const { version } = await settings("manager");
    expect((await settings("owner")).historyAccess).toBe("editors");
    expect((await settings("editor")).historyAccess).toBeNull();
    await refusal(await set("editor", "managers", version), 403, "forbidden");
    await refusal(await set("member", "managers", version), 404, "not_found");
    await refusal(await set("outsider", "managers", version), 404, "not_found");
    await ok(await set("owner", "managers", version));
    expect(await settings("manager")).toMatchObject({
      historyAccess: "managers",
      version: version + 1,
    });
    await refusal(
      await set("manager", "editors", version),
      409,
      "version_conflict",
    );
    await restrict("editors");
  });
});

describe("several projects", () => {
  it("needs the right in one of them, and a restriction in another does not take it", async () => {
    const task = await createTask();
    expect(
      psqlSession(
        "postgres",
        `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task.id}', '${open}', '${ws.own}');`,
      ),
    ).not.toContain("ERROR");
    await restrict("managers");
    await reaches("double", taskReads(task));
    await refused("editor", taskReads(task));
    await restrict("editors");
    await reaches("editor", taskReads(task));
  });
});

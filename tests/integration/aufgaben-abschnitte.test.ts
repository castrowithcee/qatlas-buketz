import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Sections of a project and the place of tasks in it, through the API. Everything is created and
// removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits both projects
  "other", // edits the second project only
  "reader", // reads the first project
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
// More tokens of the editor, used in turn: these tests need more calls than the limit of one.
const editorTokens = [
  tokens.editor,
  createApiTokenValue(),
  createApiTokenValue(),
];
let turn = 0;
const ws = { own: randomUUID(), other: randomUUID() };
// The third one is for the tests that need a project of their own.
const projects = [randomUUID(), randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Section = { id: string; name: string; version: number };
type Task = { id: string; title: string; version: number };
type Placement = {
  task: string;
  project: string;
  section: string | null;
  position: string;
  version: number;
};
type Listed = {
  id: string;
  section: string | null;
  position: string;
  placementVersion: number;
};
type Page<T> = { data: T[]; nextCursor: string | null };

const request = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who: Name = "editor",
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${(who === "editor" ? editorTokens[turn++ % 3]! : tokens[who]).token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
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
  return body.error;
}
const sections = (project: string) => `/api/v1/projects/${project}/sections`;
const tasks = (project: string) => `/api/v1/projects/${project}/tasks`;
const addSection = async (name: string, project: string = projects[0]) =>
  ok<Section>(
    await request("POST", sections(project), "editor", { name }),
    201,
  );
const addTask = async (title: string, project: string = projects[0]) =>
  (
    await ok<Task>(
      await request("POST", tasks(project), "editor", { title }),
      201,
    )
  ).id;
const placement = async (task: string, project: string = projects[0]) =>
  ok<Placement>(await request("GET", `${tasks(project)}/${task}`));
/** Moves with the current version. */
const move = async (
  task: string,
  change: object,
  project: string = projects[0],
) =>
  ok<Placement>(
    await request("PATCH", `${tasks(project)}/${task}`, "editor", {
      version: (await placement(task, project)).version,
      ...change,
    }),
  );
const list = async (query: string, project: string = projects[0]) =>
  (
    await ok<Page<Listed>>(
      await request(
        "GET",
        `${tasks(project)}?sort=position&limit=100&fields=id,section,position,placementVersion${query}`,
      ),
    )
  ).data;
const order = async (query: string, project: string = projects[0]) =>
  (await list(query, project)).map(({ id }) => id);

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name) =>
    `('${workspace}', '${ids[n]}', ${role("member")})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-abschnitte-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Abs 1 ${run}'), ('${ws.other}', 'Abs 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["editor", "other", "reader", "member"] as const).map((n) =>
      member(ws.own, n),
    ),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${projects.map((id) => `('${id}', '${ws.own}', 'P')`).join(",")}, ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    ...projects.map((id) =>
      projectMember(id, ws.own, "editor", "project_editor"),
    ),
    projectMember(projects[1], ws.own, "other", "project_editor"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'abs ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")},
  ${editorTokens
    .slice(1)
    .map(
      ({ hash, displayPrefix }) =>
        `('${ids.editor}', 'abs ${run}', '${hash}', '${displayPrefix}')`,
    )
    .join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.project_section WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("sections", () => {
  it("are added at the end, renamed, moved and paged in their order", async () => {
    const project = projects[2];
    const [a, b, c] = [
      await addSection("  A  a ", project),
      await addSection("B", project),
      await addSection("C", project),
    ] as const;
    expect(a).toEqual({ id: a.id, name: "A a", version: 1 });
    const change = (section: Section, body: object) =>
      request("PATCH", `${sections(project)}/${section.id}`, "editor", {
        version: section.version,
        ...body,
      });
    const renamed = await ok<Section>(
      await change(c, { name: "C neu", after: a.id }),
    );
    expect(renamed).toEqual({ id: c.id, name: "C neu", version: 2 });
    await refusal(
      await change(c, { name: "veraltet" }),
      409,
      "version_conflict",
    );
    await ok(await change(b, { after: null }));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<Section> = await ok(
        await request(
          "GET",
          `${sections(project)}?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
        ),
      );
      seen.push(...page.data.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([b.id, a.id, c.id]);

    const elsewhere = await addSection("Fremd", projects[1]);
    for (const [body, field] of [
      [{ name: " " }, "name"],
      [{ name: "x".repeat(101) }, "name"],
      [{ after: a.id }, "after"],
      [{ after: elsewhere.id }, "after"],
    ] as const) {
      const error = await refusal(
        await change(a, body),
        400,
        "invalid_request",
      );
      expect(error.field).toBe(field);
    }
  });

  it("leave their tasks in the project when they are removed", async () => {
    const section = await addSection("Weg");
    const kept = [await addTask("w1"), await addTask("w2")];
    for (const task of kept) await move(task, { section: section.id });
    const remove = (version: string) =>
      request(
        "DELETE",
        `${sections(projects[0])}/${section.id}`,
        "editor",
        undefined,
        { "If-Match": version },
      );
    await refusal(await remove("9"), 409, "version_conflict");
    expect((await remove("1")).status).toBe(204);
    await refusal(await remove("1"), 404, "not_found");
    expect(
      (await order("&section=none")).filter((id) => kept.includes(id)),
    ).toEqual(kept);
    const history = await ok<Page<{ field: string; newValue: unknown }>>(
      await request(
        "GET",
        `/api/v1/tasks/${kept[0]}/history?order=desc&limit=1`,
      ),
    );
    expect(history.data[0]).toMatchObject({
      field: "section",
      oldValue: { project: projects[0], section: section.id },
      newValue: { project: projects[0], section: null },
    });
  });
});

describe("moving a task", () => {
  it("changes only the moved task", async () => {
    const section = await addSection("Sprint");
    const [a, b, c, d] = [
      await addTask("a"),
      await addTask("b"),
      await addTask("c"),
      await addTask("d"),
    ] as const;
    const query = `&section=${section.id}`;
    const version = (await ok<Task>(await request("GET", `/api/v1/tasks/${c}`)))
      .version;
    for (const task of [a, b, c, d]) await move(task, { section: section.id });
    expect(await order(query)).toEqual([a, b, c, d]);

    const before = await list("");
    const moved = await move(d, { after: a });
    expect(await order(query)).toEqual([a, d, b, c]);
    const after = await list("");
    const others = (entries: Listed[]) =>
      entries
        .filter(({ id }) => id !== d)
        .sort((x, y) => x.id.localeCompare(y.id));
    expect(others(after)).toEqual(others(before));
    expect(after.find(({ id }) => id === d)).toEqual({
      id: d,
      section: section.id,
      position: moved.position,
      placementVersion: moved.version,
    });

    await move(c, { after: null });
    expect(await order(query)).toEqual([c, a, d, b]);
    expect(await order(`${query}&order=desc`)).toEqual([b, d, a, c]);
    // Where it stands already, nothing changes.
    const same = await placement(a);
    expect(await move(a, { after: c })).toEqual(same);
    expect(await move(a, { section: section.id })).toEqual(same);
    await move(a, { section: null });
    expect(await order(query)).toEqual([c, d, b]);
    expect(
      (await ok<Task>(await request("GET", `/api/v1/tasks/${c}`))).version,
    ).toBe(version);
  });

  it("keeps the order over many moves to the same place, also across pages", async () => {
    const section = await addSection("Viele");
    const first = await addTask("m0");
    const second = await addTask("m1");
    const third = await addTask("m2");
    for (const task of [first, second, third]) {
      await move(task, { section: section.id });
    }
    for (let round = 0; round < 6; round++) {
      await move(round % 2 ? second : third, { after: first });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<Listed> = await ok(
        await request(
          "GET",
          `${tasks(projects[0])}?sort=position&section=${section.id}&limit=1${cursor ? `&cursor=${cursor}` : ""}`,
        ),
      );
      seen.push(...page.data.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([first, second, third]);
  });

  it("stays within one project, also for who reads the history", async () => {
    const task = await addTask("beide");
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${projects[1]}', '${ws.own}');`,
    );
    expect(out).not.toContain("ERROR");
    const section = await addSection("Nur hier");
    const there = await placement(task, projects[1]);
    await move(task, { section: section.id });
    await move(task, { after: null });
    expect(await placement(task, projects[1])).toEqual(there);

    const error = await refusal(
      await request("PATCH", `${tasks(projects[1])}/${task}`, "editor", {
        version: there.version,
        section: section.id,
      }),
      400,
      "invalid_request",
    );
    expect(error.field).toBe("section");
    await refusal(
      await request("PATCH", `${tasks(projects[0])}/${task}`, "other", {
        version: 1,
        section: null,
      }),
      404,
      "not_found",
    );
    const seen = await ok<Page<object>>(
      await request(
        "GET",
        `/api/v1/tasks/${task}/history?fields=field,oldValue,newValue,hidden`,
        "other",
      ),
    );
    expect(seen.data.slice(1)).toEqual([
      { field: "section", oldValue: null, newValue: null, hidden: true },
    ]);
  });

  it("refuses an old version and a wrong target", async () => {
    const section = await addSection("Ziel");
    const [task, outside] = [await addTask("z1"), await addTask("z2")] as const;
    const path = `${tasks(projects[0])}/${task}`;
    const { version } = await move(task, { section: section.id });
    const conflict = await refusal(
      await request("PATCH", path, "editor", {
        version: version - 1,
        section: null,
      }),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(version);
    for (const [change, field] of [
      [{ section: randomUUID() }, "section"],
      [{ after: outside }, "after"],
      [{ after: task }, "after"],
      [{ after: randomUUID() }, "after"],
    ] as const) {
      const error = await refusal(
        await request("PATCH", path, "editor", { version, ...change }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe(field);
    }
    await refusal(
      await request("PATCH", path, "editor", { version }),
      400,
      "invalid_request",
    );
  });

  it("appears in the changes of the workspace for this project", async () => {
    const task = await addTask("Folge");
    const section = await addSection("Folge");
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const { nextCursor } = await ok<Page<object>>(
      await request("GET", changes, "reader"),
    );
    await move(task, { section: section.id });
    const { data } = await ok<Page<object>>(
      await request("GET", `${changes}?after=${nextCursor}`, "reader"),
    );
    expect(data).toEqual([
      {
        type: "task",
        id: task,
        projectId: projects[0],
        kind: "upsert",
        version: 1,
      },
    ]);
  });
});

describe("rights", () => {
  it("a reader sees the order and changes nothing, others find nothing", async () => {
    const section = await addSection("Rechte");
    const task = await addTask("Rechte");
    const onSection = `${sections(projects[0])}/${section.id}`;
    const onTask = `${tasks(projects[0])}/${task}`;
    const writes = async (who: Name) => [
      await request("POST", sections(projects[0]), who, { name: "x" }),
      await request("PATCH", onSection, who, { version: 1, name: "x" }),
      await request("DELETE", onSection, who, undefined, { "If-Match": "1" }),
      await request("PATCH", onTask, who, { version: 1, section: section.id }),
    ];
    for (const path of [sections(projects[0]), onTask]) {
      await ok(await request("GET", path, "reader"));
    }
    for (const response of await writes("reader")) {
      await refusal(response, 403, "forbidden");
    }
    for (const who of ["member", "outsider", "other"] as const) {
      for (const path of [sections(projects[0]), onTask]) {
        await refusal(await request("GET", path, who), 404, "not_found");
      }
      for (const response of await writes(who)) {
        await refusal(response, 404, "not_found");
      }
    }
    expect((await placement(task)).version).toBe(1);
  });

  it("holds in the database as well", async () => {
    const section = await addSection("Datenbank");
    const task = await addTask("Datenbank");
    const hidden = await addTask("Verborgen", projects[0]);
    const own = await addTask("Eigene", projects[1]);
    const acting = (who: Name, sql: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true);\n${sql}\nCOMMIT;`,
      );
    const touched = (who: Name) =>
      acting(
        who,
        `WITH s AS (UPDATE app.project_section SET name = 'x' WHERE id = '${section.id}' RETURNING 1) SELECT 'sections=' || count(*) FROM s;
WITH t AS (UPDATE app.task_project SET position = 0 WHERE task_id = '${task}' RETURNING 1) SELECT 'tasks=' || count(*) FROM t;
SELECT 'seen=' || count(*) FROM app.project_section WHERE id = '${section.id}';`,
      );
    for (const who of ["reader", "member", "outsider"] as const) {
      const out = touched(who);
      expect(out).toContain("sections=0");
      expect(out).toContain("tasks=0");
      expect(out).toContain(who === "reader" ? "seen=1" : "seen=0");
    }
    // An assignment must not be turned to a task the account cannot reach.
    expect(
      acting(
        "other",
        `UPDATE app.task_project SET task_id = '${hidden}' WHERE task_id = '${own}';`,
      ),
    ).toContain("cannot change its task or project");
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.task_project WHERE task_id = '${hidden}'`,
      ),
    ).toBe("1");
  });
});
// repeat evidence

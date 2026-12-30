import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// POST /api/v1/batch, shown with tasks. Everything is created and removed with SQL, so the stack
// stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits the first project, reads the second one
  "reader", // reads the first project
  "outsider", // edits a project of another workspace
  "many", // edits the first project, for the limit
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const readOnly = createApiTokenValue(); // another token of editor
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = { id: string; title: string; version: number };
type Result = {
  status: number;
  body: Task & {
    error: { code: string; field?: string; currentVersion?: number };
  };
};
type Operation = { method: string; path: string; body?: object };
type Entry = Operation | { atomic: true; operations: Operation[] };

const create = (title: string, project: string = projects[0]): Operation => ({
  method: "POST",
  path: `/api/v1/projects/${project}/tasks`,
  body: { title },
});
const change = (task: Task, body: object): Operation => ({
  method: "PATCH",
  path: `/api/v1/tasks/${task.id}`,
  body: { version: task.version, ...body },
});
const send = (
  body: object,
  token: string = tokens.editor.token,
  key: string | null = randomUUID(),
) =>
  fetch(new URL("/api/v1/batch", baseUrl), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(key === null ? {} : { "Idempotency-Key": key }),
    },
    body: JSON.stringify(body),
  });
async function batch(
  operations: Entry[],
  who: Name = "editor",
  key?: string,
): Promise<Result[]> {
  const response = await send({ operations }, tokens[who].token, key);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body.results;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}
const outcome = (results: Result[]) =>
  results.map(({ status, body }) => [status, body.error?.code ?? body.title]);
const titled = (title: string) =>
  psql(
    "postgres",
    `SELECT count(*) FROM app.task WHERE workspace_id IN ('${ws.own}', '${ws.other}') AND title = '${title}'`,
  );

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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-batch-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Batch 1 ${run}'), ('${ws.other}', 'Batch 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "editor"),
    member(ws.own, "reader"),
    member(ws.own, "many"),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B'), ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(projects[0], ws.own, "editor", "project_editor"),
    projectMember(projects[1], ws.own, "editor", "project_viewer"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(projects[0], ws.own, "many", "project_editor"),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, change_limit) VALUES
  ${names.map((n) => `('${ids[n]}', 'batch ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', ${n === "many" ? 3 : "NULL"})`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only) VALUES
  ('${ids.editor}', 'lesen ${run}', '${readOnly.hash}', '${readOnly.displayPrefix}', true);`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DROP TRIGGER IF EXISTS test_refuse_unit ON app.idempotency_key;
DROP FUNCTION IF EXISTS app.test_refuse_unit();
DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

describe("single results", () => {
  it("answers success, missing right and version conflict each on its own", async () => {
    const [first] = await batch([create("gemischt")]);
    expect(first!.status).toBe(201);
    const task = first!.body;
    const results = await batch([
      change(task, { title: "gemischt neu" }),
      create("verboten", projects[1]),
      change(task, { title: "veraltet" }),
      create("fremd", foreignProject),
      { method: "DELETE", path: `/api/v1/tasks/${task.id}` },
      change(task, { version: task.version + 1, title: "" }),
    ]);
    expect(outcome(results)).toEqual([
      [200, "gemischt neu"],
      [403, "forbidden"],
      [409, "version_conflict"],
      [404, "not_found"],
      [400, "invalid_request"],
      [400, "invalid_request"],
    ]);
    expect(results[2]!.body.error.currentVersion).toBe(task.version + 1);
    expect(results[4]!.body.error.field).toBe("path");
    expect(results[5]!.body.error.field).toBe("title");
    for (const title of ["verboten", "veraltet", "fremd"]) {
      expect(titled(title)).toBe("0");
    }
  });

  it("gives nobody more than the single call", async () => {
    const [made] = await batch([create("Rechte")]);
    const operations = [
      create("Rechte neu"),
      change(made!.body, { title: "Rechte neu" }),
    ];
    expect(outcome(await batch(operations, "reader"))).toEqual([
      [403, "forbidden"],
      [403, "forbidden"],
    ]);
    expect(outcome(await batch(operations, "outsider"))).toEqual([
      [404, "not_found"],
      [404, "not_found"],
    ]);
    await refusal(
      await send({ operations }, readOnly.token),
      403,
      "token_read_only",
    );
    expect(titled("Rechte neu")).toBe("0");
  });
});

describe("atomic groups", () => {
  it("apply everything in their order, with the changes of the workspace", async () => {
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const get = async (path: string) =>
      (
        await fetch(new URL(path, baseUrl), {
          headers: { Authorization: `Bearer ${tokens.editor.token}` },
        })
      ).json();
    const { nextCursor } = await get(changes);
    const titles = Array.from({ length: 5 }, (_, index) => `G${index}`);
    const results = await batch([
      { atomic: true, operations: titles.map((title) => create(title)) },
    ]);
    expect(outcome(results)).toEqual(titles.map((title) => [201, title]));
    const made = results.map(({ body }) => body.id);
    const { data } = await get(`${changes}?after=${nextCursor}`);
    expect(data.map(({ id }: Task) => id)).toEqual(made);
    const listed = await get(
      `/api/v1/projects/${projects[0]}/tasks?sort=createdAt&order=desc&limit=5`,
    );
    expect(listed.data.map(({ id }: Task) => id)).toEqual(made.toReversed());
  });

  it("leave nothing behind when one operation fails, and do not touch the others", async () => {
    const [made] = await batch([create("Gruppe alt")]);
    const results = await batch([
      create("davor"),
      {
        atomic: true,
        operations: [
          create("Gruppe eins"),
          change(made!.body, { title: "Gruppe neu" }),
          create("Gruppe verboten", projects[1]),
          create("Gruppe zwei"),
        ],
      },
      create("danach"),
    ]);
    expect(outcome(results)).toEqual([
      [201, "davor"],
      [409, "group_rolled_back"],
      [409, "group_rolled_back"],
      [403, "forbidden"],
      [409, "group_rolled_back"],
      [201, "danach"],
    ]);
    for (const title of ["Gruppe eins", "Gruppe neu", "Gruppe zwei"]) {
      expect(titled(title)).toBe("0");
    }
    expect(titled("Gruppe alt")).toBe("1");
  });
});

describe("Idempotency-Key", () => {
  it("is required and binds the whole batch", async () => {
    const operations = [create("Schlüssel")];
    await refusal(
      await send({ operations }, undefined, null),
      400,
      "idempotency_key_required",
    );
    const key = randomUUID();
    await batch(operations, "editor", key);
    await refusal(
      await send(
        { operations: [...operations, create("Schlüssel mehr")] },
        undefined,
        key,
      ),
      422,
      "idempotency_key_reused",
    );
    expect(titled("Schlüssel mehr")).toBe("0");
  });

  it("executes a repeated batch once, refusals included, also in parallel", async () => {
    const operations = [
      create("einmal"),
      {
        atomic: true as const,
        operations: [create("einmal"), create("nie", projects[1])],
      },
      { atomic: true as const, operations: [create("einmal")] },
    ];
    const key = randomUUID();
    const [first, second] = await Promise.all([
      batch(operations, "editor", key),
      batch(operations, "editor", key),
    ]);
    expect(outcome(first!)).toEqual([
      [201, "einmal"],
      [409, "group_rolled_back"],
      [403, "forbidden"],
      [201, "einmal"],
    ]);
    expect(second).toEqual(first);
    expect(await batch(operations, "editor", key)).toEqual(first);
    expect(titled("einmal")).toBe("2");
  });

  it("continues with what did not finish", async () => {
    const operations = [create("F0"), create("F1"), create("F2")];
    const key = randomUUID();
    psqlSession(
      "postgres",
      `CREATE FUNCTION app.test_refuse_unit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'refused by test'; END $$;
CREATE TRIGGER test_refuse_unit BEFORE UPDATE ON app.idempotency_key
  FOR EACH ROW WHEN (NEW.account_id = '${ids.editor}' AND NEW.key LIKE 'batch:%:1') EXECUTE FUNCTION app.test_refuse_unit();`,
    );
    const broken = await batch(operations, "editor", key);
    expect(outcome(broken)).toEqual([
      [201, "F0"],
      [500, "internal"],
      [201, "F2"],
    ]);
    expect(titled("F1")).toBe("0");
    psql("postgres", "DROP TRIGGER test_refuse_unit ON app.idempotency_key");
    const repeated = await batch(operations, "editor", key);
    expect(repeated[0]).toEqual(broken[0]);
    expect(repeated[1]!.status).toBe(201);
    expect(repeated[2]).toEqual(broken[2]);
    for (const title of ["F0", "F1", "F2"]) expect(titled(title)).toBe("1");
  });
});

describe("limits", () => {
  it("refuses an empty batch and more than 100 operations", async () => {
    const operations = Array.from({ length: 101 }, () => create("zu viel"));
    for (const wrong of [[], operations]) {
      const error = await refusal(
        await send({ operations: wrong }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("operations");
    }
    expect(titled("zu viel")).toBe("0");
  });

  it("answers every operation after the end of the limit with 429 and none twice", async () => {
    const operations = Array.from({ length: 5 }, (_, index) =>
      create(`Rest ${index}`),
    );
    const key = randomUUID();
    const cut = await batch(operations, "many", key);
    expect(cut.map(({ status }) => status)).toEqual([201, 201, 201, 429, 429]);
    expect(cut[3]!.body.error.code).toBe("rate_limited");
    // Its three changes a minute are 20 seconds each.
    expect(titled("Rest 3")).toBe("0");
    psql(
      "postgres",
      `DELETE FROM app.rate_limit_counter WHERE key = 'token:' ||
        (SELECT id FROM app.api_token WHERE token_hash = '${tokens.many.hash}') || ':changes'`,
    );
    const whole = await batch(operations, "many", key);
    expect(whole.slice(0, 3)).toEqual(cut.slice(0, 3));
    expect(whole.map(({ status }) => status)).toEqual(Array(5).fill(201));
    for (const { body } of operations) {
      expect(titled((body as { title: string }).title)).toBe("1");
    }
  });
});

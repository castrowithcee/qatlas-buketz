import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Imports of CSV files through the API with the worker of the stack. Everything is created and
// removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits the project, imports
  "colleague", // edits the project
  "commenter", // comments in the project
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const foreignProject = randomUUID();
const catalog = {
  open: randomUUID(),
  effort: randomUUID(), // number
  done: randomUUID(), // checkbox
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);

const send = (
  method: "GET" | "POST",
  url: string,
  who: Name = "editor",
  body?: object,
  version?: number,
  key: string = randomUUID(),
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      // The synchronous psql calls let reused connections be closed unnoticed.
      Connection: "close",
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "Idempotency-Key": key }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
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
  return body.error as { field?: string; message: string };
}

type Import = {
  id: string;
  status: string;
  version: number;
  summary: Record<string, number> | null;
  reconciliation: {
    tasks: Record<string, number>;
    subtasks: { source: number; buketz: number };
    dependencies: { source: number; buketz: number };
    fieldValues: { source: number; buketz: number };
    unmapped: number;
  } | null;
  csv: {
    unmappedColumns: string[];
    missingOriginId: boolean;
    skippedRows: number;
  } | null;
};
const SECRET = `Vertraulich-${run}`;
const base64 = (text: string) => Buffer.from(text).toString("base64");
const csv = [
  `Titel;ID;Status;Eltern;Wartet auf;Aufwand;Fertig;${SECRET}`,
  `${SECRET};1;Liegt;;;0;nein;x`,
  `"Kind\n";2;Liegt;1;1;;;x`,
  `Rest;3;Liegt;;1,2;2,5;ja;x`,
  `;4;Liegt;;;;;x`,
  `Kurz;5`,
  `Falsch;6;Liegt;;;viel;;x`,
].join("\r\n");
const columns = [
  { column: 1, to: "title" },
  { column: 2, to: "originId" },
  { column: 3, to: "status" },
  { column: 4, to: "parent" },
  { column: 5, to: "blockedBy" },
  { column: 6, to: "customField", type: "number" },
  { column: 7, to: "customField", type: "boolean" },
];
const upload = (more: object = {}) => ({
  file: base64(`\uFEFF${csv}`),
  source: "tabelle",
  columns,
  decimalSeparator: ",",
  ...more,
});
const imports = `/projects/${project}/imports`;
const read = async (id: string) =>
  ok<Import>(await send("GET", `/imports/${id}`));
const settled = (id: string, status: string) =>
  waitFor(
    async () =>
      sql(`SELECT status FROM app.task_import WHERE id = '${id}'`) !== status,
    Boolean,
    90_000,
    200,
  );
async function importCsv(body: object) {
  const created = await ok<Import>(
    await send("POST", `${imports}/csv`, "editor", body),
    201,
  );
  await ok(
    await send(
      "POST",
      `/imports/${created.id}/preview`,
      "editor",
      undefined,
      created.version,
    ),
  );
  await settled(created.id, "previewing");
  return read(created.id);
}
async function execute(of: Import) {
  await ok(
    await send(
      "POST",
      `/imports/${of.id}/execution`,
      "editor",
      undefined,
      of.version,
    ),
  );
  await settled(of.id, "executing");
  const state = await read(of.id);
  expect(state.status).toBe("executed");
  return state;
}
const tasks = () =>
  sql(`SELECT count(*) FROM app.task WHERE workspace_id = '${ws.own}'`);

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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-csv-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Csv 1 ${run}'), ('${ws.other}', 'Csv 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["editor", "colleague", "commenter", "member"] as const).map((n) =>
      member(ws.own, n),
    ),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'P'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(project, ws.own, "editor", "project_editor"),
    projectMember(project, ws.own, "colleague", "project_editor"),
    projectMember(project, ws.own, "commenter", "project_commenter"),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'csv ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.task_status (id, workspace_id, name, position, category) VALUES
  ('${catalog.open}', '${ws.own}', 'Liegt', 10, 'open');
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${catalog.effort}', '${ws.own}', 'Aufwand', 'number'),
  ('${catalog.done}', '${ws.own}', 'Fertig', 'checkbox');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ('${ws.own}', '${project}', '${catalog.effort}', 'task', 1),
  ('${ws.own}', '${project}', '${catalog.done}', 'task', 2);`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.job WHERE type LIKE 'imports.%' AND payload->'actor'->>'accountId' IN (${userList});
DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("a CSV file", () => {
  it("is looked at without anything being kept", async () => {
    const key = randomUUID();
    const result = await ok<{
      delimiter: string;
      rows: number;
      columns: { name: string; suggestion: string | null }[];
    }>(
      await send(
        "POST",
        `${imports}/csv/analysis`,
        "editor",
        { file: base64(csv) },
        undefined,
        key,
      ),
    );
    expect(result).toMatchObject({ delimiter: ";", rows: 6 });
    expect(result.columns.map((c) => c.name)).toContain(SECRET);
    expect(result.columns[0]!.suggestion).toBe("title");
    expect(
      sql(`SELECT count(*) FROM app.idempotency_key WHERE key = '${key}'`),
    ).toBe("0");
    expect(
      (await ok<{ data: unknown[] }>(await send("GET", imports))).data,
    ).toEqual([]);
  });

  it("arrives complete but for the rows that are listed", async () => {
    const key = randomUUID();
    const response = await send(
      "POST",
      `${imports}/csv`,
      "editor",
      upload(),
      undefined,
      key,
    );
    const created = await ok<Import>(response, 201);
    expect(
      sql(`SELECT response_body FROM app.idempotency_key WHERE key = '${key}'`),
    ).not.toContain("Vertraulich");

    expect(await read(created.id)).toMatchObject({
      taskCount: 3,
      csv: {
        unmappedColumns: [SECRET],
        missingOriginId: false,
        skippedRows: 3,
      },
    });
    type Page = {
      data: { line: number; column: number | null; reason: string }[];
      nextCursor: string | null;
    };
    const skipped = `/imports/${created.id}/skipped-rows?limit=2`;
    const first = await ok<Page>(await send("GET", skipped));
    const rest = await ok<Page>(
      await send(
        "GET",
        `${skipped}&cursor=${encodeURIComponent(first.nextCursor!)}`,
      ),
    );
    expect(rest.nextCursor).toBeNull();
    // The second row holds a line break, so the lines are those of the file.
    expect(
      [...first.data, ...rest.data].map((r) => [r.line, r.column]),
    ).toEqual([
      [6, 1],
      [7, null],
      [8, 6],
    ]);

    await ok(
      await send(
        "POST",
        `/imports/${created.id}/preview`,
        "editor",
        undefined,
        created.version,
      ),
    );
    await settled(created.id, "previewing");
    const state = await execute(await read(created.id));
    expect(state.reconciliation).toMatchObject({
      tasks: { source: 3, buketz: 3, different: 0, missing: 0 },
      subtasks: { source: 1, buketz: 1 },
      dependencies: { source: 3, buketz: 3 },
      fieldValues: { source: 4, buketz: 4 },
      unmapped: 0,
    });
    expect(state.csv!.skippedRows).toBe(3);
    expect(tasks()).toBe("3");
    // 0 and no are values, an empty cell is none.
    expect(
      sql(
        `SELECT count(*) FROM app.field_value WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe("4");

    const again = await importCsv(upload());
    expect(again.summary).toMatchObject({ new: 0, same: 3, different: 0 });
    await execute(again);
    expect(tasks()).toBe("3");
  });

  it("says that without ids a second import creates doubles", async () => {
    const state = await importCsv({
      file: base64("Titel\nOhne ID"),
      source: "tabelle",
      columns: [{ column: 1, to: "title" }],
    });
    expect(state.csv).toEqual({
      unmappedColumns: [],
      missingOriginId: true,
      skippedRows: 0,
    });
    expect(state.summary).toMatchObject({ new: 1 });
  });

  it("is refused as a whole when it cannot be read", async () => {
    const before = sql("SELECT count(*) FROM app.task_import");
    for (const file of [
      Buffer.from([0x54, 0x0a, 0xe4]).toString("base64"),
      base64(`Titel\n"${SECRET}`),
      base64("Titel\n"),
    ]) {
      const error = await refusal(
        await send("POST", `${imports}/csv`, "editor", {
          file,
          source: "tabelle",
          columns: [{ column: 1, to: "title" }],
        }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("file");
      expect(error.message).not.toContain(SECRET);
    }
    const error = await refusal(
      await send("POST", `${imports}/csv`, "editor", {
        ...upload(),
        columns: [
          { column: 1, to: "title" },
          { column: 4, to: "parent" },
        ],
      }),
      400,
      "invalid_request",
    );
    expect(error.field).toBe("columns.1.to");
    expect(sql("SELECT count(*) FROM app.task_import")).toBe(before);
  });

  it("is only for those who may edit, and its import only for who uploaded it", async () => {
    const own = await ok<Import>(
      await send("POST", `${imports}/csv`, "editor", upload()),
      201,
    );
    for (const [who, status, code] of [
      ["commenter", 403, "forbidden"],
      ["member", 404, "not_found"],
      ["outsider", 404, "not_found"],
    ] as const) {
      for (const [url, body] of [
        [`${imports}/csv`, upload()],
        [`${imports}/csv/analysis`, { file: base64(csv) }],
      ] as const) {
        await refusal(await send("POST", url, who, body), status, code);
      }
    }
    for (const who of [
      "colleague",
      "commenter",
      "member",
      "outsider",
    ] as const) {
      await refusal(
        await send("GET", `/imports/${own.id}/skipped-rows`, who),
        404,
        "not_found",
      );
    }
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldType } from "@/lib/fields/value";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Values of custom fields at tasks and projects through the API. Everything is created and removed
// with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the project
  "editor", // edits the project, only reads the sibling
  "commenter", // comments in the project
  "reader", // reads the project
  "plain", // member of the workspace without the project
  "outsider", // admin of another workspace, manages a project there
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const siblingProject = randomUUID(); // of the same workspace
const foreignProject = randomUUID();
const readOnly = createApiTokenValue(); // of the editor
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const types: FieldType[] = [
  "text",
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "person",
];
const field = Object.fromEntries(
  types.map((type) => [type, randomUUID()]),
) as Record<FieldType, string>;
const option = { a: randomUUID(), b: randomUUID(), old: randomUUID() };
const several = { a: randomUUID(), b: randomUUID() };
const extra = {
  unbound: randomUUID(), // a field of the workspace the project does not use
  archived: randomUUID(),
  project: randomUUID(), // bound to the project itself
  defaulted: randomUUID(), // default 7
  staleDefault: randomUUID(), // default is an option that is inactive
  staleOption: randomUUID(),
  foreign: randomUUID(), // of the other workspace
};

type Row = {
  id: string;
  version: number;
  customFields: Record<string, unknown>;
  [key: string]: unknown;
};
const TASKS = `/api/v1/projects/${project}/tasks`;
const PROJECT = `/api/v1/projects/${project}`;
const taskUrl = (id: string) => `/api/v1/tasks/${id}`;
const get = (url: string, who: Name = "editor") =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${tokens[who].token}` },
  });
const send = (
  method: "POST" | "PATCH",
  url: string,
  body: object,
  who: Name = "editor",
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify(body),
  });
async function ok<T = Row>(response: Response, status = 200): Promise<T> {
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
const create = async (title: string, customFields?: object) =>
  ok(await send("POST", TASKS, { title, customFields }), 201);
const change = async (task: Row, customFields: object) =>
  ok(
    await send("PATCH", taskUrl(task.id), {
      version: task.version,
      customFields,
    }),
  );
type Page = { data: Row[]; nextCursor: string | null };
const state = () =>
  psql(
    "postgres",
    `SELECT (SELECT coalesce(string_agg(v::text, ';' ORDER BY id), '') FROM app.field_value v WHERE workspace_id IN ('${ws.own}', '${ws.other}'))
         || (SELECT coalesce(string_agg(id::text || version, ';' ORDER BY id), '') FROM app.task WHERE workspace_id = '${ws.own}')
         || (SELECT string_agg(p::text, ';' ORDER BY id) FROM app.project p WHERE workspace_id IN ('${ws.own}', '${ws.other}'))`,
  );
const DEFAULTS = { [extra.defaulted]: 7 };

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-werte-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Werte 1 ${run}'), ('${ws.other}', 'Werte 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .map((n) =>
      n === "outsider"
        ? `('${ws.other}', '${ids[n]}', ${role("admin")})`
        : `('${ws.own}', '${ids[n]}', ${role("member")})`,
    )
    .join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'A'), ('${siblingProject}', '${ws.own}', 'B'), ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws.own}', '${ids.manager}', ${role("project_manager")}),
  ('${project}', '${ws.own}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws.own}', '${ids.reader}', ${role("project_viewer")}),
  ('${project}', '${ws.own}', '${ids.commenter}', ${role("project_commenter")}),
  ('${siblingProject}', '${ws.own}', '${ids.editor}', ${role("project_viewer")}),
  ('${foreignProject}', '${ws.other}', '${ids.outsider}', ${role("project_manager")});
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ${types.map((type) => `('${field[type]}', '${ws.own}', '${type}', '${type}')`).join(",")},
  ('${extra.unbound}', '${ws.own}', 'unbound', 'text'),
  ('${extra.archived}', '${ws.own}', 'archived', 'text'),
  ('${extra.project}', '${ws.own}', 'project', 'number'),
  ('${extra.defaulted}', '${ws.own}', 'defaulted', 'number'),
  ('${extra.staleDefault}', '${ws.own}', 'stale', 'single_select'),
  ('${extra.foreign}', '${ws.other}', 'foreign', 'text');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position, active) VALUES
  ('${option.b}', '${ws.own}', '${field.single_select}', 'B', 'red', 2, true),
  ('${option.a}', '${ws.own}', '${field.single_select}', 'A', 'red', 1, true),
  ('${option.old}', '${ws.own}', '${field.single_select}', 'Alt', 'red', 3, false),
  ('${several.a}', '${ws.own}', '${field.multi_select}', 'A', 'red', 1, true),
  ('${several.b}', '${ws.own}', '${field.multi_select}', 'B', 'red', 2, true),
  ('${extra.staleOption}', '${ws.own}', '${extra.staleDefault}', 'Weg', 'red', 1, false);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, default_value) VALUES
  ${types.map((type, index) => `('${ws.own}', '${project}', '${field[type]}', 'task', ${index}, NULL)`).join(",")},
  ('${ws.own}', '${project}', '${extra.archived}', 'task', 20, '"Standard"'),
  ('${ws.own}', '${project}', '${extra.project}', 'project', 21, NULL),
  ('${ws.own}', '${siblingProject}', '${extra.project}', 'project', 1, NULL),
  ('${ws.own}', '${project}', '${extra.defaulted}', 'task', 22, '7'),
  ('${ws.own}', '${project}', '${extra.staleDefault}', 'task', 23, '"${extra.staleOption}"'),
  ('${ws.other}', '${foreignProject}', '${extra.foreign}', 'task', 1, NULL);
UPDATE app.field_definition SET archived = true WHERE id = '${extra.archived}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'werte ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only) VALUES
  ('${ids.editor}', 'werte lesen ${run}', '${readOnly.hash}', '${readOnly.displayPrefix}', true);
INSERT INTO app.field_value (workspace_id, definition_id, type, project_id, number_value) VALUES
  ('${ws.own}', '${extra.project}', 'number', '${siblingProject}', 5);
INSERT INTO app.field_value (workspace_id, definition_id, type, project_id, text_value) VALUES
  ('${ws.other}', '${extra.foreign}', 'text', '${foreignProject}', 'fremd');`,
  );
  expect(out).not.toContain("ERROR");
});

/** One transaction of the runtime role for the account, without the code of the app. */
const as = (n: Name, sql: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true);
${sql}
COMMIT;`,
  );

const resetRateLimit = `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));`;

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `${resetRateLimit}
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.field_value WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("values of a task", () => {
  const all = {
    [field.text]: "Hallo 'Welt'",
    [field.number]: -1.5,
    [field.date]: "2028-02-29",
    [field.checkbox]: true,
    [field.single_select]: option.a,
    [field.multi_select]: [several.b, several.a],
    [field.person]: ids.plain,
  };

  it("sets, reads and empties every type", async () => {
    const task = await create("Werte");
    expect(task.customFields).toEqual(DEFAULTS);
    const filled = await change(task, all);
    expect(filled.customFields).toEqual({ ...DEFAULTS, ...all });
    expect(filled.version).toBe(2);
    const read = await ok(
      await get(`${taskUrl(task.id)}?fields=customFields`, "reader"),
    );
    expect(read).toEqual({ customFields: filled.customFields });
    // Only what is named changes, and the same values again change nothing.
    expect(await change(filled, { [field.number]: -1.5 })).toEqual(filled);
    const emptied = await change(
      filled,
      Object.fromEntries(Object.keys(all).map((id) => [id, null])),
    );
    expect(emptied.customFields).toEqual(DEFAULTS);
    expect(emptied.version).toBe(3);
  });

  it("keeps empty, 0 and false apart", async () => {
    const task = await create("Null", {
      [field.number]: 0,
      [field.checkbox]: false,
      [field.text]: " ",
      [extra.defaulted]: null, // no default either
    });
    expect(task.customFields).toEqual({
      [field.number]: 0,
      [field.checkbox]: false,
    });
  });

  it("records the change with its new version", async () => {
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const task = await create("Delta");
    const { nextCursor } = await ok<Page>(await get(changes, "reader"));
    await change(task, { [field.number]: 1 });
    const page = await ok<Page>(
      await get(`${changes}?after=${nextCursor}`, "reader"),
    );
    expect(page.data).toEqual([
      {
        type: "task",
        id: task.id,
        projectId: project,
        kind: "upsert",
        version: 2,
      },
    ]);
  });

  it("refuses what is not valid, naming the field, and changes nothing", async () => {
    const task = await create("Bleibt", { [field.text]: "da" });
    const before = state();
    for (const [id, value] of [
      [extra.unbound, "x"],
      [extra.archived, "x"],
      [extra.project, 1],
      [extra.foreign, "x"],
      [randomUUID(), "x"],
      [field.text, 1],
      [field.number, "1"],
      [field.date, "2027-02-29"],
      [field.checkbox, 0],
      [field.single_select, option.old],
      [field.single_select, several.a],
      [field.multi_select, several.a],
      [field.multi_select, [option.a]],
      [field.person, ids.outsider],
    ] as const) {
      for (const response of [
        await send("POST", TASKS, {
          title: "X",
          customFields: { [id]: value },
        }),
        await send("PATCH", taskUrl(task.id), {
          version: task.version,
          title: "X",
          customFields: { [field.text]: "neu", [id]: value },
        }),
      ]) {
        const error = await refusal(response, 400, "invalid_request");
        expect(error.field, String(value)).toBe(`customFields.${id}`);
      }
    }
    await refusal(
      await send("PATCH", taskUrl(task.id), {
        version: 99,
        customFields: { [field.text]: "alt" },
      }),
      409,
      "version_conflict",
    );
    expect(state()).toBe(before);
  }, 30_000);

  it("keeps values whose option is renamed, deactivated or whose field is archived", async () => {
    const own = { x: randomUUID(), y: randomUUID() };
    psql(
      "postgres",
      `INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES
         ('${own.x}', '${ws.own}', '${field.multi_select}', 'X', 'red', 8),
         ('${own.y}', '${ws.own}', '${field.multi_select}', 'Y', 'red', 9)`,
    );
    const task = await create("Alt", {
      [field.multi_select]: [own.x, own.y],
    });
    psql(
      "postgres",
      `UPDATE app.field_option SET name = 'Neu', active = false WHERE id = '${own.x}'`,
    );
    const changed = await change(task, {
      [field.multi_select]: [own.x, several.a],
    });
    expect(changed.customFields[field.multi_select]).toEqual([
      own.x,
      several.a,
    ]);
    const without = await change(changed, {
      [field.multi_select]: [several.a],
    });
    await refusal(
      await send("PATCH", taskUrl(task.id), {
        version: without.version,
        customFields: { [field.multi_select]: [own.x] },
      }),
      400,
      "invalid_request",
    );

    psql(
      "postgres",
      `INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value)
       VALUES ('${ws.own}', '${extra.archived}', 'text', '${task.id}', 'bleibt')`,
    );
    const kept = await change(without, {
      [extra.archived]: "bleibt",
      [field.number]: 3,
    });
    expect(kept.customFields[extra.archived]).toBe("bleibt");
  });
});

describe("values of a project", () => {
  it("are set with project.edit and read by members", async () => {
    const { data } = await ok<Page>(
      await get(
        `/api/v1/workspaces/${ws.own}/projects?fields=version,customFields`,
        "reader",
      ),
    );
    expect(data).toEqual([{ version: 1, customFields: {} }]);
    const body = { version: 1, customFields: { [extra.project]: 0 } };
    for (const who of ["reader", "commenter"] as const) {
      await refusal(await send("PATCH", PROJECT, body, who), 403, "forbidden");
    }
    await refusal(
      await send("PATCH", PROJECT, {
        version: 1,
        customFields: { [field.number]: 1 },
      }),
      400,
      "invalid_request",
    );
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const { nextCursor } = await ok<Page>(await get(changes, "reader"));
    const changed = await ok(await send("PATCH", PROJECT, body));
    expect(changed).toMatchObject({
      name: "A",
      version: 2,
      customFields: { [extra.project]: 0 },
      sharing: null,
    });
    const recorded = await ok<Page>(
      await get(`${changes}?after=${nextCursor}`, "reader"),
    );
    expect(recorded.data).toMatchObject([
      { type: "project", id: project, kind: "upsert", version: 2 },
    ]);
    await refusal(await send("PATCH", PROJECT, body), 409, "version_conflict");
    // The same value again changes nothing.
    expect(
      await ok(await send("PATCH", PROJECT, { ...body, version: 2 })),
    ).toEqual(changed);

    const byManager = await ok(
      await send(
        "PATCH",
        PROJECT,
        { version: 2, customFields: { [extra.project]: 1 } },
        "manager",
      ),
    );
    expect(byManager).toMatchObject({
      version: 3,
      customFields: { [extra.project]: 1 },
    });
    const emptied = await ok(
      await send(
        "PATCH",
        PROJECT,
        { version: 3, name: "A2", customFields: { [extra.project]: null } },
        "manager",
      ),
    );
    expect(emptied).toMatchObject({ version: 4, name: "A2", customFields: {} });
  });

  it("are all of the project that an editor changes", async () => {
    const { version } = await ok(
      await send("PATCH", PROJECT, {
        version: Number(
          psql(
            "postgres",
            `SELECT version FROM app.project WHERE id = '${project}'`,
          ),
        ),
        customFields: { [extra.project]: 8 },
      }),
    );
    const before = state();
    const customFields = { [extra.project]: 9 };
    for (const change of [
      { name: "Fremd" },
      { archived: true },
      { sharing: "managers" },
      { name: "Fremd", customFields },
      { archived: true, customFields },
      { sharing: "managers", customFields },
    ]) {
      await refusal(
        await send("PATCH", PROJECT, { version, ...change }),
        403,
        "forbidden",
      );
    }
    await refusal(
      await send("PATCH", `/api/v1/projects/${siblingProject}`, {
        version: 1,
        customFields,
      }),
      403,
      "forbidden",
    );
    await refusal(
      await send("PATCH", `/api/v1/projects/${foreignProject}`, {
        version: 1,
        customFields,
      }),
      404,
      "not_found",
    );
    const response = await fetch(new URL(PROJECT, baseUrl), {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${readOnly.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ version, customFields }),
    });
    await refusal(response, 403, "token_read_only");
    expect(state()).toBe(before);

    // The database holds the same line.
    for (const set of [
      "name = 'Fremd'",
      "archived_at = now()",
      "version = version + 1",
      "sharing = 'managers'",
      "created_at = now()",
    ]) {
      expect(
        as("editor", `UPDATE project SET ${set} WHERE id = '${project}';`),
        set,
      ).toContain("row-level security");
    }
    as("editor", `DELETE FROM project WHERE id = '${project}';`);
    for (const [workspace, id, definition] of [
      [ws.own, siblingProject, extra.unbound],
      [ws.other, foreignProject, extra.foreign],
    ]) {
      as("editor", `DELETE FROM field_value WHERE project_id = '${id}';`);
      as("editor", `UPDATE project SET name = 'Fremd' WHERE id = '${id}';`);
      as("editor", `SELECT app.count_project_version('${id}');`);
      expect(
        as(
          "editor",
          `INSERT INTO field_value (workspace_id, definition_id, type, project_id, text_value)
           VALUES ('${workspace}', '${definition}', 'text', '${id}', 'X');`,
        ),
      ).toContain("row-level security");
    }
    expect(state()).toBe(before);
  });
});

describe("filter and sort", () => {
  const list = async (query: Record<string, string>, who: Name = "editor") =>
    ok<Page>(
      await get(
        `${TASKS}?${new URLSearchParams({ fields: "title", limit: "100", ...query })}`,
        who,
      ),
    );
  const titles = async (query: Record<string, string>) =>
    (await list(query)).data.map(({ title }) => title);

  beforeAll(async () => {
    psql("postgres", `DELETE FROM app.task WHERE workspace_id = '${ws.own}'`);
    // All tests of this file together exceed the limit of the editor's token.
    psql("postgres", resetRateLimit);
    await create("eins", {
      [field.text]: "b",
      [field.number]: 10,
      [field.date]: "2027-01-02",
      [field.checkbox]: true,
      [field.single_select]: option.b,
      [field.multi_select]: [several.b],
      [field.person]: ids.reader,
    });
    await create("zwei", {
      [field.text]: "A",
      [field.number]: 9.5,
      [field.date]: "1969-12-31",
      [field.checkbox]: false,
      [field.single_select]: option.a,
      [field.multi_select]: [several.b, several.a],
      [field.person]: ids.editor,
    });
    await create("leer");
  });

  it("filters by every type", async () => {
    for (const [type, value, expected] of [
      ["text", "b", ["eins"]],
      ["number", 9.5, ["zwei"]],
      ["number", 0, []],
      ["date", "2027-01-02", ["eins"]],
      ["checkbox", false, ["zwei"]],
      ["checkbox", null, ["leer"]],
      ["checkbox", [false, null], ["zwei", "leer"]],
      ["single_select", [option.a, option.b], ["eins", "zwei"]],
      ["single_select", option.old, []],
      ["multi_select", several.a, ["zwei"]],
      ["multi_select", [several.b], ["eins", "zwei"]],
      ["person", ids.reader, ["eins"]],
      ["person", randomUUID(), []],
    ] as const) {
      const customFields = JSON.stringify({ [field[type]]: value });
      expect(await titles({ customFields }), customFields).toEqual(expected);
    }
    expect(
      await titles({
        customFields: JSON.stringify({
          [field.multi_select]: several.b,
          [field.checkbox]: true,
        }),
        statusCategory: "open",
      }),
    ).toEqual(["eins"]);
  }, 30_000);

  it("sorts by every type, empty ones last, also across pages", async () => {
    for (const type of types) {
      for (const order of ["asc", "desc"]) {
        const seen: unknown[] = [];
        let cursor: string | null = null;
        do {
          const page: Page = await list({
            sort: `customFields.${field[type]}`,
            order,
            limit: "1",
            ...(cursor ? { cursor } : {}),
          });
          seen.push(...page.data.map(({ title }) => title));
          cursor = page.nextCursor;
        } while (cursor);
        expect(seen, `${type} ${order}`).toEqual([
          ...(order === "asc" ? ["zwei", "eins"] : ["eins", "zwei"]),
          "leer",
        ]);
      }
    }
  }, 30_000);

  it("refuses unknown fields, wrong types and a foreign cursor", async () => {
    const refused = async (query: Record<string, string>) =>
      (
        await refusal(
          await get(`${TASKS}?${new URLSearchParams(query)}`),
          400,
          "invalid_request",
        )
      ).field;
    for (const filter of [
      "x",
      "[]",
      JSON.stringify({ [field.number]: "1" }),
      JSON.stringify({ [field.single_select]: several.a }),
      JSON.stringify({ [extra.unbound]: "x" }),
      JSON.stringify({ [extra.foreign]: "x" }),
    ]) {
      expect(await refused({ customFields: filter }), filter).toMatch(
        /^customFields/,
      );
    }
    for (const id of ["x", extra.unbound, extra.foreign]) {
      expect(await refused({ sort: `customFields.${id}` })).toBe("sort");
    }
    const sort = `customFields.${field.number}`;
    const cursor = Buffer.from(
      JSON.stringify({ sort, order: "asc", key: "x", id: randomUUID() }),
    ).toString("base64url");
    expect(await refused({ sort, cursor })).toBe("cursor");
  });
});

describe("rights", () => {
  it("a reader reads but sets nothing, others see nothing", async () => {
    const task = await create("Rechte", { [field.text]: "geheim" });
    const before = state();
    const body = { version: 1, customFields: { [field.text]: "X" } };
    expect(
      (await ok(await get(taskUrl(task.id), "reader"))).customFields[
        field.text
      ],
    ).toBe("geheim");
    await refusal(
      await send("PATCH", taskUrl(task.id), body, "reader"),
      403,
      "forbidden",
    );
    for (const who of ["plain", "outsider"] as const) {
      await refusal(await get(taskUrl(task.id), who), 404, "not_found");
      await refusal(
        await get(
          `${TASKS}?customFields=${encodeURIComponent(JSON.stringify({ [field.text]: "geheim" }))}`,
          who,
        ),
        404,
        "not_found",
      );
      await refusal(
        await send("PATCH", taskUrl(task.id), body, who),
        404,
        "not_found",
      );
      await refusal(await send("PATCH", PROJECT, body, who), 404, "not_found");
    }

    // The database holds the same line.
    const insert = (column: "task_id" | "project_id", id: string) =>
      `INSERT INTO field_value (workspace_id, definition_id, type, ${column}, text_value) VALUES ('${ws.own}', '${extra.unbound}', 'text', '${id}', 'X');`;
    const seen = `SELECT 'sees ' || count(*) FROM field_value WHERE workspace_id = '${ws.own}';`;
    for (const n of ["plain", "outsider"] as const) {
      expect(as(n, seen), n).toContain("sees 0");
    }
    for (const n of ["reader", "commenter", "plain", "outsider"] as const) {
      as(n, `DELETE FROM field_value WHERE workspace_id = '${ws.own}';`);
      expect(as(n, insert("task_id", task.id)), n).toContain(
        "row-level security",
      );
      expect(as(n, insert("project_id", project)), n).toContain(
        "row-level security",
      );
      as(n, `SELECT app.count_project_version('${project}');`);
    }
    expect(state()).toBe(before);
  });
});

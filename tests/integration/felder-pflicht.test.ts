import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { formOf, postForm, valueFormOf } from "./forms";
import {
  baseUrl,
  compose,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// Required fields of tasks in one and in several projects. Everything is created and removed with
// SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "both", // manages both projects
  "editor", // edits the first project, does not see the second one
  "reader", // reads the first project
  "commenter", // comments in the first project
  "plain", // member of the workspace without a project
  "outsider", // admin of another workspace, manages a project there
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const limited = createApiTokenValue(); // of both, for the first project only
const ws = { own: randomUUID(), other: randomUUID() };
const projects = { a: randomUUID(), b: randomUUID(), foreign: randomUUID() };
const HIDDEN_NAME = `Geheim ${run}`; // of project b
const field = {
  number: randomUUID(),
  checkbox: randomUUID(),
  text: randomUUID(),
  several: randomUUID(),
  release: randomUUID(), // a select that belongs to project b alone
};
const option = {
  yes: randomUUID(),
  old: randomUUID(), // inactive
  one: randomUUID(), // of the field several
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");
let cookie = ""; // of the editor

type Missing = {
  id: string;
  name: string;
  type: string;
  options: { id: string; name: string; active: boolean }[] | null;
  projects: { id: string; name: string }[];
  hiddenProject: boolean;
};
type Task = {
  id: string;
  title: string;
  version: number;
  status: string;
  statusCategory: string;
  customFields: Record<string, unknown>;
  projects: { id: string }[];
  hiddenProjects: number;
  incomplete: boolean;
  missingFields: Missing[];
};
type Who = Name | "limited";

/** Whoever does not see the second project never gets its name or id. */
async function withoutSecret(response: Response, who: Who) {
  if (who !== "both") {
    const body = await response.clone().text();
    expect(body).not.toContain(projects.b);
    expect(body).not.toContain(HIDDEN_NAME);
  }
  return response;
}
const request = async (
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  who: Who = "editor",
  body?: object,
  headers: Record<string, string> = {},
) =>
  withoutSecret(
    await fetch(new URL(url, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${(who === "limited" ? limited : tokens[who]).token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    }),
    who,
  );
async function ok<T = Task>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(
  response: Response,
  status = 409,
  code = "required_fields_missing",
) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error as { message: string; field?: string; next: string };
}

const TASKS = `/api/v1/projects/${projects.a}/tasks`;
const url = (task: { id: string }) => `/api/v1/tasks/${task.id}`;
const read = async (task: { id: string }, who: Who = "editor") =>
  ok(await request("GET", url(task), who));
const create = async (more: object = {}, who: Who = "both") =>
  ok(await request("POST", TASKS, who, { title: "Pflicht", ...more }), 201);
const link = (task: Task) => `${url(task)}/projects/${projects.b}`;
const share = async (task: Task) =>
  ok(await request("PUT", link(task), "both", { version: task.version }));
const createShared = async (more?: object) => share(await create(more));
const patch = (task: Task, change: object, who: Who = "editor") =>
  request("PATCH", url(task), who, { version: task.version, ...change });
const change = async (task: Task, more: object, who?: Who) =>
  ok(await patch(task, more, who));
const status = { open: "", done: "", accepted: "", discarded: "" };

const bindSql = (
  project: "a" | "b",
  id: string,
  {
    required = true,
    preset = null,
    target = "task",
  }: { required?: boolean; preset?: unknown; target?: string } = {},
) =>
  `INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required, default_value)
   VALUES ('${ws.own}', '${projects[project]}', '${id}', '${target}', 1, ${required},
           ${preset === null ? "NULL" : `'${JSON.stringify(preset)}'`})`;
const bind = (...input: Parameters<typeof bindSql>) =>
  psql("postgres", bindSql(...input));
const missing = (task: Task) => task.missingFields.map(({ id }) => id);

const state = () =>
  psql(
    "postgres",
    `SELECT (SELECT coalesce(string_agg(t::text, ';' ORDER BY id), '') FROM app.task t WHERE workspace_id = '${ws.own}')
         || (SELECT coalesce(string_agg(v::text, ';' ORDER BY id), '') FROM app.field_value v WHERE workspace_id = '${ws.own}')
         || (SELECT count(*) FROM app.task_project WHERE workspace_id = '${ws.own}')`,
  );
/** One transaction of the runtime role for the account, without the code of the app. */
const as = (n: Name, sql: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true);
${sql}
COMMIT;`,
  );

const forgetRequests = `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));`;

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  cookie = `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-pflicht-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.editor}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Pflicht 1 ${run}'), ('${ws.other}', 'Pflicht 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .map((n) =>
      n === "outsider"
        ? `('${ws.other}', '${ids[n]}', ${role("admin")})`
        : `('${ws.own}', '${ids[n]}', ${role("member")})`,
    )
    .join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects.a}', '${ws.own}', 'A'), ('${projects.b}', '${ws.own}', '${HIDDEN_NAME}'), ('${projects.foreign}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${projects.a}', '${ws.own}', '${ids.both}', ${role("project_manager")}),
  ('${projects.b}', '${ws.own}', '${ids.both}', ${role("project_manager")}),
  ('${projects.a}', '${ws.own}', '${ids.editor}', ${role("project_editor")}),
  ('${projects.a}', '${ws.own}', '${ids.reader}', ${role("project_viewer")}),
  ('${projects.a}', '${ws.own}', '${ids.commenter}', ${role("project_commenter")}),
  ('${projects.foreign}', '${ws.other}', '${ids.outsider}', ${role("project_manager")});
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES
  ('${field.number}', '${ws.own}', NULL, 'Aufwand', 'number'),
  ('${field.checkbox}', '${ws.own}', NULL, 'Geprüft', 'checkbox'),
  ('${field.text}', '${ws.own}', NULL, 'Kunde', 'text'),
  ('${field.several}', '${ws.own}', NULL, 'Themen', 'multi_select'),
  ('${field.release}', '${ws.own}', '${projects.b}', 'Freigabe', 'single_select');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position, active) VALUES
  ('${option.yes}', '${ws.own}', '${field.release}', 'Erteilt', 'red', 1, true),
  ('${option.old}', '${ws.own}', '${field.release}', 'Alt', 'red', 2, false),
  ('${option.one}', '${ws.own}', '${field.several}', 'Eins', 'red', 1, true);
INSERT INTO app.task_status (workspace_id, name, position, category) VALUES ('${ws.own}', 'Abgenommen', 9, 'done');
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${names.map((n) => `('${ids[n]}', 'pflicht ${run}', '${tokens[n].hash}', 'p', NULL, NULL)`).join(",")},
  ('${ids.both}', 'pflicht limited ${run}', '${limited.hash}', 'p', '{}', '{${projects.a}}');`,
  );
  expect(out).not.toContain("ERROR");
  for (const [key, name] of [
    ["open", "Offen"],
    ["done", "Erledigt"],
    ["accepted", "Abgenommen"],
    ["discarded", "Verworfen"],
  ] as const) {
    status[key] = psql(
      "postgres",
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND name = '${name}'`,
    );
  }
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `${forgetRequests}
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.field_value WHERE workspace_id = '${ws.own}';`,
  );
  expect(out).toBe("left 0");
});

// Each test starts without required fields.
beforeEach(() => {
  const out = psqlSession(
    "postgres",
    `${forgetRequests}
DELETE FROM app.project_field WHERE workspace_id = '${ws.own}';
UPDATE app.field_definition SET archived = false WHERE workspace_id = '${ws.own}' AND archived;`,
  );
  expect(out).toBe("");
});

describe("a field that only a hidden project requires", () => {
  const release = {
    id: field.release,
    name: "Freigabe",
    type: "single_select",
    options: [
      { id: option.yes, name: "Erteilt", active: true },
      { id: option.old, name: "Alt", active: false },
    ],
  };

  it("is named without the project, can be filled in and then lets the task be done", async () => {
    bind("b", field.release);
    const { id } = await createShared();
    const task = await read({ id });
    expect(task).toMatchObject({
      incomplete: true,
      missingFields: [{ ...release, projects: [], hiddenProject: true }],
      hiddenProjects: 1,
    });
    const before = state();
    const error = await refusal(await patch(task, { status: status.done }));
    expect(error.field).toBe("status");
    expect(error.message).toContain(
      `"Freigabe" (customFields.${field.release}, required in a further project)`,
    );
    expect(error.next).toContain("customFields");
    for (const value of [option.old, option.one, "x"]) {
      const refused = await refusal(
        await patch(task, { customFields: { [field.release]: value } }),
        400,
        "invalid_request",
      );
      expect(refused.field).toBe(`customFields.${field.release}`);
    }
    expect(state()).toBe(before);

    const filled = await change(task, {
      customFields: { [field.release]: option.yes },
    });
    expect(filled).toMatchObject({ incomplete: false, missingFields: [] });
    // What was filled in can also be corrected.
    const emptied = await change(filled, {
      customFields: { [field.release]: null },
    });
    expect(emptied.incomplete).toBe(true);
    const done = await change(emptied, {
      status: status.done,
      customFields: { [field.release]: option.yes },
    });
    expect(done).toMatchObject({
      statusCategory: "done",
      customFields: { [field.release]: option.yes },
    });
  });

  it("names the projects to whoever sees them, not to a token without them", async () => {
    const b = { id: projects.b, name: HIDDEN_NAME };
    const a = { id: projects.a, name: "A" };
    bind("b", field.release);
    bind("a", field.text);
    bind("b", field.text);
    const task = await createShared();
    expect(task.missingFields).toEqual([
      { ...release, projects: [b], hiddenProject: false },
      {
        id: field.text,
        name: "Kunde",
        type: "text",
        options: null,
        projects: [a, b],
        hiddenProject: false,
      },
    ]);
    const error = await refusal(
      await patch(task, { status: status.done }, "both"),
    );
    expect(error.message).toContain(`required in "A", "${HIDDEN_NAME}"`);
    for (const who of ["limited", "editor", "reader"] as const) {
      const seen = await read(task, who);
      expect(seen.missingFields, who).toMatchObject([
        { id: field.release, projects: [], hiddenProject: true },
        { id: field.text, projects: [a], hiddenProject: true },
      ]);
    }
    await refusal(await patch(task, { status: status.done }, "limited"));
    // The same in a list, for every task on its own.
    const other = await create();
    const page = await ok<{ data: Task[] }>(
      await request("GET", `${TASKS}?fields=id,missingFields&limit=100`),
    );
    const listed = (id: string) =>
      page.data.find((entry) => entry.id === id)!.missingFields;
    expect(listed(task.id)).toEqual((await read(task)).missingFields);
    expect(listed(other.id)).toMatchObject([
      { id: field.text, projects: [a], hiddenProject: false },
    ]);
  });

  it("is no longer required once the task leaves the project, and its value stays", async () => {
    bind("b", field.release);
    bind("b", field.text);
    let task = await createShared();
    task = await change(task, { customFields: { [field.text]: "ACME" } });
    expect(missing(task)).toEqual([field.release]);
    await ok(
      await request("DELETE", link(task), "both", undefined, {
        "If-Match": String(task.version),
      }),
    );
    task = await read(task);
    expect(task).toMatchObject({
      incomplete: false,
      missingFields: [],
      customFields: { [field.text]: "ACME" },
    });
    await change(task, { status: status.done });
  });

  it("opens nothing else about the project", async () => {
    bind("b", field.release, { required: false });
    bind("b", field.text, { required: false });
    const task = await createShared();
    for (const customFields of [
      { [field.release]: option.yes },
      { [field.text]: "x" },
    ]) {
      await refusal(
        await patch(task, { customFields }),
        400,
        "invalid_request",
      );
    }
    psql(
      "postgres",
      `UPDATE app.project_field SET required = true WHERE workspace_id = '${ws.own}'`,
    );
    const { data } = await ok<{ data: { id: string }[] }>(
      await request("GET", `/api/v1/workspaces/${ws.own}/fields?limit=100`),
    );
    expect(data.map(({ id }) => id)).not.toContain(field.release);
    await refusal(
      await request(
        "GET",
        `/api/v1/workspaces/${ws.own}/fields/${field.release}/options`,
      ),
      404,
      "not_found",
    );
  });
});

describe("the status of a task", () => {
  it("is refused alike by PATCH and batch, except to discard", async () => {
    bind("a", field.number);
    const task = await create();
    const before = state();
    const single = await refusal(await patch(task, { status: status.done }));
    const operation = (more: object) => ({
      method: "PATCH",
      path: url(task),
      body: { version: task.version, ...more },
    });
    const send = async (operations: object[]) =>
      (
        await ok<{ results: { status: number; body: { error?: object } }[] }>(
          await request("POST", "/api/v1/batch", "editor", { operations }),
        )
      ).results;
    const [refused] = await send([operation({ status: status.accepted })]);
    expect(refused!.status).toBe(409);
    expect(refused!.body.error).toEqual(single);
    expect(state()).toBe(before);

    // One after the other in one group: filled in first, then done.
    const results = await send([
      {
        atomic: true,
        operations: [
          operation({ customFields: { [field.number]: 1 } }),
          {
            ...operation({}),
            body: { version: task.version + 1, status: status.done },
          },
        ],
      },
    ]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);

    const other = await create();
    expect(await change(other, { status: status.discarded })).toMatchObject({
      statusCategory: "discarded",
      incomplete: true,
    });
  });

  it("is judged by the values after the change", async () => {
    bind("a", field.number);
    const task = await create();
    await refusal(
      await patch(task, {
        status: status.done,
        customFields: { [field.number]: null },
      }),
    );
    const filled = await change(task, { customFields: { [field.number]: 3 } });
    await refusal(
      await patch(filled, {
        status: status.done,
        customFields: { [field.number]: null },
      }),
    );
    await change(filled, { status: status.done });
    await change(await create(), {
      status: status.done,
      customFields: { [field.number]: 3 },
    });
  });

  it("stays done when a field becomes required later", async () => {
    let task = await change(await create(), { status: status.done });
    const open = await create();
    bind("a", field.number);
    task = await read(task);
    expect(task).toMatchObject({ statusCategory: "done", incomplete: true });
    expect((await read(open)).incomplete).toBe(true);
    // From one status of the category to another one is no step into it.
    task = await change(task, { status: status.accepted });
    task = await change(task, { title: "Weiter" });
    expect(task.status).toBe(status.accepted);
    task = await change(task, { status: status.open });
    await refusal(await patch(task, { status: status.done }));
  });

  it("cannot be done from the start either, also below another task", async () => {
    const parent = await create();
    bind("a", field.number);
    const before = state();
    const body = { title: "Fertig", status: status.done };
    for (const path of [TASKS, `${url(parent)}/subtasks`]) {
      const error = await refusal(await request("POST", path, "editor", body));
      expect(error.message).toContain(
        `"Aufwand" (customFields.${field.number}, required in "A")`,
      );
    }
    expect(state()).toBe(before);
    for (const path of [TASKS, `${url(parent)}/subtasks`]) {
      const made = await ok(
        await request("POST", path, "editor", {
          ...body,
          customFields: { [field.number]: 0 },
        }),
        201,
      );
      expect(made.statusCategory).toBe("done");
    }
    psql(
      "postgres",
      `UPDATE app.project_field SET default_value = '2' WHERE workspace_id = '${ws.own}'`,
    );
    expect((await create(body)).customFields).toEqual({ [field.number]: 2 });
  });

  it("and a further project at the same time exclude each other", async () => {
    bind("b", field.release);
    const task = await create();
    const answers = await Promise.all([
      request("PUT", link(task), "both", { version: task.version }),
      patch(task, { status: status.done }),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const after = await read(task, "both");
    expect(after.projects.length === 2).toBe(after.statusCategory === "open");
  });

  it("does not wait for a requirement that is not there yet", async () => {
    const task = await create();
    const session = psqlConnection("postgres");
    let output = "";
    session.stdout!.on("data", (chunk) => (output += String(chunk)));
    session.stdin!.write(
      `BEGIN; ${bindSql("a", field.number)}; SELECT 'bound';\n`,
    );
    try {
      await waitFor(
        async () => output,
        (text) => text.includes("bound"),
        10_000,
        50,
      );
      await change(task, { status: status.done });
    } finally {
      session.stdin!.end("COMMIT; SELECT 'committed';\n");
    }
    await waitFor(
      async () => output,
      (text) => text.includes("committed"),
      10_000,
      50,
    );
    expect(await read(task)).toMatchObject({
      statusCategory: "done",
      incomplete: true,
    });
  });
});

describe("what fills a required field", () => {
  it("is every value, also 0 and false, but not an empty one", async () => {
    for (const id of [
      field.number,
      field.checkbox,
      field.text,
      field.several,
    ]) {
      bind("a", id);
    }
    const task = await create();
    expect(missing(task).sort()).toEqual(
      [field.number, field.checkbox, field.text, field.several].sort(),
    );
    const zero = await change(task, {
      customFields: {
        [field.number]: 0,
        [field.checkbox]: false,
        [field.text]: "  ",
        [field.several]: [],
      },
    });
    // By name.
    expect(missing(zero)).toEqual([field.text, field.several]);
    await refusal(await patch(zero, { status: status.done }));
    await change(zero, {
      status: status.done,
      customFields: { [field.text]: "x", [field.several]: [option.one] },
    });
  });

  it("is not needed for an archived field and for a field of the project itself", async () => {
    bind("a", field.number);
    bind("a", field.text, { target: "project" });
    const task = await create();
    expect(missing(task)).toEqual([field.number]);
    psql(
      "postgres",
      `UPDATE app.field_definition SET archived = true WHERE id = '${field.number}'`,
    );
    const archived = await read(task);
    expect(archived).toMatchObject({ incomplete: false, missingFields: [] });
    await change(archived, { status: status.done });
    await create({ status: status.done });
  });
});

describe("default values of several projects", () => {
  it("apply when they agree, and stay out when they differ", async () => {
    const parent = await createShared();
    bind("a", field.text, { preset: "gleich" });
    bind("b", field.text, { preset: "gleich" });
    bind("a", field.number, { preset: 5 });
    bind("b", field.number);
    bind("a", field.checkbox, { preset: true });
    bind("b", field.checkbox, { preset: false });
    bind("a", field.several, { preset: [option.one] });
    bind("b", field.several, { preset: [option.one] });
    const below = async (more: object = {}, who: Who = "both") =>
      ok(
        await request("POST", `${url(parent)}/subtasks`, who, {
          title: "Unter",
          ...more,
        }),
        201,
      );
    const agreed = {
      [field.text]: "gleich",
      [field.number]: 5,
      [field.several]: [option.one],
    };
    const task = await below();
    expect(task.projects).toHaveLength(2);
    expect(task.customFields).toEqual(agreed);
    expect(missing(task)).toEqual([field.checkbox]);
    // What is entered decides.
    expect(
      (await below({ customFields: { [field.checkbox]: false } })).customFields,
    ).toEqual({ ...agreed, [field.checkbox]: false });
    // The editor creates it in the first project alone, whose default value then counts.
    const alone = await below({}, "editor");
    expect(alone).toMatchObject({ hiddenProjects: 0, incomplete: false });
    expect(alone.customFields).toEqual({ ...agreed, [field.checkbox]: true });
  });

  it("do not come with a later assignment", async () => {
    bind("b", field.number, { preset: 5 });
    const task = await share(await create());
    expect(task.customFields).toEqual({});
    expect(missing(task)).toEqual([field.number]);
  });
});

describe("the filter", () => {
  const list = async (query: string, who: Who = "editor") =>
    (
      await ok<{ data: Task[] }>(
        await request("GET", `${TASKS}?limit=100&fields=id&${query}`, who),
      )
    ).data.map(({ id }) => id);
  const count = async (query: string) =>
    (
      await ok<{ data: { count: number }[] }>(
        await request(
          "GET",
          `/api/v1/projects/${projects.a}/task-counts?groupBy=status&${query}`,
        ),
      )
    ).data.reduce((sum, group) => sum + group.count, 0);

  it("follows value, requirement, field and projects at once, in list and counts", async () => {
    psql("postgres", `DELETE FROM app.task WHERE workspace_id = '${ws.own}'`);
    const other = await create();
    let task = await create();
    const expectIncomplete = async (incomplete: boolean, step: string) => {
      const expected = incomplete ? [task.id] : [];
      const rest = incomplete ? [other.id] : [other.id, task.id];
      expect(await list("incomplete=true"), step).toEqual(expected);
      expect(await list("incomplete=false"), step).toEqual(rest);
      expect(await count("incomplete=true"), step).toBe(expected.length);
      expect(await count("incomplete=false"), step).toBe(rest.length);
      task = await read(task);
      expect(task.incomplete, step).toBe(incomplete);
    };
    await expectIncomplete(false, "nothing required");
    bind("b", field.number);
    await expectIncomplete(false, "required elsewhere");
    task = await share(task);
    await expectIncomplete(true, "in the project");
    task = await change(task, { customFields: { [field.number]: 0 } });
    await expectIncomplete(false, "filled");
    task = await change(task, { customFields: { [field.number]: null } });
    await expectIncomplete(true, "emptied");
    psql(
      "postgres",
      `UPDATE app.project_field SET required = false WHERE workspace_id = '${ws.own}'`,
    );
    await expectIncomplete(false, "optional");
    psql(
      "postgres",
      `UPDATE app.project_field SET required = true WHERE workspace_id = '${ws.own}'`,
    );
    await expectIncomplete(true, "required again");
    psql(
      "postgres",
      `UPDATE app.field_definition SET archived = true WHERE id = '${field.number}'`,
    );
    await expectIncomplete(false, "archived");
    psql(
      "postgres",
      `UPDATE app.field_definition SET archived = false WHERE id = '${field.number}'`,
    );
    await expectIncomplete(true, "back");
    expect(await list("incomplete=true&statusCategory=done")).toEqual([]);
    await ok(
      await request("DELETE", link(task), "both", undefined, {
        "If-Match": String(task.version),
      }),
    );
    await expectIncomplete(false, "out of the project");
    await refusal(
      await request("GET", `${TASKS}?incomplete=maybe`),
      400,
      "invalid_request",
    );
  });
});

describe("rights", () => {
  it("readers see what is missing and change nothing, others see nothing", async () => {
    bind("a", field.number);
    bind("b", field.release);
    const task = await createShared();
    const before = state();
    for (const who of ["reader", "commenter"] as const) {
      expect(missing(await read(task, who)), who).toEqual([
        field.number,
        field.release,
      ]);
      for (const more of [
        { status: status.done },
        { customFields: { [field.release]: option.yes } },
      ]) {
        await refusal(await patch(task, more, who), 403, "forbidden");
      }
    }
    for (const who of ["plain", "outsider"] as const) {
      await refusal(await request("GET", url(task), who), 404, "not_found");
      await refusal(
        await request("GET", `${TASKS}?incomplete=true`, who),
        404,
        "not_found",
      );
      await refusal(
        await patch(task, { status: status.done }, who),
        404,
        "not_found",
      );
    }
    expect(state()).toBe(before);
  });

  it("hold in the database", async () => {
    bind("b", field.release);
    const task = await createShared();
    const required = `SELECT 'required ' || coalesce(project_id::text, 'hidden') || ' ' || missing
      FROM app.required_task_fields(ARRAY['${task.id}']::uuid[]);`;
    const incomplete = `SELECT 'incomplete' FROM app.incomplete_tasks('${projects.a}') AS id WHERE id = '${task.id}';`;
    const definition = `SELECT 'sees ' || count(*) FROM field_definition WHERE id = '${field.release}';
SELECT 'options ' || count(*) FROM field_option WHERE definition_id = '${field.release}';`;
    const asked = `SELECT set_config('buketz.required_fields_of', '{${task.id}}', true);
${definition}`;
    expect(as("both", required)).toContain(`required ${projects.b} true`);
    const editor = as("editor", required + incomplete);
    expect(editor).toContain("required hidden true");
    expect(editor).toContain("incomplete");
    expect(as("editor", definition)).toContain("sees 0");
    const shown = as("editor", asked);
    expect(shown).toContain("sees 1");
    expect(shown).toContain("options 2");
    for (const n of ["plain", "outsider"] as const) {
      const out = as(n, required + incomplete + asked);
      expect(out, n).not.toContain("required ");
      expect(out, n).not.toContain("incomplete");
      expect(out, n).toContain("sees 0");
      expect(out, n).toContain("options 0");
    }
    expect(
      as("editor", "SELECT count(*) FROM app.task_requirements();"),
    ).toContain("permission denied for function task_requirements");
    // In the trash it is hidden like everywhere.
    psql(
      "postgres",
      `UPDATE app.task SET deleted_at = now() WHERE id = '${task.id}'`,
    );
    expect(as("editor", required + incomplete)).not.toMatch(
      /required|incomplete/,
    );
  });
});

describe("the page of a task", () => {
  const LIST = `/workspaces/${ws.own}/projekte/${projects.a}`;
  const SAVED = 'data-save="confirmed"';
  const html = async (response: Response) => {
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain(HIDDEN_NAME);
    expect(text).not.toContain(projects.b);
    return text;
  };
  const open = async (path: string) =>
    html(await fetch(new URL(path, baseUrl), { headers: { Cookie: cookie } }));

  it("says what is missing and offers to fill it in", async () => {
    bind("b", field.release);
    const title = `Seite ${run}`;
    const task = await createShared({ title });
    const page = `${LIST}/aufgaben/${task.id}`;
    const sent = async (path: string, form: [string, string][], more = {}) =>
      html(await postForm(path, cookie, form, more));
    for (const path of [LIST, page]) {
      const answer = await sent(
        path,
        formOf(await open(path), `Erledigt: ${title}`),
      );
      expect(answer, path).toContain(
        "weil Pflichtfelder leer sind: „Freigabe“ (Pflicht in einem weiteren Projekt). Fülle sie in der Aufgabe aus",
      );
    }
    expect((await read(task)).statusCategory).toBe("open");

    const name = `field.${field.release}`;
    const filled = await sent(page, valueFormOf(await open(page), name), {
      [name]: option.yes,
    });
    expect(filled).toContain(SAVED);
    expect(
      await sent(page, formOf(await open(page), `Erledigt: ${title}`)),
    ).toContain(SAVED);
    expect((await read(task)).statusCategory).toBe("done");
  });
});

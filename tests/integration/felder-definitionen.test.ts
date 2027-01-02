import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Custom fields, their options and their use in projects through the API. Everything is created and
// removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "admin", // admin of the workspace with TOTP, no project membership
  "noTotp", // admin of the workspace without TOTP
  "manager", // member, manages both projects
  "reader", // member, reads the first project
  "plain", // member without a project
  "outsider", // admin with TOTP of another workspace
] as const;
type Name = (typeof names)[number];
const withTotp: readonly Name[] = ["admin", "outsider"];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const limited = createApiTokenValue(); // the manager, for the second project
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Row = { id: string; version: number; [key: string]: unknown };
const FIELDS = `/api/v1/workspaces/${ws.own}/fields`;
const optionsOf = (field: Row) => `${FIELDS}/${field.id}/options`;
const projectFields = (project: string = projects[0]) =>
  `/api/v1/projects/${project}/fields`;

const get = (url: string, token = tokens.manager.token) =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${token}` },
  });
const send = (
  method: "POST" | "PATCH",
  url: string,
  body: object,
  who: Name | { token: string } = "manager",
  key: string = randomUUID(),
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${typeof who === "string" ? tokens[who].token : who.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });
async function ok(response: Response, status = 200): Promise<Row> {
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
const create = async (url: string, body: object, who: Name = "manager") =>
  ok(await send("POST", url, body, who), 201);
const change = async (
  url: string,
  row: Row,
  body: object,
  who: Name = "manager",
) =>
  ok(
    await send(
      "PATCH",
      `${url}/${row.id}`,
      { version: row.version, ...body },
      who,
    ),
  );
const list = async (url: string, who: Name = "manager"): Promise<Row[]> =>
  (await ok(await get(`${url}?limit=100`, tokens[who].token))).data as Row[];
const namesOf = (rows: Row[]) => rows.map(({ name }) => name);
/** Everything about fields in the workspace, to show that a refusal changed nothing. */
const state = () =>
  psql(
    "postgres",
    `SELECT ${["field_definition", "field_option", "project_field"]
      .map(
        (table) =>
          `(SELECT coalesce(string_agg(t::text, ';' ORDER BY id), '') FROM app.${table} t WHERE workspace_id = '${ws.own}')`,
      )
      .join(" || ")}`,
  );

let shared: Row; // single_select of the workspace
let own: Row; // text of the first project

beforeAll(async () => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n.toLowerCase()}-felder-${run}@qatlas-one.test', true, ${withTotp.includes(n)})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${withTotp.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Felder 1 ${run}'), ('${ws.other}', 'Felder 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "admin", "admin"),
    member(ws.own, "noTotp", "admin"),
    member(ws.own, "manager", "member"),
    member(ws.own, "reader", "member"),
    member(ws.own, "plain", "member"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B'), ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(projects[0], ws.own, "manager", "project_manager"),
    projectMember(projects[1], ws.own, "manager", "project_manager"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_manager"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'felder ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.manager}', 'p ${run}', '${limited.hash}', 'p', '{}', '{${projects[1]}}');`,
  );
  expect(out).not.toContain("ERROR");
  shared = await create(
    FIELDS,
    { name: "Phase", type: "single_select" },
    "admin",
  );
  own = await create(FIELDS, {
    name: "  Nur   hier ",
    type: "text",
    projectId: projects[0],
  });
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

describe("rights by scope", () => {
  it("a field of the workspace needs the catalog permission and TOTP", async () => {
    const before = state();
    const body = { name: "X", type: "text" };
    for (const n of ["manager", "reader", "plain"] as const) {
      await refusal(await send("POST", FIELDS, body, n), 403, "forbidden");
    }
    await refusal(
      await send("POST", FIELDS, body, "noTotp"),
      403,
      "totp_required",
    );
    await refusal(
      await send("POST", FIELDS, body, "outsider"),
      404,
      "not_found",
    );
    const edit = { version: 1, name: "Hacked" };
    const url = `${FIELDS}/${shared.id}`;
    const option = { name: "X" };
    for (const [n, status, code] of [
      ["manager", 403, "forbidden"],
      ["noTotp", 403, "totp_required"],
      ["outsider", 404, "not_found"],
    ] as const) {
      await refusal(await send("PATCH", url, edit, n), status, code);
      await refusal(
        await send("POST", optionsOf(shared), option, n),
        status,
        code,
      );
    }
    expect(state()).toBe(before);
  });

  it("a field of a project needs the right to manage that project", async () => {
    expect(own).toEqual({
      id: own.id,
      projectId: projects[0],
      name: "Nur hier",
      description: "",
      type: "text",
      archived: false,
      version: 1,
    });
    const before = state();
    const body = { name: "X", type: "text", projectId: projects[0] };
    await refusal(await send("POST", FIELDS, body, "reader"), 403, "forbidden");
    // Administration of the workspace gives no access to a project.
    for (const n of ["admin", "plain"] as const) {
      const error = await refusal(
        await send("POST", FIELDS, body, n),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("projectId");
    }
    await refusal(
      await send("POST", FIELDS, { ...body, projectId: foreignProject }),
      400,
      "invalid_request",
    );
    const url = `${FIELDS}/${own.id}`;
    const edit = { version: 1, name: "Hacked" };
    await refusal(await send("PATCH", url, edit, "reader"), 403, "forbidden");
    for (const who of ["admin", "plain", limited] as const) {
      await refusal(await send("PATCH", url, edit, who), 404, "not_found");
    }
    expect(state()).toBe(before);
  });

  it("the use in a project needs the right to manage it", async () => {
    const before = state();
    const body = { fieldId: shared.id };
    await refusal(
      await send("POST", projectFields(), body, "reader"),
      403,
      "forbidden",
    );
    for (const who of ["admin", "plain", "outsider", limited] as const) {
      await refusal(
        await send("POST", projectFields(), body, who),
        404,
        "not_found",
      );
    }
    expect(state()).toBe(before);
  });

  it("lists show only what the account may see", async () => {
    expect(namesOf(await list(FIELDS))).toEqual(["Nur hier", "Phase"]);
    expect(namesOf(await list(FIELDS, "reader"))).toEqual([
      "Nur hier",
      "Phase",
    ]);
    for (const n of ["admin", "plain"] as const) {
      expect(namesOf(await list(FIELDS, n)), n).toEqual(["Phase"]);
    }
    for (const n of ["admin", "plain", "outsider"] as const) {
      await refusal(
        await get(projectFields(), tokens[n].token),
        404,
        "not_found",
      );
      await refusal(
        await get(optionsOf(own), tokens[n].token),
        404,
        "not_found",
      );
    }
    await refusal(await get(FIELDS, tokens.outsider.token), 404, "not_found");
  });

  it("holds in the database as well", () => {
    const before = state();
    const as = (n: Name, sql: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true);
${sql}
COMMIT;`,
      );
    const write = `UPDATE field_definition SET name = 'Hacked';
UPDATE field_option SET name = 'Hacked';
UPDATE project_field SET required = true;
DELETE FROM project_field;
DELETE FROM field_option;
DELETE FROM field_definition;
INSERT INTO field_definition (workspace_id, name, type) VALUES ('${ws.own}', 'Hacked', 'text');`;
    for (const n of ["reader", "plain", "outsider"] as const) {
      expect(as(n, write), n).toContain("row-level security");
    }
    expect(
      as(
        "outsider",
        "SELECT (SELECT count(*) FROM field_definition) + (SELECT count(*) FROM field_option) + (SELECT count(*) FROM project_field);",
      )
        .split("\n")
        .at(-1),
    ).toBe("0");
    // A field of one project does not reach another one, even for who manages both.
    expect(
      as(
        "manager",
        `INSERT INTO project_field (workspace_id, project_id, definition_id, target, position)
VALUES ('${ws.own}', '${projects[1]}', '${own.id}', 'task', 1);`,
      ),
    ).toContain("row-level security");
    expect(state()).toBe(before);
  });
});

describe("definitions and options", () => {
  it("rename and archive keep the id, the type stays", async () => {
    const field = await create(
      FIELDS,
      { name: "Aufwand", type: "number" },
      "admin",
    );
    const renamed = await change(
      FIELDS,
      field,
      { name: "Kosten", type: "number" },
      "admin",
    );
    expect(renamed).toEqual({ ...field, name: "Kosten", version: 2 });
    const url = `${FIELDS}/${field.id}`;
    const error = await refusal(
      await send("PATCH", url, { version: 2, type: "text" }, "admin"),
      409,
      "conflict",
    );
    expect(error).toMatchObject({
      field: "type",
      next: expect.stringContaining("/conversion"),
    });
    await refusal(
      await send("PATCH", url, { version: 1, name: "Alt" }, "admin"),
      409,
      "version_conflict",
    );
    const archived = await change(FIELDS, renamed, { archived: true }, "admin");
    expect(archived).toEqual({ ...renamed, archived: true, version: 3 });
    await refusal(
      await send("POST", projectFields(), { fieldId: field.id }),
      409,
      "conflict",
    );
    expect(
      await change(FIELDS, archived, { archived: false }, "admin"),
    ).toMatchObject({ archived: false, version: 4 });
  });

  it("describe a field, and an empty text removes it", async () => {
    const field = await create(
      FIELDS,
      { name: "Frist", type: "date", description: "  Bis wann.\nSpätestens. " },
      "admin",
    );
    expect(field.description).toBe("Bis wann.\nSpätestens.");
    const renamed = await change(FIELDS, field, { name: "Termin" }, "admin");
    expect(renamed.description).toBe(field.description);
    const cleared = await change(FIELDS, renamed, { description: "" }, "admin");
    expect(cleared).toEqual({ ...renamed, description: "", version: 3 });
    const before = state();
    const long = "x".repeat(2001);
    for (const response of [
      await send(
        "POST",
        FIELDS,
        { name: "Lang", type: "text", description: long },
        "admin",
      ),
      await send(
        "PATCH",
        `${FIELDS}/${field.id}`,
        { version: 3, description: long },
        "admin",
      ),
    ]) {
      const error = await refusal(response, 400, "invalid_request");
      expect(error.field).toBe("description");
    }
    expect(state()).toBe(before);
  });

  it("options are ordered, recolored and deactivated, never deleted", async () => {
    const url = optionsOf(shared);
    const [a, b, c] = [
      await create(url, { name: "A", color: "red" }, "admin"),
      await create(url, { name: "B" }, "admin"),
      await create(url, { name: "C" }, "admin"),
    ];
    expect(b).toEqual({
      id: b!.id,
      name: "B",
      color: "gray",
      icon: null,
      active: true,
      version: 1,
    });
    const moved = await change(url, c!, { after: a!.id }, "admin");
    expect(namesOf(await list(url))).toEqual(["A", "C", "B"]);
    await change(url, moved, { after: null, color: "teal" }, "admin");
    expect(namesOf(await list(url))).toEqual(["C", "A", "B"]);
    expect(await change(url, b!, { active: false }, "admin")).toEqual({
      ...b,
      active: false,
      version: 2,
    });
    expect((await list(url)).find(({ id }) => id === b!.id)).toMatchObject({
      active: false,
    });
    const removal = await fetch(new URL(`${url}/${b!.id}`, baseUrl), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokens.admin.token}` },
    });
    expect(removal.status).toBe(405);
    // Not reachable through another field, and only select fields have options.
    await refusal(
      await send("PATCH", `${optionsOf(own)}/${a!.id}`, {
        version: 1,
        name: "Hacked",
      }),
      404,
      "not_found",
    );
    await refusal(
      await send("POST", optionsOf(own), { name: "X" }),
      409,
      "conflict",
    );
    expect(await list(optionsOf(own))).toEqual([]);
  });

  it("creates once when the request is repeated", async () => {
    const key = randomUUID();
    const body = { name: "Einmal", type: "date", projectId: projects[1] };
    const answers = await Promise.all(
      [1, 2, 3].map(() => send("POST", FIELDS, body, "manager", key)),
    );
    const texts = await Promise.all(answers.map((a) => a.text()));
    expect(answers.map((a) => a.status)).toEqual([201, 201, 201]);
    expect(new Set(texts).size).toBe(1);
    expect(
      namesOf(await list(FIELDS)).filter((name) => name === "Einmal"),
    ).toHaveLength(1);
  });

  it("pages through definitions, options and the fields of a project", async () => {
    await create(projectFields(), { fieldId: own.id, target: "project" });
    await create(projectFields(), { fieldId: own.id, target: "task" });
    for (const url of [FIELDS, optionsOf(shared), projectFields()]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: Row = await ok(
          await get(`${url}?limit=1${cursor ? `&cursor=${cursor}` : ""}`),
        );
        seen.push(...(page.data as Row[]).map(({ id }) => id));
        cursor = page.nextCursor as string | null;
      } while (cursor && seen.length < 20);
      expect(seen.length).toBeGreaterThan(1);
      expect(seen).toEqual((await list(url)).map(({ id }) => id));
    }
  });
});

describe("fields of a project", () => {
  it("bind with required, default and order", async () => {
    const url = projectFields(projects[1]);
    const options = await list(optionsOf(shared));
    const active = options.find((o) => o.name === "A")!;
    const inactive = options.find((o) => o.name === "B")!;
    const first = await create(url, {
      fieldId: shared.id,
      required: true,
      defaultValue: active.id,
    });
    expect(first).toEqual({
      id: first.id,
      fieldId: shared.id,
      name: "Phase",
      description: "",
      type: "single_select",
      archived: false,
      target: "task",
      required: true,
      alwaysShown: false,
      defaultValue: active.id,
      version: 1,
    });
    await refusal(
      await send("POST", url, { fieldId: shared.id }),
      409,
      "conflict",
    );
    for (const fieldId of [own.id, randomUUID()]) {
      const error = await refusal(
        await send("POST", url, { fieldId }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("fieldId");
    }
    const edit = `${url}/${first.id}`;
    for (const defaultValue of [inactive.id, randomUUID(), 1, [active.id]]) {
      const error = await refusal(
        await send("PATCH", edit, { version: 1, defaultValue }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("defaultValue");
    }
    const relaxed = await change(url, first, { required: false });
    expect(relaxed).toEqual({ ...first, required: false, version: 2 });
    expect(await change(url, relaxed, { defaultValue: null })).toEqual({
      ...relaxed,
      defaultValue: null,
      version: 3,
    });
    await refusal(
      await send("PATCH", edit, { version: 1, required: true }),
      409,
      "version_conflict",
    );
    // A binding is not reachable through another project.
    await refusal(
      await send("PATCH", `${projectFields()}/${first.id}`, {
        version: 3,
        required: true,
      }),
      404,
      "not_found",
    );
    const second = await create(url, {
      fieldId: shared.id,
      target: "project",
    });
    await change(url, second, { after: null });
    expect((await list(url)).map(({ id }) => id)).toEqual([
      second.id,
      first.id,
    ]);
  });

  it("stores a default of every type and refuses a wrong one", async () => {
    const url = projectFields(projects[1]);
    for (const [type, good, bad] of [
      ["text", "Hallo 'Welt'", 1],
      ["number", 0, "0"],
      ["date", "2028-02-29", "2027-02-29"],
      ["checkbox", false, "false"],
      ["person", ids.plain, ids.outsider],
    ] as const) {
      const field = await create(FIELDS, {
        name: `Typ ${type}`,
        type,
        projectId: projects[1],
      });
      const error = await refusal(
        await send("POST", url, { fieldId: field.id, defaultValue: bad }),
        400,
        "invalid_request",
      );
      expect(error.field, type).toBe("defaultValue");
      const bound = await create(url, {
        fieldId: field.id,
        defaultValue: good,
      });
      expect(bound.defaultValue, type).toBe(good);
    }
    const multi = await create(FIELDS, {
      name: "Typ multi",
      type: "multi_select",
      projectId: projects[1],
    });
    const x = await create(optionsOf(multi), { name: "X" });
    const y = await create(optionsOf(multi), { name: "Y" });
    const foreign = (await list(optionsOf(shared)))[0]!;
    await refusal(
      await send("POST", url, {
        fieldId: multi.id,
        defaultValue: [x.id, foreign.id],
      }),
      400,
      "invalid_request",
    );
    const bound = await create(url, {
      fieldId: multi.id,
      defaultValue: [y.id, x.id],
    });
    expect(bound.defaultValue).toEqual([y.id, x.id]);
  });

  it("records changes for who sees the object", async () => {
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const { nextCursor } = await ok(await get(changes));
    const field = await create(FIELDS, {
      name: "Verfolgt",
      type: "single_select",
      projectId: projects[0],
    });
    const option = await create(optionsOf(field), { name: "X" });
    const bound = await create(projectFields(), { fieldId: field.id });
    const visible = await create(
      FIELDS,
      { name: "Alle", type: "text" },
      "admin",
    );
    const seen = async (n: Name) =>
      (
        (await ok(await get(`${changes}?after=${nextCursor}`, tokens[n].token)))
          .data as Row[]
      ).map(({ type, id, projectId }) => [type, id, projectId]);
    const everyone = ["field_definition", visible.id, null];
    expect(await seen("reader")).toEqual([
      ["field_definition", field.id, projects[0]],
      ["field_option", option.id, projects[0]],
      ["project_field", bound.id, projects[0]],
      everyone,
    ]);
    expect(await seen("plain")).toEqual([everyone]);
  });
});

describe("a new field with options", () => {
  it("comes with them in one call, and nothing of it stays when one is wrong", async () => {
    const body = { name: "Mit Werten", type: "single_select" };
    const made = await create(
      FIELDS,
      { ...body, options: [{ name: "Eins" }, { name: "Zwei", color: "red" }] },
      "admin",
    );
    expect(made.options).toMatchObject([
      { name: "Eins", color: "gray" },
      { name: "Zwei", color: "red" },
    ]);
    const before = state();
    for (const wrong of [
      { options: [{ name: "A" }, { name: "B", color: "gold" }] },
      { options: [{ name: "A" }, { name: "a" }] },
      { options: [{ name: "A" }, { name: "  " }] },
      { options: [{ name: "A" }], type: "text" },
      { options: [{ name: "A" }], addToProject: foreignProject },
    ]) {
      await refusal(
        await send("POST", FIELDS, { ...body, ...wrong }, "admin"),
        400,
        "invalid_request",
      );
    }
    await refusal(
      await send("POST", FIELDS, { ...body, uniqueName: true }, "admin"),
      409,
      "conflict",
    );
    expect(state()).toBe(before);
    // Without uniqueName a second field of one name is made as before.
    await create(FIELDS, body, "admin");
  });

  it("options take an icon of the library, change it and lose it", async () => {
    const body = { name: "Mit Symbolen", type: "single_select" };
    const made = await create(
      FIELDS,
      { ...body, options: [{ name: "Eins", icon: "wine" }, { name: "Zwei" }] },
      "admin",
    );
    expect(made.options).toMatchObject([
      { name: "Eins", icon: "wine" },
      { name: "Zwei", icon: null },
    ]);
    const url = optionsOf(made);
    const added = await create(url, { name: "Drei", icon: "rocket" }, "admin");
    expect(added.icon).toBe("rocket");
    // A change of something else keeps the icon.
    const renamed = await change(url, added, { name: "Vier" }, "admin");
    expect(renamed.icon).toBe("rocket");
    const changed = await change(url, renamed, { icon: "wine" }, "admin");
    expect(changed.icon).toBe("wine");
    expect(
      (await change(url, changed, { icon: null }, "admin")).icon,
    ).toBeNull();
    expect((await list(url)).map(({ icon }) => icon)).toEqual([
      "wine",
      null,
      null,
    ]);

    const before = state();
    const first = (await list(url))[0]!;
    for (const response of [
      await send("POST", url, { name: "X", icon: "no-such-icon" }, "admin"),
      await send(
        "PATCH",
        `${url}/${first.id}`,
        { version: 1, icon: "" },
        "admin",
      ),
      await send(
        "POST",
        FIELDS,
        { ...body, options: [{ name: "A", icon: "no-such-icon" }] },
        "admin",
      ),
    ]) {
      const error = await refusal(response, 400, "invalid_request");
      expect(error.field).toBe("icon");
    }
    expect(state()).toBe(before);
  });
});

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CONVERSIONS } from "@/lib/fields/conversion-rules";
import { FIELD_TYPES, type FieldType } from "@/lib/fields/value";
import { createApiTokenValue } from "@/lib/tokens/token";
import { changeCursorAt } from "./change-cursor";
import { actionId, invoke } from "./forms";
import {
  baseUrl,
  compose,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// Converting a custom field to another type. Everything is created and removed with SQL, so the
// stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // owner of the workspace with TOTP, no member of a project
  "admin", // admin of the workspace with TOTP, manages project a, does not see project b
  "noTotp", // the same without TOTP
  "insider", // manages both projects, no rights in the catalog
  "editor", // edits project a
  "plain", // member without a project
  "outsider", // admin with TOTP of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = {
  ...byName(() => createApiTokenValue()),
  readOnly: createApiTokenValue(), // the admin, may only read
  limited: createApiTokenValue(), // the admin, for project a only
};
type Who = keyof typeof tokens;
const ws = { own: randomUUID(), other: randomUUID() };
const projects = { a: randomUUID(), b: randomUUID() };
type Place = keyof typeof projects;
const SECRET = `Geheim-${run}`; // in every name and value the admin must not see
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const sql = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out).not.toContain("ERROR");
  return out;
};
const quote = (value: unknown) => `'${String(value).replace(/'/g, "''")}'`;

const COLUMN: Record<FieldType, string> = {
  text: "text_value",
  number: "number_value",
  date: "date_value",
  checkbox: "boolean_value",
  single_select: "option_id",
  multi_select: "option_ids",
  person: "account_id",
};
const valueSql = (
  owner: { task: string } | { project: string },
  field: Field,
  value: unknown,
) =>
  `INSERT INTO app.field_value (workspace_id, ${"task" in owner ? "task_id" : "project_id"}, definition_id, type, ${COLUMN[field.type]})
   VALUES ('${ws.own}', '${"task" in owner ? owner.task : owner.project}', '${field.id}', '${field.type}',
           ${Array.isArray(value) ? `'{${value.join(",")}}'` : quote(value)});`;

type Field = { id: string; type: FieldType };
type Option = { id: string; name: string; active?: boolean };

/** A field of the workspace, or of project a alone, used by the tasks of both projects. */
function makeField(
  type: FieldType,
  { own = false, options = [] as Option[], archived = false } = {},
): Field {
  const field = { id: randomUUID(), type };
  sql(
    `INSERT INTO app.field_definition (id, workspace_id, project_id, name, type, archived)
  VALUES ('${field.id}', '${ws.own}', ${own ? `'${projects.a}'` : "NULL"}, 'Feld', '${type}', ${archived});
${options
  .map(
    ({ id, name, active = true }, index) =>
      `INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position, active)
  VALUES ('${id}', '${ws.own}', '${field.id}', ${quote(name)}, 'red', ${index + 1}, ${active});`,
  )
  .join("\n")}
${(own ? (["a"] as const) : (["a", "b"] as const)).map((place) => bindSql(field, place)).join("\n")}`,
  );
  return field;
}
const bindSql = (
  field: Field,
  place: Place,
  { target = "task", preset = null as unknown, required = false } = {},
) =>
  `INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required, default_value)
   VALUES ('${ws.own}', '${projects[place]}', '${field.id}', '${target}', 7, ${required},
           ${preset === null ? "NULL" : quote(JSON.stringify(preset))});`;

/** A task, with a value unless it is undefined. */
function makeTask(
  field: Field,
  value?: unknown,
  { place = "a" as Place, title = "Aufgabe", trashed = false } = {},
): string {
  const id = randomUUID();
  sql(
    `BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${id}', '${ws.own}', ${quote(title)}, s.id FROM app.task_status s
   WHERE s.workspace_id = '${ws.own}' AND s.category = 'open' ORDER BY s.position LIMIT 1;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${projects[place]}', '${ws.own}');
${value === undefined ? "" : valueSql({ task: id }, field, value)}
${trashed ? `UPDATE app.task SET deleted_at = now() WHERE id = '${id}';` : ""}
COMMIT;`,
  );
  return id;
}

const request = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  who: Who = "admin",
  body?: object,
  key: string = randomUUID(),
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": key }),
    },
    body: body && JSON.stringify(body),
  });
async function ok<T = Record<string, unknown>>(
  response: Response,
  status = 200,
): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error as { message: string; field?: string; next: string };
}

type Preview = {
  data: {
    target: string;
    id: string;
    name: string;
    value: unknown;
    text: string;
  }[];
  nextCursor: string | null;
  type: FieldType;
  state: string;
  values: Record<
    | "total"
    | "converted"
    | "notConvertible"
    | "hidden"
    | "hiddenNotConvertible",
    number
  >;
  newOptions: { total: number; unnamed: number; names: string[] };
  reactivatedOptions: Preview["newOptions"];
  deactivatedOptions: number;
  defaults: Record<
    "total" | "notConvertible" | "hidden" | "hiddenNotConvertible",
    number
  > & { items: Record<string, unknown>[] };
  notices: { code: string; message: string }[];
};
const FIELDS = `/api/v1/workspaces/${ws.own}/fields`;
const conversionOf = (field: Field) => `${FIELDS}/${field.id}/conversion`;
const preview = async (
  field: Field,
  type: FieldType,
  query = "",
  who: Who = "admin",
) =>
  ok<Preview>(
    await request("GET", `${conversionOf(field)}?type=${type}${query}`, who),
  );
const convert = (field: Field, body: object, who: Who = "admin") =>
  request("POST", conversionOf(field), who, body);
/** Previews and converts, confirming what gets lost. */
async function convertNow(field: Field, type: FieldType) {
  const { state, values } = await preview(field, type);
  return ok<{
    field: { type: string; version: number };
    converted: number;
    emptied: number;
  }>(await convert(field, { type, state, emptied: values.notConvertible }));
}
const optionsOf = async (field: Field) =>
  (
    await ok<{ data: (Option & { version: number })[] }>(
      await request(
        "GET",
        `${FIELDS}/${field.id}/options?limit=100&fields=id,name,active,version`,
      ),
    )
  ).data;
const valueOf = async (task: string, field: Field) =>
  (
    await ok<{ customFields: Record<string, unknown> }>(
      await request("GET", `/api/v1/tasks/${task}`),
    )
  ).customFields[field.id] ?? null;

/** Stored state of a field and of all that carries it, also of what nobody may see. */
const stateOf = (field: Field) =>
  psql(
    "postgres",
    `SELECT (SELECT d::text FROM app.field_definition d WHERE d.id = '${field.id}')
         || (SELECT coalesce(string_agg(o::text, ';' ORDER BY id), '') FROM app.field_option o WHERE definition_id = '${field.id}')
         || (SELECT coalesce(string_agg(b::text, ';' ORDER BY id), '') FROM app.project_field b WHERE definition_id = '${field.id}')
         || (SELECT coalesce(string_agg(v::text, ';' ORDER BY id), '') FROM app.field_value v WHERE definition_id = '${field.id}')
         || (SELECT coalesce(string_agg(t::text, ';' ORDER BY id), '') FROM app.task t WHERE workspace_id = '${ws.own}')
         || (SELECT coalesce(string_agg(p::text, ';' ORDER BY id), '') FROM app.project p WHERE workspace_id = '${ws.own}')
         || (SELECT count(*) FROM app.task_history WHERE workspace_id = '${ws.own}')
         || (SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}')`,
  );
type HistoryRow = {
  old_value: unknown;
  new_value: unknown;
  created_by: string;
  token_name: string;
};
const historyOf = (task: string, field: Field): HistoryRow[] =>
  JSON.parse(
    psql(
      "postgres",
      `SELECT coalesce(json_agg(json_build_object('old_value', old_value, 'new_value', new_value,
                'created_by', created_by, 'token_name', token_name) ORDER BY seq), '[]')
         FROM app.task_history WHERE task_id = '${task}' AND field = 'customFields.${field.id}'`,
    ),
  );
const versionOf = (table: "task" | "project" | "project_field", id: string) =>
  Number(
    psql("postgres", `SELECT version FROM app.${table} WHERE id = '${id}'`),
  );
/** One transaction of the runtime role, without the code of the app. */
const asRole = (n: Name, text: string, token = "") =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true), set_config('buketz.acting_token', '${token}', true);
${text}
ROLLBACK;`,
  );

const forgetRequests = `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));`;

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (place: Place, n: Name, key: string) =>
    `('${projects[place]}', '${ws.own}', '${ids[n]}', ${role(key)})`;
  const withTotp: readonly Name[] = ["owner", "admin", "outsider"];
  sql(
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n.toLowerCase()}-umwandlung-${run}@qatlas-one.test', true, ${withTotp.includes(n)})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${withTotp.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Umwandlung 1 ${run}'), ('${ws.other}', 'Umwandlung 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    member(ws.own, "admin", "admin"),
    member(ws.own, "noTotp", "admin"),
    member(ws.own, "insider", "member"),
    member(ws.own, "editor", "member"),
    member(ws.own, "plain", "member"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects.a}', '${ws.own}', 'A'), ('${projects.b}', '${ws.own}', '${SECRET} Projekt');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember("a", "admin", "project_manager"),
    projectMember("a", "noTotp", "project_manager"),
    projectMember("a", "insider", "project_manager"),
    projectMember("b", "insider", "project_manager"),
    projectMember("a", "editor", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${names.map((n) => `('${ids[n]}', 'umwandlung ${run}', '${tokens[n].hash}', 'p', false, NULL, NULL)`).join(",")},
  ('${ids.admin}', 'nur lesen ${run}', '${tokens.readOnly.hash}', 'p', true, NULL, NULL),
  ('${ids.admin}', 'nur a ${run}', '${tokens.limited.hash}', 'p', false, '{}', '{${projects.a}}');`,
  );
});

afterAll(() => {
  sql(
    `${forgetRequests}
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

beforeEach(() => {
  sql(
    `${forgetRequests}
DELETE FROM app.task WHERE workspace_id = '${ws.own}';
DELETE FROM app.field_definition WHERE workspace_id = '${ws.own}';`,
  );
});

// For every target a text that stands for one of its values and one that does not.
const TEXTS: Partial<Record<FieldType, [good: string, bad: string | null]>> = {
  text: ["Rot", null],
  number: ["42", "1.234"],
  date: ["1.3.2027", "bald"],
  checkbox: ["Ja", "vielleicht"],
  single_select: ["Rot", "x".repeat(101)],
  multi_select: ["Rot", "x".repeat(101)],
};
const RESULTS: Partial<Record<FieldType, unknown>> = {
  number: 42,
  date: "2027-03-01",
  checkbox: true,
};
/** Values of types that all convert, 0 and false among them, with their text. */
const PLAIN: Partial<Record<FieldType, [value: unknown, text: string]>> = {
  number: [0, "0"],
  date: ["2027-03-01", "2027-03-01"],
  checkbox: [false, "Nein"],
};

const pairs = FIELD_TYPES.flatMap((from) =>
  CONVERSIONS[from].map((to) => [from, to] as const),
);
const refusedPairs = FIELD_TYPES.flatMap((from) =>
  FIELD_TYPES.filter(
    (to) => to !== from && !CONVERSIONS[from].includes(to),
  ).map((to) => [from, to] as const),
);

describe("every pair of types", () => {
  it.each(pairs)("%s to %s", async (from, to) => {
    const [goodText, badText] = TEXTS[to]!;
    const good = { id: randomUUID(), name: goodText };
    const bad = { id: randomUUID(), name: (badText ?? "Blau").slice(0, 100) };
    const choice = from === "single_select" || from === "multi_select";
    const field = makeField(from, { options: choice ? [good, bad] : [] });
    let filled: unknown;
    let lost: unknown;
    let expected = RESULTS[to];
    let optionName: string | undefined;
    if (from === "text") {
      [filled, lost] = [goodText, badText];
      optionName = goodText;
    } else if (from === "single_select") {
      filled = good.id;
      if (to === "multi_select") expected = [good.id];
      else if (to === "text") expected = goodText;
      else lost = bad.id;
    } else if (from === "multi_select") {
      filled = [good.id];
      if (to === "text") expected = goodText;
      else lost = [good.id, bad.id];
      if (to === "single_select") expected = good.id;
    } else {
      const [value, text] = PLAIN[from]!;
      filled = value;
      if (to === "text") expected = text;
      else optionName = text;
    }
    const kept = makeTask(field, filled, { title: "Bleibt" });
    const gone =
      lost === undefined || lost === null
        ? null
        : makeTask(field, lost, { title: "Geht" });
    const empty = makeTask(field);

    const before = stateOf(field);
    const plan = await preview(field, to);
    expect(plan.values).toEqual({
      total: gone ? 2 : 1,
      converted: 1,
      notConvertible: gone ? 1 : 0,
      hidden: 0,
      hiddenNotConvertible: 0,
    });
    expect(plan.data).toEqual(
      gone
        ? [
            {
              target: "task",
              id: gone,
              name: "Geht",
              shortId: expect.any(String),
              value: lost,
              text: expect.any(String),
            },
          ]
        : [],
    );
    if (gone) {
      for (const emptied of [undefined, 0, 2]) {
        const error = await refusal(
          await convert(field, { type: to, state: plan.state, emptied }),
          409,
          "conversion_unconfirmed",
        );
        expect(error.field).toBe("emptied");
      }
    }
    expect(stateOf(field)).toBe(before);

    const done = await ok(
      await convert(field, {
        type: to,
        state: plan.state,
        ...(gone ? { emptied: 1 } : {}),
      }),
    );
    expect(done).toEqual({
      field: {
        id: field.id,
        projectId: null,
        name: "Feld",
        description: "",
        type: to,
        archived: false,
        version: 2,
      },
      converted: 1,
      emptied: gone ? 1 : 0,
    });
    if (optionName !== undefined && to.endsWith("select")) {
      const [option, ...others] = await optionsOf(field);
      expect(option).toMatchObject({ name: optionName, active: true });
      expect(others).toEqual([]);
      expected = to === "multi_select" ? [option!.id] : option!.id;
      expect(plan.newOptions).toEqual({
        total: 1,
        unnamed: 0,
        names: [optionName],
      });
    }
    if (choice) {
      expect(plan.deactivatedOptions).toBe(to.endsWith("select") ? 0 : 2);
      expect((await optionsOf(field)).map(({ active }) => active)).toEqual(
        Array(2).fill(to.endsWith("select")),
      );
    }
    expect(await valueOf(kept, field)).toEqual(expected);
    expect(await valueOf(empty, field)).toBeNull();
    expect(historyOf(kept, field)).toMatchObject([
      { old_value: filled, new_value: expected, created_by: ids.admin },
    ]);
    expect(historyOf(kept, field)[0]!.token_name).toBe(`umwandlung ${run}`);
    expect(historyOf(empty, field)).toEqual([]);
    expect(versionOf("task", kept)).toBe(2);
    expect(versionOf("task", empty)).toBe(1);
    if (gone) {
      expect(await valueOf(gone, field)).toBeNull();
      expect(historyOf(gone, field)).toMatchObject([
        { old_value: lost, new_value: null },
      ]);
      expect(versionOf("task", gone)).toBe(2);
    }

    // Filter and order by the field work with the new type.
    const TASKS = `/api/v1/projects/${projects.a}/tasks`;
    const filter = encodeURIComponent(
      JSON.stringify({ [field.id]: [expected].flat() }),
    );
    const found = await ok<{ data: { id: string }[] }>(
      await request("GET", `${TASKS}?customFields=${filter}`),
    );
    expect(found.data.map(({ id }) => id)).toEqual([kept]);
    const sorted = await ok<{ data: { id: string }[] }>(
      await request("GET", `${TASKS}?sort=customFields.${field.id}`),
    );
    expect(sorted.data).toHaveLength(gone ? 3 : 2);
    expect(sorted.data[0]!.id).toBe(kept);
  });

  it("refuses the others by name and the type it has", async () => {
    expect(refusedPairs).toHaveLength(18);
    for (const from of FIELD_TYPES) {
      const field = makeField(from);
      const before = stateOf(field);
      const targets = refusedPairs.filter(([f]) => f === from);
      for (const [, to] of [...targets, [from, from] as const]) {
        for (const response of [
          await request("GET", `${conversionOf(field)}?type=${to}`),
          await convert(field, { type: to, state: "x" }),
        ]) {
          const error = await refusal(response, 409, "conflict");
          expect(error.field).toBe("type");
          if (to === from) continue;
          expect(error.next).toContain("new field");
          expect(error.next).toContain(CONVERSIONS[from].join(", "));
        }
      }
      expect(stateOf(field)).toBe(before);
    }
  });
});

describe("what the account does not see", () => {
  const hiddenOnly = async (response: Response, things: string[]) => {
    const text = await response.clone().text();
    for (const thing of [...things, projects.b, SECRET]) {
      expect(text).not.toContain(thing);
    }
    return response;
  };
  /** Preview and conversion refuse to create an option, say no more than that and change nothing. */
  async function expectHiddenOptions(field: Field, things: string[]) {
    const before = stateOf(field);
    for (const type of ["single_select", "multi_select"] as const) {
      for (const response of [
        await request("GET", `${conversionOf(field)}?type=${type}`),
        await convert(field, { type, state: "x" }),
        await convert(field, { type, state: "x", emptied: 1 }),
      ]) {
        const error = await refusal(
          await hiddenOnly(response, things),
          409,
          "conversion_hidden_options",
        );
        expect(Object.keys(error).sort()).toEqual([
          "code",
          "field",
          "message",
          "next",
        ]);
        expect(error.next).toContain("owner");
        expect(error.message).not.toMatch(/\d/);
      }
    }
    expect(stateOf(field)).toBe(before);
  }

  it("is converted and counted, but never named", async () => {
    const field = makeField("text");
    const visible = makeTask(field, "5");
    const visibleLost = makeTask(field, "bald", { title: "Kein Wert" });
    const hidden = makeTask(field, "7", {
      place: "b",
      title: `${SECRET} Aufgabe`,
    });
    const hiddenLost = makeTask(field, `${SECRET} Wert`, { place: "b" });
    const trashed = makeTask(field, "9", { trashed: true });
    sql(
      `${bindSql(field, "b", { target: "project", preset: "8" })}
${valueSql({ project: projects.b }, field, "5")}`,
    );
    const last = Number(
      psql(
        "postgres",
        `SELECT COALESCE((SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'), 0)`,
      ),
    );
    const things = [hidden, hiddenLost, trashed];

    const plan = await ok<Preview>(
      await hiddenOnly(
        await request("GET", `${conversionOf(field)}?type=number`),
        things,
      ),
    );
    expect(plan).toMatchObject({
      values: {
        total: 6,
        converted: 4,
        notConvertible: 2,
        hidden: 4,
        hiddenNotConvertible: 1,
      },
      newOptions: { total: 0, unnamed: 0, names: [] },
      defaults: {
        total: 1,
        notConvertible: 0,
        hidden: 1,
        hiddenNotConvertible: 0,
        items: [],
      },
    });
    expect(plan.data.map(({ id }) => id)).toEqual([visibleLost]);
    expect(plan.notices.map(({ code }) => code)).toEqual([
      "projects_without_history",
    ]);
    // Only the number with the hidden ones confirms.
    const before = stateOf(field);
    const body = { type: "number", state: plan.state };
    await refusal(
      await hiddenOnly(await convert(field, { ...body, emptied: 1 }), things),
      409,
      "conversion_unconfirmed",
    );
    expect(stateOf(field)).toBe(before);
    expect(
      await ok(
        await hiddenOnly(await convert(field, { ...body, emptied: 2 }), things),
      ),
    ).toMatchObject({ converted: 4, emptied: 2 });

    for (const [task, from, to] of [
      [visible, "5", 5],
      [visibleLost, "bald", null],
      [hidden, "7", 7],
      [hiddenLost, `${SECRET} Wert`, null],
      [trashed, "9", 9],
    ] as const) {
      expect(historyOf(task, field)).toMatchObject([
        { old_value: from, new_value: to, created_by: ids.admin },
      ]);
    }
    expect(
      psql(
        "postgres",
        `SELECT count(*) || ' ' || bool_and(type = 'number') || ' ' || sum(number_value)
           FROM app.field_value WHERE definition_id = '${field.id}'`,
      ),
    ).toBe("4 true 26");
    expect(
      psql(
        "postgres",
        `SELECT default_value FROM app.project_field WHERE definition_id = '${field.id}' AND target = 'project'`,
      ),
    ).toBe("8");
    // The sequence names every object in its projects, but no task in the trash.
    const recorded = (type: string) =>
      psql(
        "postgres",
        `SELECT string_agg(object_id || ' ' || project_id, ',' ORDER BY object_id) FROM app.change
          WHERE workspace_id = '${ws.own}' AND seq > ${last} AND object_type = '${type}'`,
      ).split(",");
    expect(recorded("task")).toEqual(
      [
        `${visible} ${projects.a}`,
        `${visibleLost} ${projects.a}`,
        `${hidden} ${projects.b}`,
        `${hiddenLost} ${projects.b}`,
      ].sort(),
    );
    expect(recorded("project")).toEqual([`${projects.b} ${projects.b}`]);
    const cursor = changeCursorAt(ws.own, last);
    await ok(
      await hiddenOnly(
        await request(
          "GET",
          `/api/v1/workspaces/${ws.own}/changes?after=${cursor}&limit=100`,
        ),
        things,
      ),
    );
  });

  const SOURCES: [string, (field: Field, value: string) => string | void][] = [
    ["a hidden task", (field, value) => makeTask(field, value, { place: "b" })],
    [
      "a hidden task in the trash",
      (field, value) => makeTask(field, value, { place: "b", trashed: true }),
    ],
    [
      "a hidden project",
      (field, value) => {
        sql(valueSql({ project: projects.b }, field, value));
      },
    ],
    [
      "the default of a hidden project",
      (field, value) => {
        sql(bindSql(field, "b", { target: "project", preset: value }));
      },
    ],
  ];

  it.each(SOURCES)(
    "%s gives no option its name, unless it is known",
    async (_, put) => {
      const field = makeField("text");
      const things = [put(field, `${SECRET} Wert`)].flatMap((id) => id ?? []);
      makeTask(field, "Offen");
      await expectHiddenOptions(field, things);
      // The same text where the account sees it.
      makeTask(field, `${SECRET} Wert`);
      expect((await preview(field, "single_select")).newOptions).toEqual({
        total: 2,
        unnamed: 0,
        names: [`${SECRET} Wert`, "Offen"].sort((a, b) =>
          a.localeCompare(b, "de"),
        ),
      });
      await convertNow(field, "single_select");
      expect(await optionsOf(field)).toHaveLength(2);

      // An option of an earlier type with this name.
      const old = { id: randomUUID(), name: "Alt", active: false };
      const other = makeField("text", { options: [old] });
      put(other, "Alt");
      const plan = await preview(other, "multi_select");
      expect(plan.newOptions.total).toBe(0);
      expect(plan.reactivatedOptions).toEqual({
        total: 1,
        unnamed: 1,
        names: [],
      });
      await convertNow(other, "multi_select");
      expect(await optionsOf(other)).toMatchObject([{ ...old, active: true }]);
    },
  );

  it("an owner, who is no member of a project, converts all of it", async () => {
    const field = makeField("text");
    SOURCES.forEach(([, put], index) => put(field, `${SECRET} ${index}`));
    await expectHiddenOptions(field, []);
    const plan = await preview(field, "single_select", "", "owner");
    expect(plan.values).toMatchObject({ total: 3, converted: 3, hidden: 1 });
    expect(plan.newOptions).toEqual({
      total: 4,
      unnamed: 1,
      names: [0, 2, 3].map((index) => `${SECRET} ${index}`),
    });
    const body = { type: "single_select", state: plan.state };
    await ok(await convert(field, body, "owner"));
    expect(await optionsOf(field)).toHaveLength(4);
    // What waits in the trash for the worker to delete it does not stop an owner either.
    const other = makeField("text");
    const task = makeTask(other, SECRET, { place: "b", trashed: true });
    sql(
      `UPDATE app.task SET deleted_at = now() - interval '31 days' WHERE id = '${task}';`,
    );
    await preview(other, "single_select", "", "owner");
  });

  it("the trash is counted without names, but does not stop the account", async () => {
    const field = makeField("text");
    const task = makeTask(field, `${SECRET} Wert`, { trashed: true });
    const plan = await ok<Preview>(
      await hiddenOnly(
        await request("GET", `${conversionOf(field)}?type=single_select`),
        [task],
      ),
    );
    expect(plan.newOptions).toEqual({ total: 1, unnamed: 1, names: [] });
    expect(plan.notices.map(({ code }) => code)).toContain(
      "trashed_options_become_visible",
    );
    await convertNow(field, "single_select");
    const [option] = await optionsOf(field);
    expect(option).toMatchObject({ name: `${SECRET} Wert`, active: true });
    expect(historyOf(task, field)).toMatchObject([
      { old_value: `${SECRET} Wert`, new_value: option!.id },
    ]);
  });

  it("the preview of values at projects says that they have no history", async () => {
    const field = makeField("text");
    sql(
      `${bindSql(field, "a", { target: "project" })}
${valueSql({ project: projects.a }, field, "bald")}`,
    );
    const version = versionOf("project", projects.a);
    const plan = await preview(field, "date");
    expect(plan.data).toEqual([
      {
        target: "project",
        id: projects.a,
        shortId: null,
        name: "A",
        value: "bald",
        text: "bald",
      },
    ]);
    expect(plan.notices.map(({ code }) => code)).toEqual([
      "projects_without_history",
    ]);
    await convertNow(field, "date");
    expect(versionOf("project", projects.a)).toBe(version + 1);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.field_value WHERE definition_id = '${field.id}'`,
      ),
    ).toBe("0");
  });
});

describe("the state of the preview", () => {
  it("is outdated by every change, also a hidden one", async () => {
    const option = randomUUID();
    const field = makeField("single_select", {
      options: [{ id: option, name: "1" }],
    });
    makeTask(field, option);
    const hidden = makeTask(field, option, { place: "b" });
    const empty = makeTask(field, undefined, { place: "b" });
    const where = `definition_id = '${field.id}'`;
    const changes = [
      `UPDATE app.field_definition SET name = 'Anders' WHERE id = '${field.id}'`,
      valueSql({ task: empty }, field, option),
      `DELETE FROM app.field_value WHERE task_id = '${hidden}'`,
      `INSERT INTO app.field_option (workspace_id, definition_id, name, color, position) VALUES ('${ws.own}', '${field.id}', '2', 'red', 2)`,
      `UPDATE app.field_option SET name = '3' WHERE id = '${option}'`,
      `UPDATE app.field_option SET active = false WHERE id = '${option}'`,
      `UPDATE app.project_field SET required = true WHERE ${where} AND project_id = '${projects.b}'`,
      `UPDATE app.project_field SET default_value = '"${option}"' WHERE ${where} AND project_id = '${projects.b}'`,
      bindSql(field, "b", { target: "project" }),
    ];
    for (const change of changes) {
      const { state } = await preview(field, "number");
      sql(`${change};`);
      const before = stateOf(field);
      const error = await refusal(
        await convert(field, { type: "number", state }),
        409,
        "conversion_outdated",
      );
      expect(error.field, change).toBe("state");
      expect(error.next).toContain("preview");
      expect(stateOf(field), change).toBe(before);
    }
    // Nor does the state of one type convert to another one.
    const { state } = await preview(field, "number");
    await refusal(
      await convert(field, { type: "text", state }),
      409,
      "conversion_outdated",
    );
    expect(await convertNow(field, "number")).toMatchObject({ converted: 2 });
  });

  it("converts once when the request is repeated", async () => {
    const field = makeField("text");
    const task = makeTask(field, "5");
    const { state } = await preview(field, "number");
    const key = randomUUID();
    const body = { type: "number", state };
    const answers = await Promise.all(
      [1, 2].map(() =>
        request("POST", conversionOf(field), "admin", body, key),
      ),
    );
    expect(await Promise.all(answers.map((a) => a.text()))).toEqual(
      Array(2).fill(expect.stringContaining('"converted":1')),
    );
    expect(historyOf(task, field)).toHaveLength(1);
  });
});

describe("rights", () => {
  it("are those to manage the field", async () => {
    const shared = makeField("text");
    const own = makeField("text", { own: true });
    makeTask(shared, "5");
    makeTask(own, "5");
    const before = stateOf(shared) + stateOf(own);
    const { state } = await preview(shared, "number");
    for (const [field, who, status, code] of [
      [shared, "noTotp", 403, "totp_required"],
      [shared, "insider", 403, "forbidden"],
      [shared, "editor", 403, "forbidden"],
      [shared, "plain", 403, "forbidden"],
      [shared, "limited", 403, "forbidden"],
      [shared, "outsider", 404, "not_found"],
      [own, "editor", 403, "forbidden"],
      [own, "plain", 404, "not_found"],
      [own, "outsider", 404, "not_found"],
    ] as const) {
      await refusal(
        await request("GET", `${conversionOf(field)}?type=number`, who),
        status,
        code,
      );
      await refusal(
        await convert(field, { type: "number", state }, who),
        status,
        code,
      );
    }
    // A token that may only read gets the preview.
    const read = await preview(shared, "number", "", "readOnly");
    expect(read.state).toBe(state);
    await refusal(
      await convert(shared, { type: "number", state }, "readOnly"),
      403,
      "token_read_only",
    );
    expect(stateOf(shared) + stateOf(own)).toBe(before);
    for (const who of ["insider", "limited", "noTotp"] as const) {
      expect((await preview(own, "number", "", who)).values.total).toBe(1);
    }
    const plan = await preview(own, "number", "", "limited");
    await ok(
      await convert(own, { type: "number", state: plan.state }, "limited"),
    );
  });

  it("hold in the database as well", () => {
    const field = makeField("text");
    makeTask(field, SECRET, { place: "b" });
    const before = stateOf(field);
    const reads = [
      `SELECT 'contents ' || count(*) FROM app.field_contents('${field.id}');`,
      `SELECT 'counts ' || all_objects FROM app.count_field_contents('${field.id}', '{}');`,
      `SELECT 'trash ' || count(*) FROM app.trashed_field_keys('${field.id}');`,
    ];
    const state = `SELECT 'state ' || COALESCE(app.field_state('${field.id}'), 'none');`;
    const refused = ["insider", "editor", "plain", "outsider"] as const;
    for (const n of refused) {
      for (const statement of reads) {
        const out = asRole(n, statement);
        expect(out, n).toContain("no permission to convert the field");
        expect(out, n).not.toMatch(/(contents|counts|trash) \d/);
        expect(out, n).not.toContain(SECRET);
      }
      expect(asRole(n, state), n).toContain("state none");
    }
    const out = asRole("admin", reads.join("\n"));
    for (const line of ["contents 1", "counts 1", "trash 0"]) {
      expect(out).toContain(line);
    }
    const lock = `SELECT app.lock_field_conversion('${field.id}');`;
    const write = `SELECT app.convert_field('${field.id}', 'number', '[]');`;
    for (const statement of [lock, write]) {
      for (const n of refused) {
        expect(asRole(n, statement), n).toContain(
          "no permission to convert the field",
        );
      }
      const readOnly = psql(
        "postgres",
        `SELECT id FROM app.api_token WHERE token_hash = '${tokens.readOnly.hash}'`,
      );
      expect(asRole("admin", statement, readOnly)).toContain(
        "no permission to convert the field",
      );
    }
    // Nothing gets lost silently, even when a value has no conversion.
    expect(asRole("admin", write)).toContain("a value has no conversion");
    // An error does not quote the value either.
    const broken = asRole(
      "admin",
      `SELECT app.convert_field('${field.id}', 'number', jsonb_build_array(jsonb_build_object(
  'key', app.field_value_key(to_jsonb('${SECRET}'::text)), 'value', '${SECRET}')));`,
    );
    expect(broken).toContain("the field could not be converted");
    expect(broken).not.toContain(SECRET);
    expect(stateOf(field)).toBe(before);
  });
});

describe("what goes along", () => {
  it("bindings stay required and in order, defaults follow the same rule", async () => {
    const field = makeField("text", { own: true });
    const other = makeField("text");
    sql(
      `UPDATE app.project_field SET required = true, default_value = '"12"' WHERE definition_id = '${field.id}';
${bindSql(field, "a", { target: "project", preset: "zwölf" })}`,
    );
    const FIELDS_OF_A = `/api/v1/projects/${projects.a}/fields?limit=100&fields=id,fieldId,type,target,required,defaultValue,version`;
    const bound = async () =>
      (
        await ok<{ data: Record<string, unknown>[] }>(
          await request("GET", FIELDS_OF_A),
        )
      ).data;
    const before = await bound();
    const plan = await preview(field, "number");
    expect(plan.values.total).toBe(0);
    expect(plan.defaults).toEqual({
      total: 2,
      notConvertible: 1,
      hidden: 0,
      hiddenNotConvertible: 0,
      items: [
        {
          projectFieldId: expect.any(String),
          projectId: projects.a,
          projectName: "A",
          target: "project",
          text: "zwölf",
          newText: null,
        },
        {
          projectFieldId: expect.any(String),
          projectId: projects.a,
          projectName: "A",
          target: "task",
          text: "12",
          newText: "12",
        },
      ],
    });
    await ok(await convert(field, { type: "number", state: plan.state }));
    expect(await bound()).toEqual(
      before.map((entry) =>
        entry.fieldId === other.id
          ? entry
          : {
              ...entry,
              type: "number",
              version: Number(entry.version) + 1,
              defaultValue: entry.target === "task" ? 12 : null,
            },
      ),
    );
    const created = await ok<{ customFields: Record<string, unknown> }>(
      await request("POST", `/api/v1/projects/${projects.a}/tasks`, "admin", {
        title: "Neu",
      }),
      201,
    );
    expect(created.customFields).toEqual({ [field.id]: 12 });
  });

  it("options of the former type stay readable, but do not change", async () => {
    const old = { id: randomUUID(), name: "Hoch" };
    const field = makeField("single_select", { options: [old] });
    const task = makeTask(field, old.id);
    await convertNow(field, "text");
    const [kept] = await optionsOf(field);
    expect(await optionsOf(field)).toHaveLength(1);
    expect(kept).toMatchObject({ ...old, active: false });
    for (const response of [
      await request(
        "PATCH",
        `${FIELDS}/${field.id}/options/${old.id}`,
        "admin",
        {
          version: 2,
          active: true,
        },
      ),
      await request("POST", `${FIELDS}/${field.id}/options`, "admin", {
        name: "Neu",
      }),
    ]) {
      await refusal(response, 409, "conflict");
    }
    const { data } = await ok<{ data: { oldValue: unknown }[] }>(
      await request("GET", `/api/v1/tasks/${task}/history`),
    );
    expect(data.at(-1)).toMatchObject({
      field: `customFields.${field.id}`,
      oldValue: old.id,
      newValue: "Hoch",
    });
    // Back again chooses the same option.
    expect((await preview(field, "single_select")).reactivatedOptions).toEqual({
      total: 1,
      unnamed: 0,
      names: ["Hoch"],
    });
    await convertNow(field, "single_select");
    expect(await optionsOf(field)).toMatchObject([
      { ...old, active: true, version: 3 },
    ]);
    expect(await valueOf(task, field)).toBe(old.id);
  });

  it("an active option of the name goes first, then the order", async () => {
    const option = (name: string, active: boolean) => ({
      id: randomUUID(),
      name,
      active,
    });
    const options = [
      option("Rot", false),
      option("Rot", true),
      option("Blau", false),
      option("Blau", false),
    ];
    const field = makeField("text", { options });
    const red = makeTask(field, "Rot");
    const blue = makeTask(field, " Blau ");
    const plan = await preview(field, "single_select");
    expect(plan.newOptions.total).toBe(0);
    expect(plan.reactivatedOptions.names).toEqual(["Blau"]);
    await convertNow(field, "single_select");
    expect(await valueOf(red, field)).toBe(options[1]!.id);
    expect(await valueOf(blue, field)).toBe(options[2]!.id);
    expect((await optionsOf(field)).map(({ active }) => active)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it("an archived field and a plain change of the type are refused", async () => {
    const archived = makeField("text", { archived: true });
    await refusal(
      await request("GET", `${conversionOf(archived)}?type=number`),
      409,
      "conflict",
    );
    await refusal(
      await convert(archived, { type: "number", state: "x" }),
      409,
      "conflict",
    );
    const field = makeField("text");
    const error = await refusal(
      await request("PATCH", `${FIELDS}/${field.id}`, "admin", {
        version: 1,
        type: "number",
      }),
      409,
      "conflict",
    );
    expect(error.next).toContain("/conversion");
  });

  it("the preview pages through what gets lost", async () => {
    const field = makeField("text");
    const tasks = ["c", "A", "b", "b", "d"].map((title) =>
      makeTask(field, "bald", { title }),
    );
    const seen: Preview["data"] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Preview = await preview(
        field,
        "date",
        `&limit=2${cursor ? `&cursor=${cursor}` : ""}`,
      );
      expect(page.values.notConvertible).toBe(5);
      seen.push(...page.data);
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen.map(({ name }) => name)).toEqual(["A", "b", "b", "c", "d"]);
    expect(new Set(seen.map(({ id }) => id))).toEqual(new Set(tasks));
    const { data } = await preview(field, "date", "&fields=id&limit=1");
    expect(Object.keys(data[0]!)).toEqual(["id"]);
  });
});

describe("at the same time", () => {
  /** Runs statements in a transaction that stays open while fn runs. */
  async function during(
    role: "postgres" | "buketz_app",
    statements: string,
    fn: () => Promise<Response>,
  ): Promise<Response> {
    const session = psqlConnection(role);
    let output = "";
    session.stdout!.on("data", (chunk) => (output += String(chunk)));
    session.stdin!.write(`BEGIN;\n${statements}\nSELECT 'ready';\n`);
    const until = (word: string) =>
      waitFor(
        async () => output,
        (text) => text.includes(word),
        10_000,
        50,
      );
    let answer: Promise<Response>;
    try {
      expect(await until("ready")).not.toContain("ERROR");
      answer = fn();
      const early = await Promise.race([
        answer.then(() => "answered"),
        new Promise((resolve) => setTimeout(() => resolve("waits"), 1500)),
      ]);
      expect(early).toBe("waits");
    } finally {
      session.stdin!.end("COMMIT;\nSELECT 'committed';\n");
    }
    expect(await until("committed")).not.toContain("ERROR");
    return answer;
  }

  it("a conversion waits for a value being written and then notices it", async () => {
    const field = makeField("text");
    const task = makeTask(field, "5");
    const empty = makeTask(field, undefined, { place: "b" });
    const { state } = await preview(field, "number");
    const response = await during(
      "postgres",
      `SELECT 1 FROM app.task WHERE id = '${empty}' FOR UPDATE;
${valueSql({ task: empty }, field, "bald")}`,
      () => convert(field, { type: "number", state }),
    );
    await refusal(response, 409, "conversion_outdated");
    expect(await valueOf(task, field)).toBe("5");
  });

  it("a conversion waits for a task that is being changed", async () => {
    const field = makeField("text");
    const task = makeTask(field, "5", { place: "b" });
    const { state } = await preview(field, "number");
    const response = await during(
      "postgres",
      `UPDATE app.task SET title = 'Anders' WHERE id = '${task}';`,
      () => convert(field, { type: "number", state }),
    );
    expect(await ok(response)).toMatchObject({ converted: 1 });
  });

  it("whoever writes a value or a default is judged by the new type", async () => {
    const as = `SELECT set_config('buketz.acting_account', '${ids.admin}', true);`;
    for (const write of [
      (field: Field, task: string) =>
        request("PATCH", `/api/v1/tasks/${task}`, "admin", {
          version: 1,
          customFields: { [field.id]: "bald" },
        }),
      (field: Field) =>
        request("POST", `/api/v1/projects/${projects.a}/fields`, "admin", {
          fieldId: field.id,
          target: "project",
          defaultValue: "bald",
        }),
    ]) {
      const field = makeField("text");
      const task = makeTask(field);
      const response = await during(
        "buketz_app",
        `${as}
SELECT app.lock_field_conversion('${field.id}');
SELECT app.convert_field('${field.id}', 'number', '[]');`,
        () => write(field, task),
      );
      const error = await refusal(response, 400, "invalid_request");
      expect(error.message).toContain("number");
      expect(
        psql(
          "postgres",
          `SELECT count(*) FROM app.field_value WHERE definition_id = '${field.id}'`,
        ),
      ).toBe("0");
    }
  });
});

describe("the pages", () => {
  // A session of the admin, whose answers must not name anything in project b.
  let cookie = "";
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
    sql(
      `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.admin}');`,
    );
  });

  it.each([
    ["the catalog", false, `/workspaces/${ws.own}/felder`],
    [
      "the project settings",
      true,
      `/workspaces/${ws.own}/projekte/${projects.a}/einstellungen/felder`,
    ],
  ])("converts in %s after a confirmation", async (_, own, path) => {
    const field = makeField("text", { own });
    const good = makeTask(field, "5", { title: "Zahl" });
    const bad = makeTask(field, "bald", { title: "Unsinn" });
    // A field of project a alone has no values at tasks of project b.
    if (!own) {
      makeTask(field, `${SECRET} Wert`, {
        place: "b",
        title: `${SECRET} Aufgabe`,
      });
    }
    const action = await actionId(path, cookie, "convertFieldAction");
    const send = async (entered: Record<string, string>) => {
      const answer = await invoke(
        path,
        cookie,
        action,
        Object.entries({
          workspaceId: ws.own,
          fieldId: field.id,
          to: "number",
          ...entered,
        }),
      );
      expect(answer).not.toContain(SECRET);
      return answer;
    };

    const before = stateOf(field);
    const shown = await send({ intent: "preview" });
    expect(shown).toContain('"text":"bald"');
    expect(shown).toContain("Unsinn");
    const state = shown.match(/"state":"([^"]+)"/)![1]!;

    expect(await send({ intent: "convert", state })).toContain(
      "Setze den Haken",
    );
    expect(stateOf(field)).toBe(before);

    // The answer also holds the page as it is after the conversion.
    const done = await send({
      intent: "convert",
      state,
      emptied: own ? "1" : "2",
    });
    expect(done).toContain("Umgewandelt.");
    expect(await valueOf(good, field)).toBe(5);
    expect(await valueOf(bad, field)).toBe(null);
  });
});

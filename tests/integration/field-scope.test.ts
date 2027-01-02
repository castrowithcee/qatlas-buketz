import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
  admin,
  call,
  enter,
  get,
  ids,
  leave,
  letAutomate,
  ok,
  place,
  post,
  refusal,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
  type Who,
} from "./ort-loeschen-daten";
import { databaseSession } from "./stack";

// A field of a project becomes one of the workspace, and a project gets its own in place of one of the workspace.
// manager manages all projects here but not the catalogs, admin the catalogs and the projects it is put into.

type Value = string | number | boolean | string[] | null;
type Values = Record<string, Value>;
type Field = {
  id: string;
  name: string;
  description: string;
  type: string;
  projectId: string | null;
  archived: boolean;
  version: number;
};
type Binding = {
  id: string;
  fieldId: string;
  required: boolean;
  alwaysShown: boolean;
  defaultValue: Value;
  version: number;
};
type Option = {
  id: string;
  name: string;
  color: string;
  icon: string | null;
  active: boolean;
};
type Task = { id: string; version: number; customFields: Values };
type Detached = { field: Field; projectField: Binding };

const FIELDS = `/workspaces/${ws.own}/fields`;
const promotion = (id: string) => `${FIELDS}/${id}/promotion`;

/** A field with options by their ids. */
function newField(
  name: string,
  type: string,
  projectId: string | null = null,
  options: string[] = [],
): string {
  const id = randomUUID();
  admin(`INSERT INTO app.field_definition (id, workspace_id, project_id, name, description, type)
  VALUES ('${id}', '${ws.own}', ${projectId ? `'${projectId}'` : "NULL"}, '${name}', 'Erklärt', '${type}');
${options
  .map(
    (option, n) =>
      `INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, icon, position, active)
  VALUES ('${option}', '${ws.own}', '${id}', 'Wert ${n + 1}', '${n === 0 ? "red" : "blue"}', ${n === 0 ? "'flag'" : "NULL"}, ${n + 1}, ${n !== 2});`,
  )
  .join("\n")}`);
  return id;
}
const bind = (projectId: string, fieldId: string, more: object = {}) =>
  post<Binding>(`/projects/${projectId}/fields`, { fieldId, ...more });
const newTask = (projectId: string, customFields: Values = {}) =>
  post<Task>(`/projects/${projectId}/tasks`, {
    title: "Aufgabe",
    customFields,
  });
const taskOf = (id: string, who?: Who) => get<Task>(`/tasks/${id}`, who);
const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const addTo = async (projectId: string, taskId: string, who?: Who) =>
  ok(
    await call("PUT", `/tasks/${taskId}/projects/${projectId}`, who, {
      version: versionOf("task", taskId),
    }),
  );
const optionsOf = async (id: string) =>
  (await get<{ data: Option[] }>(`${FIELDS}/${id}/options?limit=100`)).data;

const promote = (id: string, who: Who = "admin", version?: number) =>
  call("POST", promotion(id), who, {
    version: version ?? versionOf("field_definition", id),
  });
const detach = (
  id: string,
  projectId: string,
  who: Who = "manager",
  version?: number,
) =>
  call("POST", `${FIELDS}/${id}/detachment`, who, {
    projectId,
    version: version ?? versionOf("field_definition", id),
  });
const detached = async (id: string, projectId: string) =>
  ok<Detached>(await detach(id, projectId));

/** Everything stored about the field, its values and bindings. */
const stateOf = (id: string) =>
  sql(`SELECT concat(
    (SELECT d::text FROM app.field_definition d WHERE d.id = '${id}'),
    (SELECT string_agg(o::text, ';' ORDER BY o.id) FROM app.field_option o WHERE o.definition_id = '${id}'),
    (SELECT string_agg(b::text, ';' ORDER BY b.id) FROM app.project_field b WHERE b.definition_id = '${id}'),
    (SELECT string_agg(v::text, ';' ORDER BY v.id) FROM app.field_value v WHERE v.definition_id = '${id}'))`);
/** The last place in the sequence of changes, and the versions of a task told since then in the workspace. */
const cursor = () =>
  sql(
    `SELECT COALESCE(max(seq), 0) FROM app.change WHERE workspace_id = '${ws.own}'`,
  );
const toldSince = (from: string, taskId: string) =>
  sql(
    `SELECT string_agg(DISTINCT version::text, ',') FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from} AND object_type = 'task' AND object_id = '${taskId}'`,
  );
const historyOf = (taskId: string) =>
  sql(`SELECT count(*) FROM app.task_history WHERE task_id = '${taskId}'`);

const inBoth = (name: string, ...editors: Name[]) =>
  place("project", name, ...editors).then((id) => {
    enter("project", id, "admin", "manager");
    return id;
  });

beforeAll(async () => {
  await setUp();
  secure("admin", "outsider");
}, 60_000);
afterAll(tearDown);

describe("making a field of a project one of the workspace", () => {
  it("takes the right to the project and the one to the catalogs, with the second factor", async () => {
    const project = await place("project", "Rechte", "member");
    enter("project", project, "admin", "viewer");
    enter("project", project, "owner", "manager");
    const own = newField("Rechte", "text", project);
    const before = stateOf(own);
    const refusals: [Name, number, string][] = [
      ["manager", 403, "forbidden"],
      ["admin", 403, "forbidden"],
      ["member", 403, "forbidden"],
      ["owner", 403, "totp_required"],
      ["plain", 404, "not_found"],
      ["outsider", 404, "not_found"],
    ];
    for (const [who, status, code] of refusals) {
      await refusal(await call("GET", promotion(own), who), status, code);
      await refusal(await promote(own, who), status, code);
    }
    // The database refuses it as well.
    expect(
      acting(
        "manager",
        `UPDATE field_definition SET project_id = NULL WHERE id = '${own}';`,
      ),
    ).toContain("row-level security");
    expect(stateOf(own)).toBe(before);
  });

  it("is refused while the workspace has a field of the name, and tells it before", async () => {
    const project = await inBoth("Namen");
    const other = await place("project", "Andere Namen");
    const own = newField("Kunde", "text", project);
    // Neither an archived one nor one of another project, which the admin does not see.
    const old = newField("Kunde", "text");
    sql(`UPDATE app.field_definition SET archived = true WHERE id = '${old}'`);
    newField("Kunde", "text", other);
    const check = () =>
      get<{ field: Field; existingField: Field | null }>(
        promotion(own),
        "admin",
      );
    expect(await check()).toMatchObject({
      field: { id: own },
      existingField: null,
    });

    const taken = newField("KUNDE", "number");
    expect(await check()).toMatchObject({
      existingField: { id: taken, name: "KUNDE", projectId: null },
    });
    expect(await refusal(await promote(own), 409, "conflict")).toMatchObject({
      field: "name",
      message: expect.stringContaining(taken),
    });
    expect(
      sql(`SELECT project_id FROM app.field_definition WHERE id = '${own}'`),
    ).toBe(project);
    sql(`UPDATE app.field_definition SET name = 'Firma' WHERE id = '${taken}'`);
    expect(await ok<Field>(await promote(own))).toMatchObject({
      id: own,
      projectId: null,
    });
  });

  it("keeps ids, options, bindings and the values at tasks and pages, for other projects to use", async () => {
    const project = await inBoth("Quelle");
    const target = await inBoth("Ziel");
    const [red, blue] = [randomUUID(), randomUUID()];
    const own = newField("Phase", "single_select", project, [red, blue]);
    const bound = await bind(project, own, {
      ...{ required: true, defaultValue: blue },
    });
    const task = await newTask(project, { [own]: red });
    await addTo(target, task.id);
    const newPage = () =>
      post<Task>(`/projects/${project}/pages`, {
        ...{ title: "Seite", customFields: { [own]: red } },
      });
    const stays = await newPage();
    const left = await newPage();
    const moved = await ok<Task>(
      await call("PUT", `/pages/${left.id}/place`, "manager", {
        ...{ version: left.version, projectId: target },
      }),
    );
    const selectable = async () =>
      (
        await get<{ data: { id: string; selectable: boolean }[] }>(
          `/pages/${left.id}/fields?limit=100&fields=id,selectable`,
        )
      ).data.find(({ id }) => id === own)?.selectable;
    expect(await selectable()).toBe(false);
    const options = await optionsOf(own);
    const version = versionOf("field_definition", own);

    expect(await ok<Field>(await promote(own))).toEqual({
      ...{ id: own, projectId: null, name: "Phase", description: "Erklärt" },
      ...{ type: "single_select", archived: false, version: version + 1 },
    });
    expect(await optionsOf(own)).toEqual(options);
    const { data } = await get<{ data: Binding[] }>(
      `/projects/${project}/fields?fields=id,fieldId,required,defaultValue,version`,
    );
    expect(data).toEqual([
      {
        ...{ id: bound.id, fieldId: own, required: true },
        ...{ defaultValue: blue, version: bound.version },
      },
    ]);
    for (const page of [stays, left]) {
      expect(await get(`/pages/${page.id}`)).toMatchObject({
        customFields: { [own]: red },
      });
    }
    // The page that has left the project can choose the field again.
    expect(await selectable()).toBe(true);
    expect(
      await ok<Task>(
        await call("PATCH", `/pages/${left.id}`, "manager", {
          ...{ version: moved.version, customFields: { [own]: blue } },
        }),
      ),
    ).toMatchObject({ customFields: { [own]: blue } });

    // Everybody in the workspace learns of the field with its options.
    expect(
      sql(`SELECT string_agg(DISTINCT object_type, ',' ORDER BY object_type) FROM app.change
        WHERE workspace_id = '${ws.own}' AND project_id IS NULL AND object_id IN ('${own}', '${red}', '${blue}')`),
    ).toBe("field_definition,field_option");
    await bind(target, own);
    expect(await taskOf(task.id)).toMatchObject({
      ...{ version: versionOf("task", task.id), customFields: { [own]: red } },
    });
    expect(await newTask(target, { [own]: blue })).toMatchObject({
      customFields: { [own]: blue },
    });
  });

  it("is refused with an old version, for an archived field and for one of the workspace", async () => {
    const project = await inBoth("Stand");
    const own = newField("Stand", "text", project);
    expect(
      await refusal(await promote(own, "admin", 99), 409, "version_conflict"),
    ).toMatchObject({ currentVersion: 1 });
    sql(`UPDATE app.field_definition SET archived = true WHERE id = '${own}'`);
    await refusal(await promote(own), 409, "conflict");
    await refusal(await promote(newField("Für alle", "text")), 409, "conflict");
  });
});

describe("giving a project a field of its own", () => {
  it("takes the right to the project alone", async () => {
    const project = await place("project", "Eigene Rechte", "member");
    enter("project", project, "admin", "viewer");
    const shared = newField("Rechte 2", "text");
    await bind(project, shared);
    const before = stateOf(shared);
    await refusal(await detach(shared, project, "member"), 403, "forbidden");
    await refusal(await detach(shared, project, "admin"), 403, "forbidden");
    // A project that the account does not see is like none.
    await refusal(
      await detach(shared, project, "plain"),
      400,
      "invalid_request",
    );
    await refusal(
      await detach(shared, randomUUID(), "manager"),
      400,
      "invalid_request",
    );
    await refusal(await detach(shared, project, "outsider"), 404, "not_found");
    expect(
      acting(
        "member",
        `SELECT app.detach_field('${shared}', '${project}', 1);`,
      ),
    ).toContain("no permission to detach the field");
    expect(stateOf(shared)).toBe(before);
    expect(await detached(shared, project)).toMatchObject({
      field: { projectId: project, name: "Rechte 2" },
    });
  });

  it("takes over the options, the binding and the values, and leaves the other projects alone", async () => {
    const project = await place("project", "Eigen");
    const other = await place("project", "Anderswo");
    const [red, blue, gone] = [randomUUID(), randomUUID(), randomUUID()];
    const shared = newField("Art", "single_select", null, [red, blue, gone]);
    await bind(project, newField("Davor", "text"));
    const settings = {
      ...{ required: true, alwaysShown: true, defaultValue: blue },
    };
    const bound = await bind(project, shared, settings);
    await bind(project, newField("Danach", "text"));
    await bind(other, shared, { defaultValue: red });
    const alone = await newTask(project, { [shared]: red });
    const inactive = await newTask(project, { [shared]: blue });
    sql(
      `UPDATE app.field_value SET option_id = '${gone}' WHERE task_id = '${inactive.id}'`,
    );
    const both = await newTask(project, { [shared]: blue });
    await addTo(other, both.id);
    const trashed = await newTask(project, { [shared]: blue });
    await ok(
      await call("DELETE", `/tasks/${trashed.id}`, "manager", undefined, {
        "If-Match": String(trashed.version),
      }),
    );
    const elsewhere = await newTask(other, { [shared]: red });
    const page = await post<Task>(`/projects/${project}/pages`, {
      ...{ title: "Seite", customFields: { [shared]: red } },
    });
    const definition = versionOf("field_definition", shared);
    const versions = [alone.id, both.id, elsewhere.id, trashed.id].map((id) =>
      versionOf("task", id),
    );
    const histories = [alone.id, both.id].map(historyOf);
    const placed = sql(
      `SELECT position FROM app.project_field WHERE id = '${bound.id}'`,
    );

    const { field, projectField } = await detached(shared, project);
    expect(field).toMatchObject({
      ...{ projectId: project, name: "Art", description: "Erklärt" },
      ...{ type: "single_select", archived: false },
    });
    expect(field.id).not.toBe(shared);
    const plain = ({ name, color, icon, active }: Option) => ({
      ...{ name, color, icon, active },
    });
    const options = await optionsOf(field.id);
    expect(options.map(plain)).toEqual((await optionsOf(shared)).map(plain));
    expect(options.map(({ active }) => active)).toEqual([true, true, false]);
    const [ownRed, ownBlue, ownGone] = options.map(({ id }) => id) as [
      string,
      string,
      string,
    ];
    expect([red, blue, gone]).not.toContain(ownRed);
    expect(projectField).toMatchObject({
      ...{ ...settings, id: bound.id, fieldId: field.id },
      ...{ defaultValue: ownBlue, version: bound.version + 1 },
    });
    expect(
      sql(`SELECT position FROM app.project_field WHERE id = '${bound.id}'`),
    ).toBe(placed);

    expect((await taskOf(alone.id)).customFields).toEqual({
      [field.id]: ownRed,
    });
    expect((await taskOf(inactive.id)).customFields).toEqual({
      [field.id]: ownGone,
    });
    expect((await taskOf(both.id)).customFields).toEqual({
      [field.id]: ownBlue,
      [shared]: blue,
    });
    expect((await taskOf(elsewhere.id)).customFields).toEqual({
      [shared]: red,
    });
    expect((await get<Task>(`/pages/${page.id}`)).customFields).toEqual({
      [shared]: red,
    });
    expect(
      sql(
        `SELECT string_agg(definition_id || ' ' || option_id, ',') FROM app.field_value WHERE task_id = '${trashed.id}'`,
      ),
    ).toBe(`${field.id} ${ownBlue}`);

    expect(
      [alone.id, both.id, elsewhere.id, trashed.id].map((id) =>
        versionOf("task", id),
      ),
    ).toEqual(versions.map((version, n) => (n === 2 ? version : version + 1)));
    // No value has changed for anybody.
    expect([alone.id, both.id].map(historyOf)).toEqual(histories);
    expect(versionOf("field_definition", shared)).toBe(definition);
    expect(
      sql(
        `SELECT version FROM app.change WHERE object_id = '${alone.id}' ORDER BY seq DESC LIMIT 1`,
      ),
    ).toBe(String(versionOf("task", alone.id)));
    // The default is one of the new options, and the other project goes on with the former field.
    expect((await newTask(project)).customFields).toEqual({
      [field.id]: ownBlue,
    });
    expect((await newTask(other)).customFields).toEqual({ [shared]: red });
    await refusal(await detach(shared, project), 409, "conflict");
  });

  it.each([
    ["text", "Text"],
    ["number", 0],
    ["date", "2027-02-28"],
    ["checkbox", false],
    ["multi_select", null],
    ["person", ids.member],
  ] as const)("keeps values of the type %s", async (type, plainValue) => {
    const project = await place("project", `Typ ${type}`, "member");
    const other = await place("project", `Typ ${type} 2`);
    const choices = [randomUUID(), randomUUID()];
    const shared = newField(
      `Feld ${type}`,
      type,
      null,
      type === "multi_select" ? choices : [],
    );
    const value: Value =
      type === "multi_select" ? [choices[1]!, choices[0]!] : plainValue;
    await bind(project, shared, { defaultValue: value });
    const alone = await newTask(project, { [shared]: value });
    const both = await newTask(project, { [shared]: value });
    await addTo(other, both.id);

    const { field, projectField } = await detached(shared, project);
    let expected: Value = value;
    if (type === "multi_select") {
      const [first, second] = await optionsOf(field.id);
      expected = [second!.id, first!.id];
    }
    expect(projectField.defaultValue).toEqual(expected);
    expect((await taskOf(alone.id)).customFields).toEqual({
      [field.id]: expected,
    });
    expect((await taskOf(both.id)).customFields).toEqual({
      ...{ [field.id]: expected, [shared]: value },
    });
  });

  it("turns the views and rules of the project, and none elsewhere", async () => {
    const project = await place("project", "Ansichten", "member");
    const other = await place("project", "Ansichten 2");
    const [red, blue] = [randomUUID(), randomUUID()];
    const shared = newField("Stufe", "single_select", null, [red, blue]);
    await bind(project, shared);
    await bind(other, shared);
    const key = `feld.${shared}`;
    const options = {
      ...{ group: key, sort: key, descending: false, columns: "status" },
      ...{ filters: { [key]: [red, "ohne"] }, fields: ["status", key] },
      widths: { [key]: 200 },
    };
    const view = (at: string, by: Name, isShared: boolean) => {
      const id = randomUUID();
      admin(`INSERT INTO app.saved_view (id, workspace_id, project_id, created_by, shared, name, presentation, options, position)
  VALUES ('${id}', '${ws.own}', '${at}', '${ids[by]}', ${isShared}, 'Ansicht', 'table', '${JSON.stringify(options)}', 1);`);
      return id;
    };
    const ofAll = view(project, "manager", true);
    const ofMember = view(project, "member", false);
    const untouched = view(other, "manager", true);
    const across = randomUUID();
    admin(`INSERT INTO app.workspace_view (id, workspace_id, created_by, kind, name, options, position)
  VALUES ('${across}', '${ws.own}', '${ids.manager}', 'tasks', 'Alle', '{"groupBy": "customFields.${shared}"}', 1);`);
    const rule = (trigger: object, action: object, at = project) =>
      post(`/projects/${at}/automations`, { trigger, action });
    const field = `customFields.${shared}`;
    const reacts = await rule(
      { type: "task.field_changed", field, value: red },
      { type: "set_field", field: "milestone", value: true },
    );
    const kept = await rule(
      { type: "task.field_changed", field, value: red },
      { type: "set_field", field: "milestone", value: true },
      other,
    );
    const task = await newTask(project, { [shared]: red });
    // After the task, which it would change.
    const sets = await rule(
      { type: "task.created" },
      { type: "set_field", field, value: blue },
    );
    const stored = (table: string, id: string) =>
      JSON.parse(
        sql(`SELECT to_jsonb(x) FROM app.${table} x WHERE x.id = '${id}'`),
      );
    const before = [
      stored("saved_view", untouched),
      stored("workspace_view", across),
      stored("automation", kept.id),
    ];
    const runs = () =>
      sql(
        `SELECT count(*) FROM app.automation_run WHERE automation_id = '${reacts.id}'`,
      );
    expect(runs()).toBe("0");

    const made = (await detached(shared, project)).field.id;
    const [ownRed, ownBlue] = (await optionsOf(made)).map(({ id }) => id);
    const turned = JSON.parse(
      JSON.stringify(options).replaceAll(shared, made).replaceAll(red, ownRed!),
    );
    for (const id of [ofAll, ofMember]) {
      expect(stored("saved_view", id)).toMatchObject({
        ...{ options: turned, version: 2 },
      });
    }
    // Only its author hears of a personal view.
    expect(
      sql(
        `SELECT account_id FROM app.change WHERE object_id = '${ofMember}' ORDER BY seq DESC LIMIT 1`,
      ),
    ).toBe(ids.member);
    expect(
      sql(
        `SELECT account_id IS NULL FROM app.change WHERE object_id = '${ofAll}' ORDER BY seq DESC LIMIT 1`,
      ),
    ).toBe("t");
    expect(stored("automation", reacts.id)).toMatchObject({
      ...{ trigger_field: `customFields.${made}`, trigger_value: ownRed },
      ...{ account_id: ids.manager, paused_at: null, version: 2 },
    });
    expect(stored("automation", sets.id)).toMatchObject({
      action: {
        type: "set_field",
        field: `customFields.${made}`,
        value: ownBlue,
      },
    });
    expect([
      stored("saved_view", untouched),
      stored("workspace_view", across),
      stored("automation", kept.id),
    ]).toEqual(before);

    // Taking over the values set nothing off, a change of the new field does.
    expect(runs()).toBe("0");
    for (const value of [null, ownRed]) {
      await ok(
        await call("PATCH", `/tasks/${task.id}`, "manager", {
          version: versionOf("task", task.id),
          customFields: { [made]: value },
        }),
      );
    }
    expect(runs()).toBe("1");
  });

  it("is refused with an old version, when the project does not use the field, and for other fields", async () => {
    const project = await place("project", "Abgelehnt");
    const shared = newField("Abgelehnt", "text");
    await refusal(await detach(shared, project), 409, "conflict");
    await bind(project, shared, { target: "project" });
    await refusal(await detach(shared, project), 409, "conflict");
    await bind(project, shared);
    expect(
      await refusal(
        await detach(shared, project, "manager", 99),
        409,
        "version_conflict",
      ),
    ).toMatchObject({ currentVersion: 1 });
    sql(
      `UPDATE app.field_definition SET archived = true WHERE id = '${shared}'`,
    );
    await refusal(await detach(shared, project), 409, "conflict");
    const own = newField("Schon eigen", "text", project);
    await bind(project, own);
    await refusal(await detach(own, project), 409, "conflict");
  });

  it("needs the right to automate of a token when a rule names the field", async () => {
    const project = await place("project", "Regeln und Token");
    const shared = newField("Regelfeld", "text");
    await bind(project, shared);
    await post(`/projects/${project}/automations`, {
      trigger: {
        type: "task.field_changed",
        field: `customFields.${shared}`,
        value: "x",
      },
      action: { type: "set_field", field: "milestone", value: true },
    });
    const before = stateOf(shared);
    await refusal(
      await detach(shared, project, "managerAgent"),
      403,
      "forbidden",
    );
    expect(stateOf(shared)).toBe(before);
    letAutomate("manager");
    expect(
      await ok(await detach(shared, project, "managerAgent")),
    ).toMatchObject({ field: { projectId: project } });
  });

  it("takes along a value that is written at the same moment", async () => {
    const project = await place("project", "Gleichzeitig");
    const shared = newField("Gleichzeitig", "text");
    await bind(project, shared);
    const task = await newTask(project, { [shared]: "alt" });
    const writer = databaseSession();
    try {
      await writer.run(
        `BEGIN; SELECT 1 FROM app.task WHERE id = '${task.id}' FOR UPDATE;`,
      );
      const answer = detach(shared, project);
      await writer.run(
        `SELECT pg_sleep(0.5), app.hold_field_types(ARRAY['${shared}'::uuid]);
UPDATE app.field_value SET text_value = 'neu' WHERE task_id = '${task.id}';
COMMIT;`,
      );
      const { field } = await ok<Detached>(await answer);
      expect((await taskOf(task.id)).customFields).toEqual({
        [field.id]: "neu",
      });
    } finally {
      await writer.end();
    }
  });
});

describe("a field of a project in a personal area", () => {
  const personal = async (who: Name, name: string) => {
    await ok(await call("PUT", `/workspaces/${ws.own}/personal-area`, who));
    return (
      await post(
        `/workspaces/${ws.own}/projects`,
        { name, personal: true },
        who,
      )
    ).id;
  };
  const valuesOf = (fieldId: string, taskId: string) =>
    sql(
      `SELECT text_value || ' ' || COALESCE(private_in::text, '-') FROM app.field_value
        WHERE definition_id = '${fieldId}' AND task_id = '${taskId}'`,
    );

  it("takes the values of tasks along that its owner does not see, without a word", async () => {
    const secret = "Tresorcode";
    const team = await inBoth("Team", "member");
    const own = await personal("manager", "Privat");
    const shared = newField("Kennwort", "text");
    await bind(team, shared);
    await bind(own, shared);
    const task = await newTask(team, { [shared]: secret });
    await addTo(own, task.id);
    leave(team, "manager");
    await refusal(await call("GET", `/tasks/${task.id}`), 404, "not_found");
    const before = await taskOf(task.id, "member");

    const answer = await detached(shared, own);
    expect(JSON.stringify(answer)).not.toContain(secret);
    expect(JSON.stringify(answer)).not.toContain(task.id);
    expect(valuesOf(answer.field.id, task.id)).toBe(`${secret} {${own}}`);
    expect(valuesOf(shared, task.id)).toBe(`${secret} -`);
    // The team notices nothing.
    expect(await taskOf(task.id, "member")).toEqual(before);
  });

  it("is not noticed by the team that detaches the field for itself", async () => {
    const team = await place("project", "Team 2", "member");
    const shared = newField("Vermerk", "text");
    await bind(team, shared);
    const unused = await personal("member", "Ohne das Feld");
    const using = (
      await post(
        `/workspaces/${ws.own}/projects`,
        { name: "Mit dem Feld", personal: true },
        "member",
      )
    ).id;
    await post(`/projects/${using}/fields`, { fieldId: shared }, "member");
    const [one, two] = [
      await newTask(team, { [shared]: "a" }),
      await newTask(team, { [shared]: "b" }),
    ];
    await addTo(unused, one.id, "member");
    await addTo(using, two.id, "member");

    const made = (await detached(shared, team)).field.id;
    expect((await taskOf(one.id)).customFields).toEqual({ [made]: "a" });
    expect((await taskOf(two.id)).customFields).toEqual({ [made]: "b" });
    expect(valuesOf(shared, one.id)).toBe("");
    expect(valuesOf(shared, two.id)).toBe(`b {${using}}`);
  });
});

describe("taking a field from the tasks of a project", () => {
  const removal = (
    projectId: string,
    binding: Binding,
    who: Who = "manager",
    version = binding.version,
  ) =>
    call("POST", `/projects/${projectId}/fields/${binding.id}/removal`, who, {
      version,
    });
  type Removed = {
    archived: boolean;
    field: Field;
    restore: (Omit<Binding, "id" | "version"> & { after: string }) | null;
  };

  it("keeps the values, and what it answers puts the field back", async () => {
    const project = await place("project", "Entfernen", "member");
    const shared = newField("Weg", "text");
    const first = await bind(project, newField("Erstes", "text"));
    const bound = await bind(project, shared, {
      ...{ required: true, alwaysShown: true, defaultValue: "a" },
    });
    await bind(project, newField("Letztes", "text"));
    const task = await newTask(project, { [shared]: "b" });
    await refusal(await removal(project, bound, "member"), 403, "forbidden");
    await refusal(
      await removal(project, bound, "manager", 99),
      409,
      "version_conflict",
    );

    const removed = await ok<Removed>(await removal(project, bound));
    expect(removed).toMatchObject({
      archived: false,
      restore: {
        ...{ fieldId: shared, required: true, alwaysShown: true },
        ...{ defaultValue: "a", after: first.id },
      },
    });
    expect((await taskOf(task.id)).customFields).toEqual({ [shared]: "b" });

    const back = await post<Binding>(
      `/projects/${project}/fields`,
      removed.restore!,
    );
    const { data } = await get<{ data: Binding[] }>(
      `/projects/${project}/fields?fields=id,fieldId`,
    );
    expect(data.map(({ id }) => id)[1]).toBe(back.id);
  });

  it("archives a field of the project alone", async () => {
    const project = await place("project", "Entfernen eigen");
    const own = newField("Nur hier", "text", project);
    const bound = await bind(project, own);
    expect(await ok<Removed>(await removal(project, bound))).toMatchObject({
      archived: true,
      field: { id: own, archived: true },
      restore: null,
    });
    await refusal(await removal(project, bound), 409, "conflict");
  });

  it("hides a value that only a personal area uses, until the team takes the field again", async () => {
    const project = await place("project", "Entfernen privat", "member");
    const { id: mine } = await post<{ id: string }>(
      `/workspaces/${ws.own}/projects`,
      { name: "Eigener Bereich", personal: true },
    );
    const shared = newField("Beides", "text");
    const bound = await bind(project, shared);
    await bind(mine, shared);
    const task = await newTask(project, { [shared]: "x" });
    await addTo(mine, task.id);
    await ok(await removal(project, bound));
    expect((await taskOf(task.id, "member")).customFields).toEqual({});
    // Also from its owner, as long as the team has the task.
    expect((await taskOf(task.id)).customFields).toEqual({});
    const hidden = versionOf("task", task.id);
    const from = cursor();
    await bind(project, shared);
    expect(await taskOf(task.id, "member")).toMatchObject({
      ...{ version: hidden + 1, customFields: { [shared]: "x" } },
    });
    // Open pages and sync clients learn of it.
    expect(toldSince(from, task.id)).toBe(`${hidden + 1}`);
  });

  it("hides a first value that is written at the same moment", async () => {
    const project = await place("project", "Entfernen gleichzeitig", "member");
    const { id: mine } = await post<{ id: string }>(
      `/workspaces/${ws.own}/projects`,
      { name: "Eigener Bereich daneben", personal: true },
    );
    const shared = newField("Daneben", "text");
    const bound = await bind(project, shared);
    await bind(mine, shared);
    const task = await newTask(project);
    await addTo(mine, task.id);
    const writer = databaseSession();
    try {
      await writer.run(
        `BEGIN; SELECT 1 FROM app.task WHERE id = '${task.id}' FOR UPDATE;
SELECT app.hold_field_types(ARRAY['${shared}'::uuid]);
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value)
  VALUES ('${ws.own}', '${shared}', 'text', '${task.id}', 'x');`,
      );
      // Neither sees what the other has not stored yet.
      const answer = removal(project, bound);
      await writer.run(`SELECT pg_sleep(0.5); COMMIT;`);
      await ok(await answer);
    } finally {
      await writer.end();
    }
    expect(
      sql(
        `SELECT private_in FROM app.field_value WHERE definition_id = '${shared}' AND task_id = '${task.id}'`,
      ),
    ).toBe(`{${mine}}`);
    expect((await taskOf(task.id, "member")).customFields).toEqual({});
  });
});

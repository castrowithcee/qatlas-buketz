import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
  admin,
  call,
  get,
  ids,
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
import { loggedSince, position } from "./protokoll-daten";
import { databaseSession, psql, waitFor } from "./stack";

// Custom fields and their options are deleted and come back. manager manages the projects here, admin the catalogs of the
// workspace but no project, so whatever lies in one is hidden from that account.

type Value = string | number | boolean | string[] | null;
type Values = Record<string, Value>;
type Task = { id: string; version: number; customFields: Values };
type Binding = {
  id: string;
  fieldId: string;
  required: boolean;
  defaultValue: Value;
};
type Field = { id: string; name: string; projectId: string | null };
type Option = { id: string; name: string; active: boolean };
type Counts = {
  total: number;
  tasks: number;
  projects: number;
  pages: number;
  hidden: number;
};
type Preview = {
  inUse: boolean;
  values: Counts;
  projects: { total: number; hidden: number; items: { id: string }[] };
  defaults: { total: number; hidden: number };
  restorableUntil: string;
};
type Trashed = {
  kind: string;
  id: string;
  name: string;
  project: { id: string } | null;
  field: { id: string } | null;
  deletedBy: { type: string; account: { id: string } } | null;
  restorableUntil: string;
  version: number;
};

const FIELDS = `/workspaces/${ws.own}/fields`;
const TRASH = `/workspaces/${ws.own}/trash/fields?limit=100`;
const NOTHING = { total: 0, tasks: 0, projects: 0, pages: 0, hidden: 0 };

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
      `INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position)
  VALUES ('${option}', '${ws.own}', '${id}', 'Wert ${n + 1}', 'red', ${n + 1});`,
  )
  .join("\n")}`);
  return id;
}
const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const bind = (projectId: string, fieldId: string, more: object = {}) =>
  post<Binding>(`/projects/${projectId}/fields`, { fieldId, ...more });
const newTask = (projectId: string, customFields: Values = {}, who?: Who) =>
  post<Task>(
    `/projects/${projectId}/tasks`,
    { title: "Aufgabe", customFields },
    who,
  );
const newPage = (path: string, customFields: Values, who?: Who) =>
  post<Task>(`${path}/pages`, { title: "Seite", customFields }, who);
const valuesOf = async (path: string, who?: Who) =>
  (await get<Task>(path, who)).customFields;
const addTo = async (projectId: string, taskId: string, who?: Who) =>
  ok(
    await call("PUT", `/tasks/${taskId}/projects/${projectId}`, who, {
      version: versionOf("task", taskId),
    }),
  );
/** The fields of its own that a project has, without those of the workspace. */
const ownOf = async (projectId: string, who?: Who) =>
  (
    await get<{ data: Field[] }>(
      `${FIELDS}?limit=100&fields=id,name,projectId`,
      who,
    )
  ).data.filter((field) => field.projectId === projectId);
const optionsOf = async (id: string, who?: Who) =>
  (await get<{ data: Option[] }>(`${FIELDS}/${id}/options?limit=100`, who))
    .data;
const bindingsOf = async (projectId: string) =>
  (
    await get<{ data: Binding[] }>(
      `/projects/${projectId}/fields?fields=id,fieldId,required,defaultValue`,
    )
  ).data;

const remove = (id: string, who: Who = "manager", version?: number) =>
  call("DELETE", `${FIELDS}/${id}`, who, undefined, {
    "If-Match": String(version ?? versionOf("field_definition", id)),
  });
const removed = async (id: string, who?: Who) =>
  ok<Trashed>(await remove(id, who));
const restore = (id: string, who: Who = "manager", version?: number) =>
  call("POST", `${FIELDS}/${id}/restore`, who, {
    version: version ?? versionOf("field_definition", id),
  });
const preview = (id: string, who?: Who) =>
  get<Preview>(`${FIELDS}/${id}/deletion-preview`, who);
const trashOf = async (who?: Who) =>
  (await get<{ data: Trashed[] }>(TRASH, who)).data;
const removeOption = (
  field: string,
  id: string,
  who: Who = "manager",
  replaceWith?: string,
) =>
  call(
    "DELETE",
    `${FIELDS}/${field}/options/${id}${replaceWith ? `?replaceWith=${replaceWith}` : ""}`,
    who,
    undefined,
    { "If-Match": String(versionOf("field_option", id)) },
  );

const stateOf = (id: string) =>
  sql(`SELECT concat(
    (SELECT d::text FROM app.field_definition d WHERE d.id = '${id}'),
    (SELECT string_agg(o::text, ';' ORDER BY o.id) FROM app.field_option o WHERE o.definition_id = '${id}'),
    (SELECT string_agg(b::text, ';' ORDER BY b.id) FROM app.project_field b WHERE b.definition_id = '${id}'),
    (SELECT string_agg(v::text, ';' ORDER BY v.id) FROM app.field_value v WHERE v.definition_id = '${id}'))`);
const requiredAt = (id: string) =>
  sql(
    `SELECT count(*) FROM app.task_requirements() r WHERE r.field_id = '${id}'`,
  );
/** Why a rule of the project that sets the field would not act. */
const ruleFault = (projectId: string, id: string) =>
  acting(
    "manager",
    `SELECT COALESCE(app.own_automation_fault('${projectId}', NULL, '{"type": "set_field", "field": "customFields.${id}"}'), 'none');`,
  );
const historyOf = (taskId: string) =>
  sql(`SELECT count(*) FROM app.task_history WHERE task_id = '${taskId}'`);
/** What the sequence of changes tells last of an object. */
const lastTold = (id: string) =>
  sql(
    `SELECT kind || ' ' || version FROM app.change WHERE workspace_id = '${ws.own}' AND object_id = '${id}' ORDER BY seq DESC LIMIT 1`,
  );
const personal = async (who: Name, name: string) => {
  await ok(await call("PUT", `/workspaces/${ws.own}/personal-area`, who));
  return (
    await post(`/workspaces/${ws.own}/projects`, { name, personal: true }, who)
  ).id;
};

beforeAll(async () => {
  await setUp();
  secure("admin", "outsider");
}, 60_000);
afterAll(tearDown);

describe("a field of a project", () => {
  it("is gone everywhere, and comes back with its values and its use", async () => {
    const project = await place("project", "Eigenes", "member");
    const [red, blue] = [randomUUID(), randomUUID()];
    const own = newField("Phase", "single_select", project, [red, blue]);
    const bound = await bind(project, own, {
      ...{ required: true, defaultValue: blue },
    });
    await bind(project, own, { target: "project" });
    await ok(
      await call("PATCH", `/projects/${project}`, "manager", {
        ...{
          version: versionOf("project", project),
          customFields: { [own]: blue },
        },
      }),
    );
    const task = await newTask(project, { [own]: red });
    const page = await newPage(`/projects/${project}`, { [own]: red });
    const bindings = await bindingsOf(project);
    expect(await preview(own)).toEqual({
      inUse: true,
      values: { total: 3, tasks: 1, projects: 1, pages: 1, hidden: 0 },
      projects: { total: 0, hidden: 0, items: [] },
      restorableUntil: expect.any(String),
    });
    expect(requiredAt(own)).toBe("1");
    expect(ruleFault(project, own)).toBe("none");
    const version = versionOf("task", task.id);
    const entries = historyOf(task.id);

    const trashed = await removed(own);
    expect(trashed).toMatchObject({
      ...{ kind: "field", id: own, name: "Phase", type: "single_select" },
      ...{ project: { id: project }, field: null },
      deletedBy: { type: "account", account: { id: ids.manager } },
    });
    expect(await ownOf(project)).toEqual([]);
    expect(await bindingsOf(project)).toEqual([]);
    await refusal(
      await call("GET", `${FIELDS}/${own}/options`),
      404,
      "not_found",
    );
    for (const path of [
      ...[`/tasks/${task.id}`, `/projects/${project}`, `/pages/${page.id}`],
    ]) {
      expect(await valuesOf(path), path).toEqual({});
    }
    expect(requiredAt(own)).toBe("0");
    expect(ruleFault(project, own)).toBe("field_unavailable");
    // It takes no value and no use any more, and nothing finds it.
    for (const response of [
      await call("PATCH", `/tasks/${task.id}`, "manager", {
        ...{ version: version + 1, customFields: { [own]: blue } },
      }),
      await call("POST", `/projects/${project}/fields`, "manager", {
        fieldId: own,
      }),
      await call(
        "GET",
        `/projects/${project}/tasks?customFields=${encodeURIComponent(JSON.stringify({ [own]: [red] }))}`,
      ),
    ]) {
      await refusal(response, 400, "invalid_request");
    }
    expect(versionOf("task", task.id)).toBe(version + 1);
    expect(historyOf(task.id)).toBe(entries);
    expect(lastTold(own)).toBe(`delete ${trashed.version}`);
    expect(lastTold(bound.id)).toMatch(/^delete /);
    expect(lastTold(task.id)).toBe(`upsert ${version + 1}`);

    // The history goes on naming it for whoever sees the project.
    const named = (who: Name) =>
      acting(
        who,
        `SELECT set_config('app.field_trash', 'on', true) \\g /dev/null
SELECT count(*) FROM field_definition WHERE id = '${own}';`,
      );
    expect(named("member")).toBe("1");
    expect(named("plain")).toBe("0");
    expect(
      acting(
        "member",
        `SELECT (SELECT count(*) FROM field_definition WHERE id = '${own}') + (SELECT count(*) FROM field_value WHERE definition_id = '${own}');`,
      ),
    ).toBe("0");

    expect(await trashOf()).toContainEqual(trashed);
    expect(await ok<Field>(await restore(own))).toMatchObject({
      ...{ id: own, projectId: project, version: trashed.version + 1 },
    });
    expect(await valuesOf(`/tasks/${task.id}`)).toEqual({ [own]: red });
    expect(await valuesOf(`/projects/${project}`)).toEqual({ [own]: blue });
    expect(await valuesOf(`/pages/${page.id}`)).toEqual({ [own]: red });
    expect(await bindingsOf(project)).toEqual(bindings);
    expect(requiredAt(own)).toBe("1");
    expect(ruleFault(project, own)).toBe("none");
    expect(lastTold(own)).toBe(`upsert ${trashed.version + 1}`);
    expect((await trashOf()).some(({ id }) => id === own)).toBe(false);
    await refusal(await restore(own), 404, "not_found");
  });

  it("takes the same right as any other change, and a token the one to delete", async () => {
    const project = await place("project", "Rechte", "member");
    const own = newField("Rechte", "text", project);
    await bind(project, own);
    await newTask(project, { [own]: "x" });
    const before = stateOf(own);
    const refusals: [Who, number, string][] = [
      ["member", 403, "forbidden"],
      ["admin", 404, "not_found"],
      ["plain", 404, "not_found"],
      ["outsider", 404, "not_found"],
    ];
    for (const [who, status, code] of refusals) {
      await refusal(await remove(own, who), status, code);
      await refusal(
        await call("GET", `${FIELDS}/${own}/deletion-preview`, who),
        ...([status, code] as const),
      );
    }
    expect(
      await refusal(await remove(own, "manager", 99), 409, "version_conflict"),
    ).toMatchObject({ currentVersion: 1 });
    expect(acting("member", `SELECT app.trash_field('${own}', 1);`)).toContain(
      "no permission to delete or restore the field",
    );

    admin(`CREATE TEMP TABLE kept AS SELECT user_id, name, token_hash, prefix FROM app.api_token WHERE user_id = '${ids.manager}';
DELETE FROM app.api_token WHERE user_id = '${ids.manager}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix, can_delete) SELECT k.*, false FROM kept k;`);
    await refusal(
      await remove(own, "managerAgent"),
      403,
      "token_right_missing",
    );
    expect(
      acting("managerAgent", `SELECT app.trash_field('${own}', 1);`),
    ).toContain("the field could not be deleted");
    expect(stateOf(own)).toBe(before);

    await removed(own);
    expect((await trashOf("member")).some(({ id }) => id === own)).toBe(false);
    for (const who of ["member", "admin", "plain"] as const) {
      await refusal(await restore(own, who), 404, "not_found");
    }
    await refusal(await restore(own, "manager", 99), 409, "version_conflict");
    await refusal(await call("GET", TRASH, "outsider"), 404, "not_found");
  });
});

describe("a field of the workspace", () => {
  it("needs the right to the catalogs with the second factor", async () => {
    const shared = newField("Für alle", "text");
    await refusal(await remove(shared, "manager"), 403, "forbidden");
    await refusal(await remove(shared, "owner"), 403, "totp_required");
    await removed(shared, "admin");
    expect((await trashOf("manager")).some(({ id }) => id === shared)).toBe(
      false,
    );
    await refusal(await restore(shared, "manager"), 404, "not_found");
    await refusal(await restore(shared, "owner"), 403, "totp_required");
    await ok(await restore(shared, "admin"));
  });

  it("goes as a whole while no project uses it, with what pages have of it", async () => {
    const unused = newField("Vertan", "text");
    expect(await preview(unused, "admin")).toMatchObject({
      ...{ inUse: false, values: NOTHING },
      projects: { total: 0, hidden: 0, items: [] },
    });
    await removed(unused, "admin");

    const teamspace = await place("teamspace", "Wissen");
    const shared = newField("Quelle", "text");
    const page = await newPage(`/teamspaces/${teamspace}`, { [shared]: "a" });
    expect(await preview(shared, "admin")).toMatchObject({
      inUse: true,
      values: { ...NOTHING, total: 1, pages: 1, hidden: 1 },
    });
    await removed(shared, "admin");
    expect(await valuesOf(`/pages/${page.id}`)).toEqual({});
    expect(
      sql(
        `SELECT field_values::text FROM app.page_version WHERE page_id = '${page.id}' ORDER BY number DESC LIMIT 1`,
      ),
    ).toBe("{}");
    await ok(await restore(shared, "admin"));
    expect(await valuesOf(`/pages/${page.id}`)).toEqual({ [shared]: "a" });
  });

  it("stays in every project that uses it as one of its own, also where nobody told of it", async () => {
    const one = await place("project", "Eins");
    const two = await place("project", "Zwei");
    const without = await place("project", "Ohne");
    const onPages = await place("project", "Nur Seiten");
    const [red, blue] = [randomUUID(), randomUUID()];
    const shared = newField("Art", "multi_select", null, [red, blue]);
    const bound = await bind(one, shared, {
      ...{ required: true, defaultValue: [blue] },
    });
    await bind(two, shared);
    const former = await bind(without, shared);
    const both = await newTask(one, { [shared]: [red, blue] });
    await addTo(two, both.id);
    const alone = await newTask(two, { [shared]: [red] });
    const left = await newTask(without, { [shared]: [blue] });
    await ok(
      await call(
        "POST",
        `/projects/${without}/fields/${former.id}/removal`,
        "manager",
        { version: 1 },
      ),
    );
    const page = await newPage(`/projects/${onPages}`, { [shared]: [red] });
    const view = randomUUID();
    admin(`INSERT INTO app.saved_view (id, workspace_id, project_id, created_by, shared, name, presentation, options, position)
  VALUES ('${view}', '${ws.own}', '${one}', '${ids.manager}', true, 'Ansicht', 'table', '{"group": "feld.${shared}"}', 1);`);
    const rule = await post(`/projects/${one}/automations`, {
      trigger: {
        ...{ type: "task.field_changed", field: `customFields.${shared}` },
        value: red,
      },
      action: {
        ...{ type: "set_field", field: `customFields.${shared}` },
        value: [blue],
      },
    });
    const ruleNow = () =>
      JSON.parse(
        sql(
          `SELECT to_jsonb(r) FROM app.automation r WHERE r.id = '${rule.id}'`,
        ),
      );
    const before = ruleNow();
    const logged = position();
    const entries = historyOf(both.id);
    const version = versionOf("task", both.id);
    expect(await preview(shared, "admin")).toMatchObject({
      inUse: true,
      values: { total: 4, tasks: 3, projects: 0, pages: 1, hidden: 4 },
      projects: { total: 3, hidden: 3, items: [] },
    });

    const answer = await removed(shared, "admin");
    const text = JSON.stringify(answer);
    for (const id of [one, two, both.id, page.id]) {
      expect(text).not.toContain(id);
    }
    const madeIn = async (project: string) => {
      const [made, ...others] = await ownOf(project);
      expect(others).toEqual([]);
      expect(made).toMatchObject({ name: "Art" });
      return {
        id: made!.id,
        options: (await optionsOf(made!.id)).map(({ id }) => id),
      };
    };
    const [inOne, inTwo, inPages] = [
      await madeIn(one),
      await madeIn(two),
      await madeIn(onPages),
    ];
    expect(await ownOf(without)).toEqual([]);
    expect(await valuesOf(`/tasks/${both.id}`)).toEqual({
      ...{ [inOne.id]: inOne.options, [inTwo.id]: inTwo.options },
    });
    expect(await valuesOf(`/tasks/${alone.id}`)).toEqual({
      [inTwo.id]: [inTwo.options[0]],
    });
    expect(await valuesOf(`/pages/${page.id}`)).toEqual({
      [inPages.id]: [inPages.options[0]],
    });
    expect(await bindingsOf(one)).toEqual([
      {
        ...{ id: bound.id, fieldId: inOne.id, required: true },
        defaultValue: [inOne.options[1]],
      },
    ]);
    expect(
      sql(
        `SELECT options ->> 'group' FROM app.saved_view WHERE id = '${view}'`,
      ),
    ).toBe(`feld.${inOne.id}`);
    expect(lastTold(view)).toBe("upsert 2");
    // The rule goes on for whom it did, as if nobody had changed it, and the log only tells of the field.
    const field = `customFields.${inOne.id}`;
    expect(ruleNow()).toEqual({
      ...{ ...before, version: 2, trigger_field: field, watches: field },
      trigger_value: inOne.options[0],
      published: JSON.parse(
        JSON.stringify(before.published)
          .replaceAll(shared, inOne.id)
          .replaceAll(red, inOne.options[0]!)
          .replaceAll(blue, inOne.options[1]!),
      ),
      action: { type: "set_field", field, value: [inOne.options[1]] },
    });
    expect(loggedSince(ws.own, logged)).toMatchObject([
      { kind: "field", id: shared, account: ids.admin },
    ]);
    expect(versionOf("task", both.id)).toBe(version + 1);
    expect(historyOf(both.id)).toBe(entries);
    expect(lastTold(both.id)).toBe(`upsert ${version + 1}`);
    expect(lastTold(inOne.id)).toBe("upsert 1");
    expect(await valuesOf(`/tasks/${left.id}`)).toEqual({});

    await ok(await restore(shared, "admin"));
    // The projects keep what they have got, only the value that was in none of them is back.
    expect(await valuesOf(`/tasks/${left.id}`)).toEqual({ [shared]: [blue] });
    expect(await valuesOf(`/tasks/${alone.id}`)).toEqual({
      [inTwo.id]: [inTwo.options[0]],
    });
    expect((await bindingsOf(one)).map(({ fieldId }) => fieldId)).toEqual([
      inOne.id,
    ]);
  });

  it("tells nothing of a personal area that uses it, and takes nothing from it", async () => {
    const shared = newField("Vermerk", "text");
    const mine = await personal("member", "Privat");
    await post(`/projects/${mine}/fields`, { fieldId: shared }, "member");
    const task = await newTask(mine, { [shared]: "geheim" }, "member");
    expect(await preview(shared, "admin")).toMatchObject({
      ...{ inUse: false, values: NOTHING },
      projects: { total: 0, hidden: 0, items: [] },
    });
    await removed(shared, "admin");
    const [made] = await ownOf(mine, "member");
    expect(await valuesOf(`/tasks/${task.id}`, "member")).toEqual({
      [made!.id]: "geheim",
    });
    await ok(await restore(shared, "admin"));
    expect(
      sql(
        `SELECT count(*) FROM app.field_value WHERE definition_id = '${shared}'`,
      ),
    ).toBe("0");
  });

  it("takes along a value that is written at the same moment", async () => {
    const project = await place("project", "Gleichzeitig");
    const shared = newField("Gleichzeitig", "text");
    await bind(project, shared);
    const task = await newTask(project);
    const writer = databaseSession();
    try {
      await writer.run(
        `BEGIN; SELECT 1 FROM app.task WHERE id = '${task.id}' FOR UPDATE;
SELECT app.hold_field_types(ARRAY['${shared}'::uuid]);
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value)
  VALUES ('${ws.own}', '${shared}', 'text', '${task.id}', 'neu');`,
      );
      const answer = remove(shared, "admin");
      await writer.run(`SELECT pg_sleep(0.5); COMMIT;`);
      await ok(await answer);
    } finally {
      await writer.end();
    }
    const [made] = await ownOf(project);
    expect(await valuesOf(`/tasks/${task.id}`)).toEqual({ [made!.id]: "neu" });
  });
});

describe("when the time in the trash is over", () => {
  it("nobody brings a field back, and the worker leaves only its name", async () => {
    const project = await place("project", "Frist");
    const own = newField("Abgelaufen", "text", project);
    await bind(project, own);
    await newTask(project, { [own]: "x" });
    await removed(own);
    sql(
      `UPDATE app.field_definition SET deleted_at = now() - interval '9999 days' WHERE id = '${own}'`,
    );
    await refusal(await restore(own), 404, "not_found");
    expect((await trashOf()).some(({ id }) => id === own)).toBe(false);
    psql("buketz_app", "INSERT INTO job (type) VALUES ('fields.purge')");
    const left = await waitFor(
      async () =>
        sql(`SELECT concat_ws(' ', d.name, d.description, d.purge_started_at IS NOT NULL,
          (SELECT count(*) FROM app.field_value v WHERE v.definition_id = d.id),
          (SELECT count(*) FROM app.project_field b WHERE b.definition_id = d.id))
          FROM app.field_definition d WHERE d.id = '${own}'`),
      (state) => state === "Abgelaufen  t 0 0",
      60_000,
      200,
    );
    expect(left).toBe("Abgelaufen  t 0 0");
  });
});

describe("an option", () => {
  const optionsField = async (name: string, type = "single_select") => {
    const project = await place("project", name, "member");
    const options = [randomUUID(), randomUUID(), randomUUID()] as const;
    const own = newField(name, type, project, [...options]);
    return { project, own, options };
  };
  const optionPreview = (field: string, id: string, who?: Who) =>
    get<Preview>(`${FIELDS}/${field}/options/${id}/deletion-preview`, who);

  it("that nothing has goes as a whole and comes back", async () => {
    const { own, options } = await optionsField("Unbenutzt");
    const [red, blue, green] = options;
    expect(await optionPreview(own, blue)).toMatchObject({
      ...{ inUse: false, values: NOTHING, defaults: { total: 0, hidden: 0 } },
    });
    await refusal(await removeOption(own, blue, "member"), 403, "forbidden");
    const { deleted, version } = await ok<{
      deleted: boolean;
      version: number;
    }>(await removeOption(own, blue));
    expect(deleted).toBe(true);
    expect((await optionsOf(own)).map(({ id }) => id)).toEqual([red, green]);
    await refusal(await removeOption(own, blue), 404, "not_found");
    expect(await trashOf()).toContainEqual(
      expect.objectContaining({
        ...{ kind: "option", id: blue, name: "Wert 2", version },
        field: expect.objectContaining({ id: own }),
      }),
    );
    expect(lastTold(blue)).toBe(`delete ${version}`);
    await ok(
      await call(
        "POST",
        `${FIELDS}/${own}/options/${blue}/restore`,
        "manager",
        { version },
      ),
    );
    expect(await optionsOf(own)).toMatchObject([
      ...[{ id: red }, { id: blue, active: true }, { id: green }],
    ]);
  });

  it("that a value has stays readable and cannot be chosen any more", async () => {
    const { project, own, options } = await optionsField("Benutzt");
    const [red, blue] = options;
    await bind(project, own, { defaultValue: blue });
    const task = await newTask(project, { [own]: red });
    expect(await optionPreview(own, red)).toMatchObject({
      inUse: true,
      values: { ...NOTHING, total: 1, tasks: 1 },
    });
    for (const id of [red, blue]) {
      expect(await ok(await removeOption(own, id))).toMatchObject({
        ...{ deleted: false, restorableUntil: null },
      });
    }
    expect(await valuesOf(`/tasks/${task.id}`)).toEqual({ [own]: red });
    expect((await optionsOf(own)).map(({ active }) => active)).toEqual([
      ...[false, false, true],
    ]);
    await refusal(
      await call("POST", `/projects/${project}/tasks`, "manager", {
        ...{ title: "Neu", customFields: { [own]: red } },
      }),
      400,
      "invalid_request",
    );
  });

  it("is replaced everywhere, and the history tells it", async () => {
    const { project, own, options } = await optionsField(
      "Ersetzt",
      "multi_select",
    );
    const [red, blue, green] = options;
    await bind(project, own, { defaultValue: [red, green] });
    const one = await newTask(project, { [own]: [red, green] });
    const two = await newTask(project, { [own]: [red, blue] });
    const other = await newTask(project, { [own]: [green] });
    const page = await newPage(`/projects/${project}`, { [own]: [red] });
    for (const target of [red, randomUUID()]) {
      await refusal(
        await removeOption(own, red, "manager", target),
        400,
        "invalid_request",
      );
    }
    expect(
      await ok(await removeOption(own, red, "manager", blue)),
    ).toMatchObject({ deleted: true });
    expect(await valuesOf(`/tasks/${one.id}`)).toEqual({
      [own]: [blue, green],
    });
    expect(await valuesOf(`/tasks/${two.id}`)).toEqual({ [own]: [blue] });
    expect(await valuesOf(`/pages/${page.id}`)).toEqual({ [own]: [blue] });
    expect(
      [one, two, other].map(
        ({ id, version }) => versionOf("task", id) - version,
      ),
    ).toEqual([1, 1, 0]);
    expect((await bindingsOf(project))[0]!.defaultValue).toEqual([green, blue]);
    expect(
      sql(
        `SELECT old_value::text || ' ' || new_value::text FROM app.task_history WHERE task_id = '${two.id}' ORDER BY seq DESC LIMIT 1`,
      ),
    ).toBe(`["${red}", "${blue}"] ["${blue}"]`);
  });

  it("that only a personal area uses is deleted for everybody else and stays readable there", async () => {
    const [red, blue] = [randomUUID(), randomUUID()];
    const shared = newField("Still", "single_select", null, [red, blue]);
    const mine = await personal("member", "Privat 2");
    await post(`/projects/${mine}/fields`, { fieldId: shared }, "member");
    const task = await newTask(mine, { [shared]: red }, "member");
    expect(await optionPreview(shared, red, "admin")).toMatchObject({
      ...{ inUse: false, values: NOTHING },
    });
    expect(await ok(await removeOption(shared, red, "admin"))).toMatchObject({
      deleted: true,
    });
    expect((await optionsOf(shared, "admin")).map(({ id }) => id)).toEqual([
      blue,
    ]);
    expect(await optionsOf(shared, "member")).toMatchObject([
      ...[{ id: red, name: "Wert 1", active: false }, { id: blue }],
    ]);
    expect(await valuesOf(`/tasks/${task.id}`, "member")).toEqual({
      [shared]: red,
    });

    // The field of its own that the area gets has the option as well.
    await removed(shared, "admin");
    const [made] = await ownOf(mine, "member");
    const options = await optionsOf(made!.id, "member");
    expect(options).toMatchObject([
      ...[
        { name: "Wert 1", active: false },
        { name: "Wert 2", active: true },
      ],
    ]);
    expect(await valuesOf(`/tasks/${task.id}`, "member")).toEqual({
      [made!.id]: options[0]!.id,
    });
  });
});

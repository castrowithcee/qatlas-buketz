import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The field settings of a project with their server actions, used the way a browser without
// JavaScript uses them: take a form of the page, fill it in, post it.
const run = randomBytes(4).toString("hex");
const origin = new URL(baseUrl).origin;
const names = [
  "manager",
  "editor",
  "viewer",
  "member", // member of the workspace, not of the project
  "outsider", // manages a project of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = { own: randomUUID(), other: randomUUID() };
const catalog = {
  text: randomUUID(),
  date: randomUUID(),
  choice: randomUUID(),
  person: randomUUID(),
};
const chosen = randomUUID();
const cookies = {} as Record<Name, string>;
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const path = (workspace = ws.own, id = project.own) =>
  `/workspaces/${workspace}/projekte/${id}/einstellungen/felder`;
const get = (url: string, who: Name) =>
  fetch(new URL(url, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function page(who: Name = "manager"): Promise<string> {
  const response = await get(path(), who);
  expect(response.status, who).toBe(200);
  return response.text();
}
async function newTaskPage(): Promise<string> {
  const response = await get(
    `/workspaces/${ws.own}/projekte/${project.own}/aufgaben/neu`,
    "manager",
  );
  expect(response.status).toBe(200);
  return response.text();
}

const unescape = (text: string) =>
  text
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** The hidden inputs of a form, among them those that name the server action. */
type Form = Record<string, string>;
function forms(html: string): { hidden: Form; body: string }[] {
  return [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)].map(
    ([, body]) => ({
      body: body!,
      hidden: Object.fromEntries(
        [
          ...body!.matchAll(
            /<input type="hidden" name="([^"]*)"(?: value="([^"]*)")?\/>/g,
          ),
        ].map(([, name, value]) => [name!, unescape(value ?? "")]),
      ),
    }),
  );
}
function formWhere(
  html: string,
  test: (hidden: Form, body: string) => boolean,
): Form {
  const found = forms(html).find(({ hidden, body }) => test(hidden, body));
  expect(found, "form on the page").toBeDefined();
  return found!.hidden;
}
/** Posts a form; the answer is the page with the message of the action. */
async function submit(
  form: Form,
  entered: Form,
  who: Name = "manager",
  url = path(),
): Promise<{ status: number; html: string }> {
  const body = new FormData();
  for (const [name, value] of Object.entries({ ...form, ...entered })) {
    body.append(name, value);
  }
  const response = await fetch(new URL(url, baseUrl), {
    method: "POST",
    headers: { Cookie: cookies[who], Origin: origin },
    body,
    redirect: "manual",
  });
  return { status: response.status, html: await response.text() };
}
async function accepted(
  form: Form,
  entered: Form,
  who: Name = "manager",
): Promise<string> {
  const { status, html } = await submit(form, entered, who);
  expect(status).toBe(200);
  expect(html).not.toContain('role="alert"');
  return html;
}

const addForm = (html: string, target: string) =>
  formWhere(
    html,
    (hidden, body) =>
      hidden.target === target && body.includes('name="fieldId"'),
  );
const createForm = (html: string, target: string) =>
  formWhere(
    html,
    (hidden) => hidden.target === target && "workspaceId" in hidden,
  );
const bindingForm = (html: string, binding: string) =>
  formWhere(html, (hidden) => hidden.bindingId === binding && "base" in hidden);
const orderForm = (html: string, binding: string) =>
  formWhere(
    html,
    (hidden) => hidden.bindingId === binding && "upAfter" in hidden,
  );
const valueForm = (html: string, field: string) =>
  formWhere(
    html,
    (hidden) =>
      hidden.fieldId === field && "projectId" in hidden && "type" in hidden,
  );
const fieldForm = (html: string, field: string) =>
  formWhere(
    html,
    (hidden) =>
      hidden.fieldId === field && "baseName" in hidden && !hidden.optionId,
  );
const newOptionForm = (html: string, field: string) =>
  formWhere(
    html,
    (hidden) =>
      hidden.fieldId === field &&
      "workspaceId" in hidden &&
      !("baseName" in hidden),
  );

const sql = (query: string) => psql("postgres", query);
const binding = (field: string, target: string) =>
  sql(
    `SELECT id FROM app.project_field WHERE project_id = '${project.own}' AND definition_id = '${field}' AND target = '${target}'`,
  );
const settings = (id: string) =>
  sql(
    `SELECT required || '|' || coalesce(default_value #>> '{}', '-') FROM app.project_field WHERE id = '${id}'`,
  );
const order = (target: string) =>
  sql(
    `SELECT string_agg(f.name, ',' ORDER BY b.position, b.id) FROM app.project_field b
       JOIN app.field_definition f ON f.id = b.definition_id
      WHERE b.project_id = '${project.own}' AND b.target = '${target}'`,
  );
const value = (field: string) =>
  sql(
    `SELECT coalesce((SELECT coalesce(text_value, date_value::text, option_id::text, account_id::text)
       FROM app.field_value WHERE project_id = '${project.own}' AND definition_id = '${field}'), '-')`,
  );
/** Everything a refused request could have changed in either workspace. */
const state = () =>
  sql(
    `SELECT concat_ws('#',
       (SELECT string_agg(x::text, ';' ORDER BY id) FROM app.field_definition x WHERE workspace_id IN ('${ws.own}', '${ws.other}')),
       (SELECT string_agg(x::text, ';' ORDER BY id) FROM app.field_option x WHERE workspace_id IN ('${ws.own}', '${ws.other}')),
       (SELECT string_agg(x::text, ';' ORDER BY id) FROM app.project_field x WHERE workspace_id IN ('${ws.own}', '${ws.other}')),
       (SELECT string_agg(x::text, ';' ORDER BY id) FROM app.field_value x WHERE workspace_id IN ('${ws.own}', '${ws.other}')),
       (SELECT string_agg(x::text, ';' ORDER BY id) FROM app.project x WHERE workspace_id IN ('${ws.own}', '${ws.other}')))`,
  );

/** Adds a field of the catalog on the page and returns the binding. */
async function add(field: string, target: string): Promise<string> {
  await accepted(addForm(await page(), target), { fieldId: field });
  return binding(field, target);
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const workspaceMember = (workspace: string, n: Name) =>
    `('${workspace}', '${ids[n]}', ${role("member")})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const definition = (id: string, name: string, type: string) =>
    `('${id}', '${ws.own}', '${name} ${run}', '${type}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n} ${run}', '${n}-projektfelder-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'PF 1 ${run}'), ('${ws.other}', 'PF 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    workspaceMember(ws.own, "manager"),
    workspaceMember(ws.own, "editor"),
    workspaceMember(ws.own, "viewer"),
    workspaceMember(ws.own, "member"),
    workspaceMember(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project.own}', '${ws.own}', 'P ${run}'), ('${project.other}', '${ws.other}', 'Q ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(project.own, ws.own, "manager", "project_manager"),
    projectMember(project.own, ws.own, "editor", "project_editor"),
    projectMember(project.own, ws.own, "viewer", "project_viewer"),
    projectMember(project.other, ws.other, "outsider", "project_manager"),
  ].join(",")};
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ${[
    definition(catalog.text, "Notiz", "text"),
    definition(catalog.date, "Termin", "date"),
    definition(catalog.choice, "Stufe", "single_select"),
    definition(catalog.person, "Kontakt", "person"),
  ].join(",")};
INSERT INTO app.field_option (id, workspace_id, definition_id, name, position, color) VALUES
  ('${chosen}', '${ws.own}', '${catalog.choice}', 'Hoch', 1, 'red');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

describe("the field settings of a project", () => {
  it("adds fields of the catalog, and the task form shows them", async () => {
    expect(await newTaskPage()).not.toContain(`name="field.${catalog.text}"`);
    for (const id of [catalog.text, catalog.date, catalog.choice]) {
      await add(id, "task");
    }
    expect(order("task")).toBe(`Notiz ${run},Termin ${run},Stufe ${run}`);
    const form = await newTaskPage();
    for (const id of [catalog.text, catalog.date, catalog.choice]) {
      expect(form).toContain(`name="field.${id}"`);
    }
  });

  it("changes required, default value and place", async () => {
    const text = binding(catalog.text, "task");
    const date = binding(catalog.date, "task");
    await accepted(bindingForm(await page(), text), {
      required: "on",
      value: "Vorgabe",
    });
    expect(settings(text)).toBe("true|Vorgabe");
    expect(await page()).toContain(
      "Standardwerte wirken nur bei neuen Aufgaben.",
    );
    expect(await newTaskPage()).toContain("Vorgabe");

    const press = async (id: string, intent: string) =>
      accepted(orderForm(await page(), id), { intent });
    await press(date, "up");
    expect(order("task")).toBe(`Termin ${run},Notiz ${run},Stufe ${run}`);
    await press(date, "down");
    await press(date, "down");
    expect(order("task")).toBe(`Notiz ${run},Stufe ${run},Termin ${run}`);
  });

  it("refuses an invalid default value and keeps it in the form", async () => {
    const date = binding(catalog.date, "task");
    const before = state();
    const { status, html } = await submit(bindingForm(await page(), date), {
      value: "2026-02-30",
      required: "on",
    });
    expect(status).toBe(200);
    expect(html).toContain("Das ist kein gültiges Datum.");
    expect(html).toContain('value="2026-02-30"');
    expect(state()).toBe(before);
  });

  it("keeps a default whose option is inactive while required changes", async () => {
    const id = binding(catalog.choice, "task");
    await accepted(bindingForm(await page(), id), { value: chosen });
    sql(`UPDATE app.field_option SET active = false WHERE id = '${chosen}'`);
    await accepted(bindingForm(await page(), id), {
      value: chosen,
      required: "on",
    });
    expect(settings(id)).toBe(`true|${chosen}`);
    sql(`UPDATE app.field_option SET active = true WHERE id = '${chosen}'`);
  });

  it("creates fields of the project alone and keeps them", async () => {
    await accepted(createForm(await page(), "task"), {
      name: `Eigenes ${run}`,
      type: "multi_select",
    });
    const own = sql(
      `SELECT id FROM app.field_definition WHERE project_id = '${project.own}' AND name = 'Eigenes ${run}'`,
    );
    expect(binding(own, "task")).not.toBe("");
    await accepted(newOptionForm(await page(), own), {
      name: "Erste",
      color: "blue",
    });
    await accepted(fieldForm(await page(), own), {
      intent: "save",
      name: `Umbenannt ${run}`,
    });
    await accepted(fieldForm(await page(), own), {
      intent: "archive",
      name: "",
    });
    expect(
      sql(
        `SELECT name || '|' || archived FROM app.field_definition WHERE id = '${own}'`,
      ),
    ).toBe(`Umbenannt ${run}|true`);
    expect(await newTaskPage()).not.toContain(`name="field.${own}"`);
  });

  it("shows and changes the values of the fields of the project", async () => {
    await add(catalog.text, "project");
    await add(catalog.person, "project");
    await accepted(valueForm(await page(), catalog.text), {
      value: "Projektwert",
    });
    await accepted(valueForm(await page(), catalog.person), {
      value: ids.editor,
    });
    expect(value(catalog.text)).toBe("Projektwert");
    expect(value(catalog.person)).toBe(ids.editor);
    expect(await page("viewer")).toContain("Projektwert");
  });

  it("reports a stale change and keeps what was entered", async () => {
    const text = binding(catalog.text, "task");
    const staleBinding = bindingForm(await page(), text);
    const staleValue = valueForm(await page(), catalog.text);
    sql(`UPDATE app.project_field SET required = false WHERE id = '${text}'`);
    sql(
      `UPDATE app.project SET name = 'neu ${run}', version = version + 1 WHERE id = '${project.own}'`,
    );
    const before = state();
    for (const form of [staleBinding, staleValue]) {
      const { status, html } = await submit(form, { value: "Meine Eingabe" });
      expect(status).toBe(200);
      expect(html).toContain("inzwischen geändert.");
      expect(html).toContain("Meine Eingabe</textarea>");
    }
    expect(state()).toBe(before);
  });
});

describe("access", () => {
  it("lets editors change values only, viewers look, and nobody else at all", async () => {
    const text = binding(catalog.text, "task");
    const html = await page();
    const attempts: [Form, Form][] = [
      [addForm(html, "project"), { fieldId: catalog.date }],
      [createForm(html, "task"), { name: "Fremd", type: "text" }],
      [bindingForm(html, text), { value: "Fremd" }],
      [orderForm(html, text), { intent: "down" }],
      [valueForm(html, catalog.text), { value: "Fremd" }],
    ];
    const before = state();

    for (const who of ["editor", "viewer"] as const) {
      const seen = await page(who);
      expect(seen, who).toContain(`Notiz ${run}`);
      expect(seen, who).toContain("Projektwert");
      for (const name of ["bindingId", "target", "workspaceId"]) {
        expect(seen, who).not.toContain(`name="${name}"`);
      }
      // The last attempt is a value, which an editor may change.
      for (const [form, entered] of attempts.slice(
        0,
        who === "editor" ? -1 : undefined,
      )) {
        await submit(form, entered, who);
      }
    }
    expect(await page("viewer")).not.toContain('name="fieldId"');
    for (const who of ["member", "outsider"] as const) {
      expect((await get(path(), who)).status, who).toBe(404);
      for (const [form, entered] of attempts) {
        await submit(form, entered, who);
      }
    }
    // Through the own project: the ids of the other one do not belong to it.
    for (const [form, entered] of attempts) {
      await submit(
        form,
        {
          ...entered,
          ...("projectId" in form && { projectId: project.other }),
          ...("workspaceId" in form && { workspaceId: ws.other }),
        },
        "outsider",
        path(ws.other, project.other),
      );
    }
    // Only the own field of the other project could be created this way, nothing of this one.
    sql(
      `DELETE FROM app.project_field WHERE project_id = '${project.other}';
       DELETE FROM app.field_definition WHERE project_id = '${project.other}'`,
    );
    expect(state()).toBe(before);

    // The same forms do change something in the right hands.
    await accepted(...attempts[4]!);
    expect(value(catalog.text)).toBe("Fremd");
    await accepted(
      valueForm(await page("editor"), catalog.text),
      { value: "Vom Bearbeiter" },
      "editor",
    );
    expect(value(catalog.text)).toBe("Vom Bearbeiter");
  });
});

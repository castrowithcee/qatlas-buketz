import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { actionId, invoke, invokeForm } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { visible } from "./visible";

// What the field settings of a project show to whom, and whom their server actions obey.
const run = randomBytes(4).toString("hex");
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
async function page(who: Name): Promise<string> {
  const response = await get(path(), who);
  expect(response.status, who).toBe(200);
  return response.text();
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
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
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
  ${names.map((n) => `('${ids[n]}', '${n} ${run}', '${n}-projektfelder-${run}@qatlas-one.test', true)`).join(",")};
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
  ('${chosen}', '${ws.own}', '${catalog.choice}', 'Hoch', 1, 'red');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ('${ws.own}', '${project.own}', '${catalog.choice}', 'task', 1),
  ('${ws.own}', '${project.own}', '${catalog.text}', 'project', 1);
INSERT INTO app.field_value (workspace_id, definition_id, type, project_id, text_value) VALUES
  ('${ws.own}', '${catalog.text}', 'text', '${project.own}', 'Projektwert');`,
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
  it("shows the fields to who sees the project, the actions by right", async () => {
    for (const who of ["manager", "editor", "viewer"] as const) {
      const seen = await page(who);
      expect(seen, who).toContain(`Stufe ${run}`);
      expect(seen, who).toContain("Projektwert");
      expect(seen.includes("Feld hinzufügen"), who).toBe(who === "manager");
      expect(seen.includes(`Aktionen für Notiz ${run}`), who).toBe(
        who !== "viewer",
      );
      // A field of the workspace is renamed there.
      expect(visible(seen), who).not.toContain("Umbenennen");
    }
    for (const who of ["member", "outsider"] as const) {
      expect((await get(path(), who)).status, who).toBe(404);
    }
  });
});

const sql = (query: string) => psql("postgres", query);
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
const version = (
  table: "field_definition" | "field_option" | "project_field" | "project",
  id: string,
) => sql(`SELECT version FROM app.${table} WHERE id = '${id}'`);
const binding = (field: string, target = "task") =>
  sql(
    `SELECT id FROM app.project_field WHERE project_id = '${project.own}' AND definition_id = '${field}' AND target = '${target}'`,
  );
const settings = (id: string) =>
  sql(
    `SELECT required || '|' || coalesce(default_value #>> '{}', '-') FROM app.project_field WHERE id = '${id}'`,
  );
const first = () =>
  sql(
    `SELECT definition_id FROM app.project_field WHERE project_id = '${project.own}' AND target = 'task'
      ORDER BY position, id LIMIT 1`,
  );
const value = (field: string) =>
  sql(
    `SELECT text_value FROM app.field_value WHERE project_id = '${project.own}' AND definition_id = '${field}'`,
  );
const definition = (id: string) =>
  sql(
    `SELECT name || '|' || type || '|' || archived FROM app.field_definition WHERE id = '${id}'`,
  );

/** One call of a server action of the page, as its scripts send it. */
type Call = {
  action: string;
  /** Whether the action takes its previous state before the form. */
  stateful?: boolean;
  fields: Record<string, string>;
};
const actions = new Map<string, Promise<string>>();
async function call(
  { action, stateful, fields }: Call,
  who: Name,
  url = path(),
): Promise<string> {
  if (!actions.has(action)) {
    actions.set(action, actionId(path(), cookies.manager, action));
  }
  return (stateful ? invoke : invokeForm)(
    url,
    cookies[who],
    await actions.get(action)!,
    Object.entries(fields),
  );
}

const setBinding = (id: string, preset: string): Call => ({
  action: "changeBindingAction",
  stateful: true,
  fields: {
    projectId: project.own,
    bindingId: id,
    type: "text",
    version: version("project_field", id),
    base: "null",
    baseRequired: "false",
    required: "on",
    value: preset,
  },
});
const moveToFront = (id: string): Call => ({
  action: "moveFieldAction",
  fields: {
    projectId: project.own,
    bindingId: id,
    version: version("project_field", id),
    after: "",
  },
});
const saveValue = (entered: string): Call => ({
  action: "saveValueAction",
  stateful: true,
  fields: {
    projectId: project.own,
    fieldId: catalog.text,
    type: "text",
    version: version("project", project.own),
    value: entered,
  },
});
const rename = (fieldId: string, name: string): Call => ({
  action: "changeEntryAction",
  fields: {
    workspaceId: ws.own,
    fieldId,
    name,
    version: version("field_definition", fieldId),
  },
});

/** A field of the project alone with one option, bound to its tasks. */
function makeOwnField(name: string, type: string) {
  const id = randomUUID();
  const optionId = randomUUID();
  sql(
    `INSERT INTO app.field_definition (id, workspace_id, project_id, name, type)
       VALUES ('${id}', '${ws.own}', '${project.own}', '${name}', '${type}');
     ${type === "single_select" ? `INSERT INTO app.field_option (id, workspace_id, definition_id, name, position, color) VALUES ('${optionId}', '${ws.own}', '${id}', 'Eins', 1, 'red');` : ""}
     INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position)
       VALUES ('${ws.own}', '${project.own}', '${id}', 'task', 9)`,
  );
  return { id, optionId };
}

describe("the actions of the field settings", () => {
  beforeAll(() => {
    sql(
      `INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
         ('${ws.own}', '${project.own}', '${catalog.text}', 'task', 2),
         ('${ws.own}', '${project.own}', '${catalog.date}', 'task', 3)`,
    );
  });

  it("lets editors change values only, viewers look, and nobody else at all", async () => {
    const choice = makeOwnField("Eigene Auswahl", "single_select");
    const converted = makeOwnField("Eigener Text", "text");
    const preview = await call(
      {
        action: "convertFieldAction",
        stateful: true,
        fields: {
          workspaceId: ws.own,
          fieldId: converted.id,
          to: "number",
          intent: "preview",
        },
      },
      "manager",
    );
    const text = binding(catalog.text);
    const attempts: [Call, () => string, () => string][] = [
      [
        {
          action: "addFieldAction",
          stateful: true,
          fields: {
            projectId: project.own,
            fieldId: catalog.person,
            target: "task",
          },
        },
        () => String(binding(catalog.person) !== ""),
        () => "true",
      ],
      [
        {
          action: "createFieldAction",
          fields: {
            workspaceId: ws.own,
            projectId: project.own,
            target: "task",
            name: "Angelegt",
            type: "text",
          },
        },
        () =>
          sql(
            `SELECT count(*) FROM app.project_field b JOIN app.field_definition f ON f.id = b.definition_id
              WHERE f.project_id = '${project.own}' AND f.name = 'Angelegt'`,
          ),
        () => "1",
      ],
      [setBinding(text, "Vorgabe"), () => settings(text), () => "true|Vorgabe"],
      [moveToFront(binding(catalog.date)), first, () => catalog.date],
      [
        rename(choice.id, "Umbenannt"),
        () => definition(choice.id),
        () => "Umbenannt|single_select|false",
      ],
      [
        {
          action: "createOptionAction",
          fields: {
            workspaceId: ws.own,
            fieldId: choice.id,
            name: "Zwei",
            color: "blue",
          },
        },
        () =>
          sql(
            `SELECT count(*) FROM app.field_option WHERE definition_id = '${choice.id}'`,
          ),
        () => "2",
      ],
      [
        {
          action: "changeOptionAction",
          fields: {
            workspaceId: ws.own,
            fieldId: choice.id,
            optionId: choice.optionId,
            version: version("field_option", choice.optionId),
            active: "false",
          },
        },
        () =>
          sql(
            `SELECT active FROM app.field_option WHERE id = '${choice.optionId}'`,
          ),
        () => "f",
      ],
      [
        {
          action: "convertFieldAction",
          stateful: true,
          fields: {
            workspaceId: ws.own,
            fieldId: converted.id,
            to: "number",
            intent: "convert",
            state: preview.match(/"state":"([^"]+)"/)![1]!,
          },
        },
        () => definition(converted.id),
        () => "Eigener Text|number|false",
      ],
      // Last, since editors may do this one.
      [saveValue("Neuer Wert"), () => value(catalog.text), () => "Neuer Wert"],
    ];
    const before = state();

    for (const [index, [attempt]] of attempts.entries()) {
      const refused: Name[] = ["viewer", "member", "outsider"];
      if (index < attempts.length - 1) refused.push("editor");
      for (const who of refused) await call(attempt, who);
      // Through the own project: the ids of this one do not belong to it. Creating there would
      // be the outsider's right.
      if (attempt.action !== "createFieldAction") {
        const { fields } = attempt;
        await call(
          {
            ...attempt,
            fields: {
              ...fields,
              ...("projectId" in fields && { projectId: project.other }),
              ...("workspaceId" in fields && { workspaceId: ws.other }),
            },
          },
          "outsider",
          path(ws.other, project.other),
        );
      }
    }
    expect(state()).toBe(before);

    for (const [attempt, stored, expected] of attempts) {
      await call(attempt, "manager");
      expect(stored(), attempt.action).toBe(expected());
    }
    await call(saveValue("Vom Bearbeiter"), "editor");
    expect(value(catalog.text)).toBe("Vom Bearbeiter");
  });

  it("lets a manager without rights in the workspace change only fields of the project", async () => {
    const own = makeOwnField("Nur hier", "text");
    const shared = rename(catalog.text, "Fremd");
    const before = state();
    await call(shared, "manager");
    expect(state()).toBe(before);
    await call(rename(own.id, "Meins"), "manager");
    expect(definition(own.id)).toBe("Meins|text|false");
  });

  it("reports a stale change and takes it on the current version", async () => {
    const own = makeOwnField("Veraltet", "text");
    const text = binding(catalog.text);
    const stale: [() => Call, () => string, () => string][] = [
      [
        () => setBinding(text, "Meine Vorgabe"),
        () => settings(text),
        () => "true|Meine Vorgabe",
      ],
      // Behind the date field since the test above, so moving it shows.
      [() => moveToFront(text), first, () => catalog.text],
      [
        () => saveValue("Meine Eingabe"),
        () => value(catalog.text),
        () => "Meine Eingabe",
      ],
      [
        () => rename(own.id, "Mein Name"),
        () => definition(own.id),
        () => "Mein Name|text|false",
      ],
    ];
    const outdated = stale.map(([attempt]) => attempt());
    sql(
      `UPDATE app.project_field SET required = NOT required WHERE id = '${text}';
       UPDATE app.project SET name = 'neu ${run}', version = version + 1 WHERE id = '${project.own}';
       UPDATE app.field_definition SET name = 'Fremd' WHERE id = '${own.id}'`,
    );
    const before = state();
    for (const attempt of outdated) {
      expect(await call(attempt, "manager"), attempt.action).toContain(
        "inzwischen geändert",
      );
    }
    expect(state()).toBe(before);

    for (const [attempt, stored, expected] of stale) {
      await call(attempt(), "manager");
      expect(stored()).toBe(expected());
    }
  });
});

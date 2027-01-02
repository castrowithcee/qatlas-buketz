import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { actionId, invoke, invokeForm } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { visible } from "./visible";

// What the field page of a workspace shows to whom, and whom its server actions obey. Everything
// is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "admin", // admin with confirmed TOTP
  "noTotp", // admin without TOTP
  "member",
  "guest",
  "outsider", // admin with confirmed TOTP of another workspace
] as const;
type Name = (typeof names)[number];
const withTotp: readonly Name[] = ["admin", "outsider"];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const cookies = {} as Record<Name, string>;
const choice = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const open = (who: Name, workspace = ws.own) =>
  fetch(new URL(`/workspaces/${workspace}/felder`, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function page(who: Name): Promise<string> {
  const response = await open(who);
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
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = '${key}'))`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n.toLowerCase()}-felder-${run}@qatlas-one.test', true, ${withTotp.includes(n)})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${withTotp.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Felder 1 ${run}'), ('${ws.other}', 'Felder 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "admin", "admin"),
    member(ws.own, "noTotp", "admin"),
    member(ws.own, "member", "member"),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'P ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws.own}', '${ids.member}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer'));
INSERT INTO app.field_definition (id, workspace_id, name, description, type) VALUES
  ('${choice}', '${ws.own}', 'Stufe ${run}', 'Wie dringend', 'single_select');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, position, color) VALUES
  ('${randomUUID()}', '${ws.own}', '${choice}', 'Hoch', 1, 'red');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ('${ws.own}', '${project}', '${choice}', 'task', 1);`,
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

describe("the field page", () => {
  it("shows the fields to members and the actions to administrators", async () => {
    const admin = await page("admin");
    for (const text of [`Stufe ${run}`, "Einfachauswahl", "Archivieren"]) {
      expect(visible(admin)).toContain(text);
    }
    for (const who of ["member", "guest", "noTotp"] as const) {
      const seen = await page(who);
      expect(seen, who).toContain(`Stufe ${run}`);
      // For reading without JavaScript.
      expect(seen, who).toContain("Wie dringend");
      expect(seen, who).toContain("Hoch");
      expect(visible(seen), who).not.toContain("Archivieren");
      expect(seen.includes('href="/konto/zwei-faktor"'), who).toBe(
        who === "noTotp",
      );
    }
    expect((await open("outsider")).status).toBe(404);
  });

  it("is marked for whoever may only read it, and leads to the catalogs", async () => {
    for (const who of names) {
      if (who === "outsider") continue;
      const html = await page(who);
      const isReader = who === "member" || who === "guest";
      expect(html.includes(">Nur lesen<"), who).toBe(isReader);
      expect(html.includes(`href="/workspaces/${ws.own}/rollen"`), who).toBe(
        !isReader,
      );
      for (const area of ["status", "etiketten", "synonyme"]) {
        expect(html, who).toContain(
          `href="/workspaces/${ws.own}/kataloge/${area}"`,
        );
      }
    }
    const refused = await (await open("outsider")).text();
    expect(refused).not.toContain(`/workspaces/${ws.own}/kataloge`);
  });

  it("names a project only to who sees it", async () => {
    expect(await page("member")).toContain(`P ${run}`);
    // The sidebar lists projects too, so only the content of the page counts.
    const guest = await page("guest");
    expect(guest.slice(guest.indexOf("<main"))).not.toContain(`P ${run}`);
  });
});

const path = (workspace = ws.own) => `/workspaces/${workspace}/felder`;
const sql = (query: string) => psql("postgres", query);
/** All definitions and options of both workspaces, to show that a refusal changed nothing. */
const state = () =>
  sql(
    `SELECT (SELECT coalesce(string_agg(f::text, ';' ORDER BY id), '') FROM app.field_definition f WHERE workspace_id IN ('${ws.own}', '${ws.other}'))
         || (SELECT coalesce(string_agg(o::text, ';' ORDER BY id), '') FROM app.field_option o WHERE workspace_id IN ('${ws.own}', '${ws.other}'))`,
  );
const definition = (id: string) =>
  sql(
    `SELECT name || '|' || type || '|' || archived FROM app.field_definition WHERE id = '${id}'`,
  );
const option = (id: string) =>
  sql(`SELECT name || '|' || active FROM app.field_option WHERE id = '${id}'`);
const version = (table: "field_definition" | "field_option", id: string) =>
  sql(`SELECT version FROM app.${table} WHERE id = '${id}'`);

function makeField(name: string, type = "text"): string {
  const id = randomUUID();
  sql(
    `INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${id}', '${ws.own}', '${name}', '${type}')`,
  );
  return id;
}
function makeOption(field: string, name: string): string {
  const id = randomUUID();
  sql(
    `INSERT INTO app.field_option (id, workspace_id, definition_id, name, position, color)
     VALUES ('${id}', '${ws.own}', '${field}', '${name}', 1, 'red')`,
  );
  return id;
}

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
  workspace = ws.own,
): Promise<string> {
  if (!actions.has(action)) {
    actions.set(action, actionId(path(), cookies.admin, action));
  }
  return (stateful ? invoke : invokeForm)(
    path(workspace),
    cookies[who],
    await actions.get(action)!,
    Object.entries({ workspaceId: workspace, ...fields }),
  );
}
const rename = (fieldId: string, name: string): Call => ({
  action: "changeEntryAction",
  fields: { fieldId, name, version: version("field_definition", fieldId) },
});
const changeOption = (
  fieldId: string,
  optionId: string,
  changed: Record<string, string>,
): Call => ({
  action: "changeOptionAction",
  fields: {
    fieldId,
    optionId,
    version: version("field_option", optionId),
    ...changed,
  },
});
const describeField = (fieldId: string, name: string): Call => ({
  action: "changeFieldAction",
  stateful: true,
  fields: {
    fieldId,
    version: version("field_definition", fieldId),
    intent: "save",
    name,
    description: "Neu beschrieben",
    baseName: "",
    baseDescription: "",
  },
});

describe("the actions of the field page", () => {
  it("lets only an administrator with TOTP change anything", async () => {
    const renamed = makeField("Umbenennen");
    const archived = makeField("Ablegen");
    const described = makeField("Beschreiben");
    const converted = makeField("Umwandeln");
    const chosen = makeField("Auswahl", "single_select");
    const fixed = makeOption(chosen, "Fest");
    const preview = await call(
      {
        action: "convertFieldAction",
        stateful: true,
        fields: { fieldId: converted, to: "number", intent: "preview" },
      },
      "admin",
    );
    const attempts: [Call, () => string, string][] = [
      [
        {
          action: "createFieldAction",
          fields: { name: "Angelegt", type: "date" },
        },
        () =>
          sql(
            `SELECT type FROM app.field_definition WHERE workspace_id = '${ws.own}' AND name = 'Angelegt'`,
          ),
        "date",
      ],
      [
        rename(renamed, "Umbenannt"),
        () => definition(renamed),
        "Umbenannt|text|false",
      ],
      [
        {
          action: "changeEntryAction",
          fields: {
            fieldId: archived,
            archived: "true",
            version: version("field_definition", archived),
          },
        },
        () => definition(archived),
        "Ablegen|text|true",
      ],
      [
        describeField(described, "Beschrieben"),
        () => definition(described),
        "Beschrieben|text|false",
      ],
      [
        {
          action: "createOptionAction",
          fields: { fieldId: chosen, name: "Zweite", color: "blue" },
        },
        () =>
          sql(
            `SELECT count(*) FROM app.field_option WHERE definition_id = '${chosen}'`,
          ),
        "2",
      ],
      [
        changeOption(chosen, fixed, { active: "false" }),
        () => option(fixed),
        "Fest|false",
      ],
      [
        {
          action: "convertFieldAction",
          stateful: true,
          fields: {
            fieldId: converted,
            to: "number",
            intent: "convert",
            state: preview.match(/"state":"([^"]+)"/)![1]!,
          },
        },
        () => definition(converted),
        "Umwandeln|number|false",
      ],
    ];
    const before = state();

    for (const [attempt] of attempts) {
      for (const who of ["member", "guest", "noTotp", "outsider"] as const) {
        await call(attempt, who);
      }
      // The same through the own workspace: the ids of the field do not belong to it.
      if (attempt.fields.fieldId) await call(attempt, "outsider", ws.other);
    }
    expect(state()).toBe(before);

    // An option of another field is not reachable through this one.
    const other = makeField("Anderes", "single_select");
    const otherState = state();
    await call(changeOption(other, fixed, { active: "false" }), "admin");
    expect(state()).toBe(otherState);

    for (const [attempt, stored, expected] of attempts) {
      await call(attempt, "admin");
      expect(stored(), attempt.action).toBe(expected);
    }
  });

  it("reports a stale change and takes it on the current version", async () => {
    const field = makeField("Alt", "single_select");
    const chosen = makeOption(field, "Eins");
    const stale = () => [
      rename(field, "Meine Eingabe"),
      describeField(field, "Meine Angabe"),
      changeOption(field, chosen, { name: "Meine Option" }),
    ];
    const outdated = stale();
    sql(
      `UPDATE app.field_definition SET name = 'Fremd geändert' WHERE id = '${field}'`,
    );
    sql(`UPDATE app.field_option SET name = 'Zwei' WHERE id = '${chosen}'`);
    const before = state();
    for (const attempt of outdated) {
      expect(await call(attempt, "admin"), attempt.action).toContain(
        "inzwischen geändert",
      );
    }
    expect(state()).toBe(before);

    // One after another, each on the version the one before left.
    const stored = [
      () => definition(field),
      () => definition(field),
      () => option(chosen),
    ];
    const expected = [
      "Meine Eingabe|single_select|false",
      "Meine Angabe|single_select|false",
      "Meine Option|true",
    ];
    for (const [index, value] of expected.entries()) {
      await call(stale()[index]!, "admin");
      expect(stored[index]!()).toBe(value);
    }
  });
});

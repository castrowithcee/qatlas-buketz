import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The field page of a workspace with its server actions, used the way a browser without
// JavaScript uses them: take a form of the page, fill it in, post it. Everything is created and
// removed with SQL or through the page itself.
const run = randomBytes(4).toString("hex");
const origin = new URL(baseUrl).origin;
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
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const TYPES = [
  "text",
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "person",
];

const path = (workspace = ws.own) => `/workspaces/${workspace}/felder`;
const open = (who: Name = "admin", workspace = ws.own) =>
  fetch(new URL(path(workspace), baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function page(who: Name = "admin"): Promise<string> {
  const response = await open(who);
  expect(response.status, who).toBe(200);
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
const createForm = (html: string) =>
  formWhere(html, (_, body) => body.includes('name="type"'));
const fieldForm = (html: string, fieldId: string) =>
  formWhere(
    html,
    (hidden) =>
      hidden.fieldId === fieldId && "baseName" in hidden && !hidden.optionId,
  );
const newOptionForm = (html: string, fieldId: string) =>
  formWhere(
    html,
    (hidden) => hidden.fieldId === fieldId && !("baseName" in hidden),
  );
const optionForm = (html: string, optionId: string) =>
  formWhere(html, (hidden) => hidden.optionId === optionId);

/** Posts a form; the answer is the page with the message of the action. */
async function submit(
  form: Form,
  entered: Form,
  who: Name = "admin",
  workspace = ws.own,
): Promise<{ status: number; html: string }> {
  const body = new FormData();
  for (const [name, value] of Object.entries({ ...form, ...entered })) {
    body.append(name, value);
  }
  const response = await fetch(new URL(path(workspace), baseUrl), {
    method: "POST",
    headers: { Cookie: cookies[who], Origin: origin },
    body,
    redirect: "manual",
  });
  return { status: response.status, html: await response.text() };
}
async function accepted(form: Form, entered: Form): Promise<string> {
  const { status, html } = await submit(form, entered);
  expect(status).toBe(200);
  expect(html).not.toContain('role="alert"');
  return html;
}

const sql = (query: string) => psql("postgres", query);
const fieldId = (name: string) =>
  sql(
    `SELECT id FROM app.field_definition WHERE workspace_id = '${ws.own}' AND name = '${name}'`,
  );
const field = (id: string) =>
  sql(
    `SELECT name || '|' || type || '|' || archived FROM app.field_definition WHERE id = '${id}'`,
  );
const option = (id: string) =>
  sql(
    `SELECT name || '|' || color || '|' || active FROM app.field_option WHERE id = '${id}'`,
  );
const optionId = (field: string, name: string) =>
  sql(
    `SELECT id FROM app.field_option WHERE definition_id = '${field}' AND name = '${name}'`,
  );
const order = (field: string) =>
  sql(
    `SELECT string_agg(name, ',' ORDER BY position, id) FROM app.field_option WHERE definition_id = '${field}'`,
  );
const values = () =>
  sql(
    `SELECT coalesce(string_agg(v::text, ';' ORDER BY id), '') FROM app.field_value v WHERE workspace_id = '${ws.own}'`,
  );
/** All definitions and options of both workspaces, to show that a refusal changed nothing. */
const state = () =>
  sql(
    `SELECT (SELECT coalesce(string_agg(f::text, ';' ORDER BY id), '') FROM app.field_definition f WHERE workspace_id IN ('${ws.own}', '${ws.other}'))
         || (SELECT coalesce(string_agg(o::text, ';' ORDER BY id), '') FROM app.field_option o WHERE workspace_id IN ('${ws.own}', '${ws.other}'))`,
  );

async function createField(name: string, type: string): Promise<string> {
  await accepted(createForm(await page()), { name, type });
  return fieldId(name);
}
async function createOption(
  field: string,
  name: string,
  color: string,
): Promise<string> {
  await accepted(newOptionForm(await page(), field), { name, color });
  return optionId(field, name);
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
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = '${key}'))`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n.toLowerCase()}-felder-${run}@buketz.test', true, ${withTotp.includes(n)})`).join(",")};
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
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'P ${run}');`,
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
  it("creates a field of every type and says that the type stays", async () => {
    expect(await page()).toContain(
      "Der Typ lässt sich nach dem Anlegen nicht mehr ändern.",
    );
    for (const type of TYPES) {
      const id = await createField(`Typ ${type}`, type);
      expect(field(id)).toBe(`Typ ${type}|${type}|false`);
    }
  });

  it("keeps every part of the options of a choice field", async () => {
    const id = await createField("Auswahl", "multi_select");
    const a = await createOption(id, "A", "red");
    const b = await createOption(id, "B", "blue");
    const c = await createOption(id, "C", "gray");
    expect(order(id)).toBe("A,B,C");

    await accepted(optionForm(await page(), a), {
      intent: "save",
      name: "Anton",
      color: "green",
    });
    expect(option(a)).toBe("Anton|green|true");

    const press = async (target: string, intent: string, more: Form = {}) => {
      const form = optionForm(await page(), target);
      await accepted(form, { intent, name: "", color: "gray", ...more });
    };
    await press(c, "up");
    expect(order(id)).toBe("Anton,C,B");
    await press(c, "up");
    expect(order(id)).toBe("C,Anton,B");
    await press(c, "down");
    expect(order(id)).toBe("Anton,C,B");
    // What dragging sends.
    await press(a, "move", { after: b });
    expect(order(id)).toBe("C,B,Anton");
    await press(a, "move", { after: "" });
    expect(order(id)).toBe("Anton,C,B");

    await press(b, "deactivate");
    expect(option(b)).toBe("B|blue|false");
    expect(await page()).toContain("deaktiviert");
    await press(b, "activate");
    expect(option(b)).toBe("B|blue|true");
  });

  it("keeps values through renaming, deactivating and archiving", async () => {
    const text = await createField("Notiz", "text");
    const choice = await createField("Stufe", "single_select");
    const high = await createOption(choice, "Hoch", "red");
    sql(
      `INSERT INTO app.field_value (workspace_id, definition_id, type, project_id, text_value, option_id) VALUES
  ('${ws.own}', '${text}', 'text', '${project}', 'bleibt', NULL),
  ('${ws.own}', '${choice}', 'single_select', '${project}', NULL, '${high}')`,
    );
    const before = values();
    expect(before).toContain("bleibt");

    for (const [id, name] of [
      [text, "Bemerkung"],
      [choice, "Dringlichkeit"],
    ] as const) {
      await accepted(fieldForm(await page(), id), { intent: "save", name });
    }
    await accepted(optionForm(await page(), high), {
      intent: "save",
      name: "Sehr hoch",
      color: "orange",
    });
    await accepted(optionForm(await page(), high), {
      intent: "deactivate",
      name: "",
      color: "gray",
    });
    for (const id of [text, choice]) {
      const html = await page();
      expect(html).toContain("Beim Archivieren bleiben vorhandene Werte");
      await accepted(fieldForm(html, id), { intent: "archive", name: "" });
    }
    expect(field(text)).toBe("Bemerkung|text|true");
    expect(await page()).toContain(", archiviert");
    expect(values()).toBe(before);
    await accepted(fieldForm(await page(), text), {
      intent: "restore",
      name: "",
    });
    expect(field(text)).toBe("Bemerkung|text|false");
    expect(values()).toBe(before);
  });

  it("reports a stale change and keeps what was entered", async () => {
    const id = await createField("Alt", "single_select");
    const chosen = await createOption(id, "Eins", "red");
    const staleField = fieldForm(await page(), id);
    const staleOption = optionForm(await page(), chosen);
    sql(
      `UPDATE app.field_definition SET name = 'Fremd geändert' WHERE id = '${id}'`,
    );
    sql(`UPDATE app.field_option SET name = 'Zwei' WHERE id = '${chosen}'`);
    const before = state();

    for (const [form, entered] of [
      [staleField, { intent: "save", name: "Meine Eingabe" }],
      [staleOption, { intent: "save", name: "Meine Option", color: "pink" }],
    ] as const) {
      const { status, html } = await submit(form, entered);
      expect(status).toBe(200);
      expect(html).toContain("Der Eintrag wurde inzwischen geändert.");
      expect(html).toContain("versuche es erneut");
      expect(html).toContain(`value="${entered.name}"`);
    }
    expect(state()).toBe(before);
  });
});

describe("access", () => {
  it("lets only an administrator with TOTP change anything", async () => {
    const id = await createField("Geschützt", "single_select");
    const chosen = await createOption(id, "Fest", "red");
    const html = await page();
    const attempts: [Form, Form][] = [
      [createForm(html), { name: "Fremd", type: "text" }],
      [fieldForm(html, id), { intent: "save", name: "Fremd" }],
      [fieldForm(html, id), { intent: "archive", name: "Fremd" }],
      [newOptionForm(html, id), { name: "Fremd", color: "red" }],
      [optionForm(html, chosen), { intent: "deactivate" }],
    ];
    const before = state();

    for (const who of ["member", "guest", "noTotp"] as const) {
      const seen = await page(who);
      expect(seen, who).toContain("Geschützt");
      expect(seen, who).toContain("Fest");
      expect(seen, who).not.toContain('name="fieldId"');
      expect(seen, who).not.toContain('name="type"');
      expect(seen.includes('href="/konto/zwei-faktor"'), who).toBe(
        who === "noTotp",
      );
      for (const [form, entered] of attempts) {
        await submit(form, entered, who);
      }
    }
    expect((await open("outsider")).status).toBe(404);
    for (const [form, entered] of attempts) {
      await submit(form, entered, "outsider");
      // The same through the own workspace: the ids of the field do not belong to it.
      if (form.fieldId) {
        await submit(
          form,
          { ...entered, workspaceId: ws.other },
          "outsider",
          ws.other,
        );
      }
    }
    expect(state()).toBe(before);

    // An option of another field is not reachable through this one.
    const other = await createField("Anderes", "single_select");
    const otherState = state();
    const { html: refused } = await submit(optionForm(await page(), chosen), {
      fieldId: other,
      intent: "deactivate",
    });
    expect(refused).not.toContain("Gespeichert.");
    expect(state()).toBe(otherState);

    // The same forms do change something in the right hands.
    await accepted(...attempts[1]!);
    expect(field(id)).toBe("Fremd|single_select|false");
  });
});

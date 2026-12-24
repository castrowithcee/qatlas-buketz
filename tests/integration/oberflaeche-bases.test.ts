import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callAction, formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The pages of bases with their server actions, used the way a browser without JavaScript uses
// them. Everything belongs to this run and is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // member, manager of the main base
  "reader", // member, viewer of the main base
  "plain", // member without a role in any base
  "stranger", // account without any workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const main = randomUUID();
const mainName = `Lager ${run}`;
const first = randomUUID();
const second = randomUUID();
const firstName = `Geräte ${run}`;

const sql = (query: string) => psql("postgres", query);
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const email = (n: Name) => `${n}-ui-bases-${run}@buketz.test`;

const list = (workspace = ws.own, query = "") =>
  `/workspaces/${workspace}/bases${query}`;
const page = (id: string = main, part = "", workspace = ws.own) =>
  `/workspaces/${workspace}/bases/${id}${part}`;
const manage = () => page(main, "/tabellen/verwalten");
const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function html(path: string, who: Name = "manager"): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}

/** The fields of the form that holds all markers. */
function form(source: string, ...markers: string[]) {
  const found = source
    .match(/<form[^>]*>[\s\S]*?<\/form>/g)
    ?.find((candidate) => markers.every((m) => candidate.includes(m)));
  expect(found, `form with ${markers.join(", ")}`).toBeDefined();
  return formOf(found!, markers[0]!);
}
async function send(
  path: string,
  fields: ReturnType<typeof form>,
  entered: Entered = {},
  who: Name = "manager",
) {
  const response = await postForm(path, cookies[who], fields, entered);
  return {
    status: response.status,
    location: response.headers.get("location"),
    html: await response.text(),
  };
}

const tables = () =>
  sql(
    `SELECT string_agg(name, ',' ORDER BY position, id) FROM app.base_table WHERE base_id = '${main}'`,
  );
/** The base with its tables and members, to show that a refusal changed nothing. */
const state = () =>
  sql(
    `SELECT b::text || (SELECT string_agg(t::text, ';' ORDER BY id) FROM app.base_table t WHERE t.base_id = b.id)
            || (SELECT string_agg(m::text, ';' ORDER BY user_id) FROM app.place_member m WHERE place_id = b.id)
       FROM app.base b WHERE id = '${main}'`,
  );
const rowForm = async (id: string) =>
  form(await html(manage()), `value="${id}"`, 'name="command"');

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
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${email(n)}', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Bases 1 ${run}'), ('${ws.other}', 'Bases 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "reader", "member"),
    member(ws.own, "plain", "member"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.base (id, workspace_id, name) VALUES ('${main}', '${ws.own}', '${mainName}');
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES
  ('${first}', '${ws.own}', '${main}', '${firstName}', 1),
  ('${second}', '${ws.own}', '${main}', 'Räume', 2);
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${main}', '${ws.own}', 'base', '${ids.manager}', ${role("project_manager")}),
  ('${main}', '${ws.own}', 'base', '${ids.reader}', ${role("project_viewer")});`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const accounts = names.map((n) => `'${ids[n]}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${accounts});`,
  );
});

describe("the pages of bases", () => {
  it("lists, creates, leads to the first table and shows the empty state", async () => {
    const start = await html(list());
    expect(start).toContain(mainName);
    expect(start).toContain(firstName);
    const add = `${list()}/neu`;
    expect(start).toContain(`href="${add}"`);
    const empty = form(await html(add), 'name="workspaceId"');
    const created = await send(add, empty, { name: `Neu ${run}` });
    expect(created.status).toBe(303);
    const id = created.location!.split("/").at(-1)!;
    expect((await get(page(id), "manager")).headers.get("location")).toContain(
      page(id, "/tabellen"),
    );
    const none = await html(page(id, "/tabellen"));
    expect(none).toContain("Noch keine Tabellen");
    const table = await send(page(id, "/tabellen"), form(none, 'name="name"'), {
      name: "Erste",
    });
    expect(table.status).toBe(303);
    expect((await get(page(id), "manager")).headers.get("location")).toContain(
      table.location!,
    );
    const refused = await send(add, empty, { name: " " });
    expect(refused.html).toContain("Der Name ist leer");
    expect(
      (await get(page(main), "manager")).headers.get("location"),
    ).toContain(page(main, `/tabellen/${first}`));
  });

  it("renames, orders and copies tables", async () => {
    const stale = await rowForm(second);
    await send(manage(), await rowForm(second), { name: "Orte" });
    expect(tables()).toBe(`${firstName},Orte`);
    const conflict = await send(manage(), stale, { name: "Zu spät" });
    expect(conflict.html).toContain("inzwischen geändert");
    await send(manage(), await rowForm(second), { command: "up" });
    expect(tables()).toBe(`Orte,${firstName}`);
    await send(manage(), await rowForm(second), { command: "down" });
    expect(tables()).toBe(`${firstName},Orte`);
    // As the scripts of the page send it after a drag.
    await callAction(manage(), cookies.manager, await rowForm(second), {
      command: "move",
      after: "",
    });
    expect(tables()).toBe(`Orte,${firstName}`);
    await send(manage(), await rowForm(second), { command: "duplicate" });
    expect(tables()).toBe(`Orte,Orte (Kopie),${firstName}`);
  });

  it("changes, archives and brings back", async () => {
    const settings = page(main, "/einstellungen");
    const description = form(
      await html(settings),
      'data-setting="description"',
    );
    const saved = await send(settings, description, { value: "Neu gefasst" });
    expect(saved.html).toContain(">Neu gefasst</textarea>");
    const archive = form(await html(settings), 'name="archived"');
    expect((await send(settings, archive)).html).toContain("Base archiviert.");
    expect(await html(list())).not.toContain(mainName);
    expect(await html(list(ws.own, "?ansicht=archiv"))).toContain(mainName);
    expect((await get(manage(), "manager")).status).toBe(404);
    const restore = form(await html(settings), 'name="archived"');
    expect((await send(settings, restore)).html).toContain(
      "Base zurückgeholt.",
    );
    expect(await html(list())).toContain(mainName);
  });
});

describe("access to bases", () => {
  it("shows a reader everything read only and refuses the posts of all others", async () => {
    const settings = page(main, "/einstellungen");
    const members = page(main, "/einstellungen/personen");
    const table = page(main, `/tabellen/${first}`);
    for (const path of [table, settings, members]) {
      const seen = await html(path, "reader");
      expect(seen).toContain(mainName);
      expect(seen).not.toContain('name="baseId"');
      expect(seen).not.toContain(email("manager"));
    }
    expect((await get(manage(), "reader")).status).toBe(404);

    const managed = await html(members);
    const own = `value="${ids.manager}"`;
    const attempts: [string, ReturnType<typeof form>, Entered][] = [
      [
        settings,
        form(await html(settings), 'data-setting="description"'),
        { value: "Fremd" },
      ],
      [settings, form(await html(settings), 'name="archived"'), {}],
      [members, form(managed, 'name="who"'), { who: email("plain") }],
      [
        members,
        form(managed, own, 'name="roleId"'),
        { roleId: sql(`SELECT ${role("project_viewer")}`) },
      ],
      [members, form(managed, own, "den Zugriff entziehen"), {}],
      [manage(), await rowForm(first), { name: "Fremd" }],
      [manage(), await rowForm(first), { command: "duplicate" }],
      [manage(), form(await html(manage()), "Tabelle anlegen"), { name: "x" }],
    ];
    const before = state();
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      for (const [path, fields, entered] of attempts) {
        const { html: answer } = await send(path, fields, entered, who);
        expect(answer, who).not.toContain("erhält Zugriff");
      }
    }
    expect(state()).toBe(before);

    // A table of this base under the address of another workspace.
    const forged = await send(manage(), await rowForm(first), {
      workspaceId: ws.other,
      name: "Fremd",
    });
    expect(forged.html).toContain("Diese Tabelle gibt es hier nicht.");
    expect(state()).toBe(before);
  });

  it("tells nothing to an account without a role", async () => {
    for (const who of ["plain", "stranger", "outsider"] as const) {
      for (const path of [
        page(),
        page(main, "/tabellen"),
        page(main, `/tabellen/${first}`),
        manage(),
        page(main, "/einstellungen"),
        page(main, "/einstellungen/personen"),
        page(randomUUID()),
        page(main, "", ws.other),
      ]) {
        const response = await get(path, who);
        expect(response.status, `${who} ${path}`).toBe(404);
        expect(await response.text()).not.toContain(mainName);
      }
    }
    expect(
      (await get(page(main, `/tabellen/${randomUUID()}`), "manager")).status,
    ).toBe(404);
    expect(await html("/hinweise", "reader")).toContain(mainName);
    expect(await html("/hinweise", "plain")).not.toContain(mainName);
    const listed = await html(list(), "plain");
    expect(listed).not.toContain(mainName);
    expect(listed).toContain("für dich noch keine Bases");
    for (const who of ["stranger", "outsider"] as const) {
      expect((await get(list(), who)).status, who).toBe(404);
      expect((await get(`${list()}/neu`, who)).status, who).toBe(404);
    }
  });
});

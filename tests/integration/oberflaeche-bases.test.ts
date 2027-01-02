import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStorageKey } from "@/lib/storage";
import {
  callByName,
  idOf,
  invokeForm,
  callWithValues,
  formOf,
  postForm,
  type Entered,
  type Fields,
} from "./forms";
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
const email = (n: Name) => `${n}-ui-bases-${run}@qatlas-one.test`;

const list = (workspace = ws.own, query = "") =>
  `/workspaces/${workspace}/bases${query}`;
const page = (id: string = main, part = "", workspace = ws.own) =>
  `/workspaces/${workspace}/bases/${id}${part}`;
const fieldsPage = (table: string = first) =>
  page(main, `/tabellen/${table}/felder`);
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
/** As the scripts of the pages send it. */
const act = (
  name: string,
  sent: Record<string, string>,
  who: Name = "manager",
) =>
  callByName(name, fieldsPage(), cookies[who], Object.entries(sent) as Fields);

/** The same for an action of an option, which only takes the form. */
const actOption = (
  name: string,
  sent: Record<string, string>,
  who: Name = "manager",
) => invokeForm(fieldsPage(), cookies[who], idOf(name), Object.entries(sent));

const version = (kind: "base_table" | "base_field", id: string) =>
  sql(`SELECT version FROM app.${kind} WHERE id = '${id}'`);
const onTable = (id: string, sent: Record<string, string>) => ({
  workspaceId: ws.own,
  baseId: main,
  tableId: id,
  version: version("base_table", id),
  ...sent,
});
const changeTable = (
  id: string,
  sent: Record<string, string>,
  who: Name = "manager",
) => act("changeTableAction", onTable(id, sent), who);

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
INSERT INTO app.base_field (workspace_id, base_id, table_id, name, type, position)
  SELECT workspace_id, base_id, id, 'Name', 'text', 1 FROM app.base_table WHERE base_id = '${main}';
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

  it("creates, renames, describes, orders and copies tables", async () => {
    const stale = onTable(second, { command: "rename", name: "Zu spät" });
    await changeTable(second, { command: "rename", name: "Orte" });
    expect(tables()).toBe(`${firstName},Orte`);
    expect(await act("changeTableAction", stale)).toContain(
      "inzwischen geändert",
    );
    await changeTable(second, {
      command: "describe",
      description: "Wo es liegt",
    });
    expect(await html(page(main, `/tabellen/${second}`))).toContain(
      "Wo es liegt",
    );
    await changeTable(second, { command: "up" });
    expect(tables()).toBe(`Orte,${firstName}`);
    await changeTable(second, { command: "down" });
    expect(tables()).toBe(`${firstName},Orte`);
    await changeTable(second, { command: "move", after: "" });
    expect(tables()).toBe(`Orte,${firstName}`);
    await changeTable(second, { command: "duplicate" });
    expect(tables()).toBe(`Orte,Orte (Kopie),${firstName}`);
    const added = await act("addBaseTableAction", {
      workspaceId: ws.own,
      baseId: main,
    });
    expect(added).toContain('"status":"created"');
    expect(tables()).toBe(`Orte,Orte (Kopie),${firstName},Neue Tabelle`);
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
    expect(
      await changeTable(first, { command: "rename", name: "x" }),
    ).toContain("Die Base ist archiviert.");
    const restore = form(await html(settings), 'name="archived"');
    expect((await send(settings, restore)).html).toContain(
      "Base zurückgeholt.",
    );
    expect(await html(list())).toContain(mainName);
  });
});

describe("the time zone of a base", () => {
  const base = randomUUID();
  const table = randomUUID();
  const settings = page(base, "/einstellungen");
  const marker = 'data-setting="timeZone"';
  const stored = () =>
    sql(`SELECT time_zone FROM app.base WHERE id = '${base}'`);

  beforeAll(() => {
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', 'Zeiten ${run}');
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${ws.own}', '${base}', 'Termine', 1);
INSERT INTO app.base_field (workspace_id, base_id, table_id, name, type, position)
  VALUES ('${ws.own}', '${base}', '${table}', 'Name', 'text', 1);
INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  VALUES ('${ws.own}', '${base}', '${table}', '{}', 1);
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.manager}', ${role("project_manager")}),
  ('${base}', '${ws.own}', 'base', '${ids.reader}', ${role("project_viewer")});`,
    );
    expect(out).not.toContain("ERROR");
  });

  it("changes in the settings, and formulas show the time of the new one", async () => {
    const api = `/api/v1/bases/${base}/tables/${table}`;
    const made = await fetch(new URL(`${api}/fields`, baseUrl), {
      method: "POST",
      headers: {
        Cookie: cookies.manager,
        Origin: baseUrl,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        name: "Uhrzeit",
        type: "formula",
        formula:
          'DATETIME_FORMAT(DATETIME_PARSE("2026-07-01T12:00:00Z"), "HH:mm")',
      }),
    });
    const field = (await made.json()) as { id: string };
    expect(made.status, JSON.stringify(field)).toBe(201);
    const shown = async () => {
      const response = await get(`${api}/entries`, "manager");
      const { data } = (await response.json()) as {
        data: { values: Record<string, unknown> }[];
      };
      return data[0]?.values[field.id];
    };
    // The worker calculates again.
    const waiting = { timeout: 60_000, interval: 500 };
    await expect.poll(shown, waiting).toBe("14:00");

    const saved = await send(settings, form(await html(settings), marker), {
      value: "Asia/Tokyo",
    });
    expect(saved.status).toBe(200);
    expect(stored()).toBe("Asia/Tokyo");
    await expect.poll(shown, waiting).toBe("21:00");
  });

  it("refuses an unknown one, one changed meanwhile and all who do not manage", async () => {
    const before = stored();
    const fields = form(await html(settings), marker);
    const unknown = await send(settings, fields, { value: "Nirgendwo" });
    expect(unknown.html).toContain("Diese Angabe ist ungültig.");
    const seen = await html(settings, "reader");
    expect(seen).toContain(before);
    expect(seen).not.toContain(marker);
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      await send(settings, fields, { value: "UTC" }, who);
    }
    expect(stored()).toBe(before);

    sql(
      `UPDATE app.base SET time_zone = 'America/New_York' WHERE id = '${base}'`,
    );
    const late = await send(settings, fields, { value: "UTC" });
    expect(late.html).toContain("Diese Angabe wurde inzwischen geändert.");
    expect(stored()).toBe("America/New_York");
  }, 60_000);
});

describe("the files of a base", () => {
  it("stand behind a tab, with the head of the base around a folder and a file", async () => {
    const [folder, file] = [randomUUID(), randomUUID()];
    const out = psqlSession(
      "postgres",
      `BEGIN;
INSERT INTO app.file_folder (id, workspace_id, place_id, name) VALUES ('${folder}', '${ws.own}', '${main}', 'Belege ${run}');
INSERT INTO app.file (id, workspace_id, base_id, folder_id, name) VALUES ('${file}', '${ws.own}', '${main}', '${folder}', 'Rechnung ${run}.pdf');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${file}', '${ws.own}', 1, 'Rechnung ${run}.pdf', 'application/pdf', 0, repeat('0', 64), '${createStorageKey()}');
COMMIT;`,
    );
    expect(out).not.toContain("ERROR");
    const files = page(main, "/dateien");
    const inFolder = `${files}/ordner/${folder}`;
    const opened = `${files}/${file}`;
    expect(await html(page(main, `/tabellen/${first}`))).toContain(
      `href="${files}"`,
    );
    expect(await html(files, "reader")).toContain(`Belege ${run}`);
    expect(await html(inFolder, "reader")).toContain(`href="${opened}"`);
    for (const path of [files, inFolder, opened]) {
      const seen = await html(path);
      expect(seen).toContain('aria-label="Bereiche der Base"');
      expect(seen).toContain(mainName);
      for (const who of ["plain", "stranger", "outsider"] as const) {
        expect((await get(path, who)).status, `${who} ${path}`).toBe(404);
      }
    }
    // Also among all files of the workspace.
    const all = `/workspaces/${ws.own}/dateien`;
    expect(await html(all, "reader")).toContain(`Belege ${run}`);
    expect(await html(all, "plain")).not.toContain(`Belege ${run}`);
  });

  it("tell before the export that it is too large to be imported again", async () => {
    const path = page(main, "/einstellungen/export");
    const notice = "nicht wieder importieren";
    expect(await html(path, "reader")).not.toContain(notice);
    const large = randomUUID();
    const out = psqlSession(
      "postgres",
      `BEGIN;
INSERT INTO app.file (id, workspace_id, base_id, name) VALUES ('${large}', '${ws.own}', '${main}', 'Film ${run}.mp4');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${large}', '${ws.own}', 1, 'Film ${run}.mp4', 'video/mp4', 70000000, repeat('0', 64), '${createStorageKey()}');
COMMIT;`,
    );
    expect(out).not.toContain("ERROR");
    expect(await html(path, "reader")).toContain(notice);
    sql(`DELETE FROM app.file WHERE id = '${large}'`);
  });
});

describe("access to bases", () => {
  it("shows a reader everything read only and refuses the posts of all others", async () => {
    const settings = page(main, "/einstellungen");
    const members = page(main, "/einstellungen/personen");
    const table = page(main, `/tabellen/${first}`);
    for (const path of [table, fieldsPage(), settings, members]) {
      const seen = await html(path, "reader");
      expect(seen).toContain(mainName);
      expect(seen).not.toContain('name="baseId"');
      expect(seen).not.toContain(email("manager"));
    }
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
    ];
    const before = state();
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      for (const [path, fields, entered] of attempts) {
        const { html: answer } = await send(path, fields, entered, who);
        expect(answer, who).not.toContain("erhält Zugriff");
      }
      for (const answer of [
        await changeTable(first, { command: "rename", name: "Fremd" }, who),
        await changeTable(first, { command: "duplicate" }, who),
        await act(
          "addBaseTableAction",
          { workspaceId: ws.own, baseId: main },
          who,
        ),
      ]) {
        expect(answer, who).toMatch(
          /Diese Tabelle gibt es hier nicht|Dafür fehlt dir die Berechtigung/,
        );
      }
    }
    expect(state()).toBe(before);

    // A table of this base under another workspace.
    const forged = await changeTable(first, {
      workspaceId: ws.other,
      command: "rename",
      name: "Fremd",
    });
    expect(forged).toContain("Diese Tabelle gibt es hier nicht.");
    expect(state()).toBe(before);
  });

  it("tells nothing to an account without a role", async () => {
    for (const who of ["plain", "stranger", "outsider"] as const) {
      for (const path of [
        page(),
        page(main, "/tabellen"),
        page(main, `/tabellen/${first}`),
        fieldsPage(),
        page(main, "/einstellungen"),
        page(main, "/einstellungen/personen"),
        page(main, "/einstellungen/export"),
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

describe("the fields of a table", () => {
  const otherBase = randomUUID();
  const otherTable = randomUUID();
  const otherField = randomUUID();
  const fieldId = (name: string) =>
    sql(
      `SELECT id FROM app.base_field WHERE table_id = '${first}' AND name = '${name}'`,
    );
  const names = () =>
    sql(
      `SELECT string_agg(name, ',' ORDER BY position, id) FROM app.base_field WHERE table_id = '${first}'`,
    );
  const everything = () =>
    sql(
      `SELECT (SELECT string_agg(f::text, ';' ORDER BY id) FROM app.base_field f WHERE f.base_id IN ('${main}', '${otherBase}'))
              || coalesce((SELECT string_agg(o::text, ';' ORDER BY id) FROM app.base_field_option o
                            WHERE o.base_id IN ('${main}', '${otherBase}')), '')`,
    );
  const place = { workspaceId: ws.own, baseId: main, tableId: first };
  const create = (sent: Record<string, string>, who: Name = "manager") =>
    act("createBaseFieldAction", { ...place, description: "", ...sent }, who);
  const change = (
    id: string,
    sent: Record<string, string>,
    who: Name = "manager",
  ) =>
    act(
      "changeBaseFieldAction",
      { ...place, fieldId: id, version: version("base_field", id), ...sent },
      who,
    );

  beforeAll(() => {
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.base (id, workspace_id, name) VALUES ('${otherBase}', '${ws.own}', 'Andere ${run}');
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${otherTable}', '${ws.own}', '${otherBase}', 'Fremde', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${otherField}', '${ws.own}', '${otherBase}', '${otherTable}', 'Geheimfeld', 'text', 1);`,
    );
    expect(out).not.toContain("ERROR");
  });

  it("creates, changes and orders fields and keeps their options", async () => {
    expect(
      await create({
        name: "Preis",
        type: "number",
        format: "currency",
        currency: "eur",
        default: "5",
        required: "true",
      }),
    ).toContain("angelegt");
    const second = { type: "single_select", after: fieldId("Name") };
    expect(await create({ name: "Art", ...second })).toContain("angelegt");
    expect(
      await create({ name: "Falsch", type: "email", default: "nein" }),
    ).toContain("passt nicht zum Typ");
    expect(names()).toBe("Name,Art,Preis");

    const art = fieldId("Art");
    const option = { ...place, fieldId: art };
    await actOption("createBaseOptionAction", {
      ...option,
      name: "Werkzeug",
      color: "blue",
    });
    const optionId = sql(
      `SELECT id FROM app.base_field_option WHERE field_id = '${art}'`,
    );
    await actOption("changeBaseOptionAction", {
      ...option,
      optionId,
      version: "1",
      active: "false",
    });
    expect(
      sql(`SELECT active FROM app.base_field_option WHERE id = '${optionId}'`),
    ).toBe("f");

    await change(art, { command: "save", description: "Wozu es dient" });
    await change(art, { command: "down" });
    expect(names()).toBe("Name,Preis,Art");
    await change(art, { command: "up" });
    expect(names()).toBe("Name,Art,Preis");
    await change(art, { command: "move", after: fieldId("Preis") });
    expect(names()).toBe("Name,Preis,Art");
    const stale = await change(art, {
      command: "save",
      version: "0",
      name: "Zu spät",
    });
    expect(stale).toContain("inzwischen geändert");

    const seen = await html(fieldsPage(), "reader");
    for (const text of ["Preis", "Art", "Wozu es dient", "3 Felder"]) {
      expect(seen).toContain(text);
    }
  });

  it("refuses all others and every id from elsewhere", async () => {
    const art = fieldId("Art");
    const optionId = sql(
      `SELECT id FROM app.base_field_option WHERE field_id = '${art}'`,
    );
    const option = { ...place, fieldId: art, name: "Fremd", color: "red" };
    const before = everything();
    const refusal =
      /Dieses Feld gibt es hier nicht|Dafür fehlt dir die Berechtigung/;
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      for (const answer of [
        await create({ name: "Fremd", type: "text" }, who),
        await change(art, { command: "save", name: "Fremd" }, who),
        await change(art, { command: "up" }, who),
        await actOption("createBaseOptionAction", option, who),
        await actOption(
          "changeBaseOptionAction",
          { ...option, optionId, version: "2" },
          who,
        ),
      ]) {
        expect(answer, who).toMatch(refusal);
      }
    }
    // A field of another base, a table of another base and another workspace.
    for (const answer of [
      await change(otherField, { command: "save", name: "Fremd" }),
      await change(art, {
        command: "save",
        name: "Fremd",
        tableId: otherTable,
      }),
      await change(art, {
        command: "save",
        name: "Fremd",
        workspaceId: ws.other,
      }),
      await create({ name: "Fremd", type: "text", tableId: otherTable }),
      await actOption("createBaseOptionAction", {
        ...option,
        fieldId: otherField,
      }),
      await actOption("changeBaseOptionAction", {
        ...option,
        fieldId: fieldId("Preis"),
        optionId,
        version: "2",
      }),
    ]) {
      expect(answer).toMatch(refusal);
      expect(answer).not.toContain("Geheimfeld");
    }
    expect(everything()).toBe(before);

    for (const who of ["plain", "stranger", "outsider"] as const) {
      const response = await get(fieldsPage(), who);
      expect(response.status, who).toBe(404);
      expect(await response.text()).not.toContain("Wozu es dient");
    }
    expect((await get(fieldsPage(otherTable), "manager")).status).toBe(404);
  });
});

describe("the actions behind the editor of a formula", () => {
  it("answer only who may manage the base, and only for its own ids", async () => {
    const entry = randomUUID();
    const secret = `Geheim ${run}`;
    const field = sql(
      `SELECT id FROM app.base_field WHERE table_id = '${first}' ORDER BY position LIMIT 1`,
    );
    sql(
      `INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
       VALUES ('${entry}', '${ws.own}', '${main}', '${first}', '{"${field}":"${secret}"}', 99)`,
    );
    const place = { workspaceId: ws.own, baseId: main, tableId: first };
    const call = (name: string, values: unknown[], who: Name) =>
      callWithValues(name, fieldsPage(), cookies[who], values);
    const uses = [{ fieldId: field, via: [] }];
    const load = (who: Name, where = place) =>
      call("loadFormulaEditorAction", [where], who);
    const read = (who: Name, where = place) =>
      call("readFormulaValuesAction", [where, entry, uses], who);
    expect(await load("manager")).toContain(secret);
    expect(await read("manager")).toContain(secret);

    const fields = () =>
      sql(`SELECT count(*) FROM app.base_field WHERE base_id = '${main}'`);
    const before = fields();
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      expect(await load(who)).not.toContain(secret);
      expect(await read(who)).not.toContain(secret);
      expect(
        await call(
          "saveFormulaFieldAction",
          [place, { name: "Fremd", stored: "1" }],
          who,
        ),
      ).toContain("refused");
    }
    expect(fields()).toBe(before);
    // An entry of this table is none of another one, and another workspace has no such base.
    for (const where of [
      { ...place, tableId: second },
      { ...place, workspaceId: ws.other },
    ]) {
      expect(await read("manager", where)).not.toContain(secret);
    }
  });
});

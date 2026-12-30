import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callByName,
  formOf,
  postForm,
  type Entered,
  type Fields,
  LEVEL_FIELDS,
} from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The teamspace pages with their server actions and the token page, used the way a browser
// without JavaScript uses them. Everything belongs to this run and is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // member, manager of the main teamspace
  "reader", // member, viewer of the main teamspace
  "plain", // member without a role in any teamspace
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
const mainName = `Handbuch ${run}`;
const base = randomUUID();
const otherBase = randomUUID();
const baseName = `Lager ${run}`;

const sql = (query: string) => psql("postgres", query);
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const email = (n: Name) => `${n}-ui-teamspaces-${run}@qatlas-one.test`;

const list = (workspace = ws.own, query = "") =>
  `/workspaces/${workspace}/wissen${query}`;
const page = (id: string = main, part = "", workspace = ws.own) =>
  `/workspaces/${workspace}/wissen/${id}${part}`;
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

/** The teamspace with its members, to show that a refusal changed nothing. */
const state = () =>
  sql(
    `SELECT t::text || (SELECT string_agg(m::text, ';' ORDER BY user_id) FROM app.place_member m WHERE place_id = t.id)
       FROM app.teamspace t WHERE id = '${main}'`,
  );
const memberRole = (n: Name) =>
  sql(
    `SELECT r.key FROM app.place_member m JOIN app.role r ON r.id = m.role_id
      WHERE m.place_id = '${main}' AND m.user_id = '${ids[n]}'`,
  );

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
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Wissen 1 ${run}'), ('${ws.other}', 'Wissen 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "reader", "member"),
    member(ws.own, "plain", "member"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.teamspace (id, workspace_id, name, description) VALUES ('${main}', '${ws.own}', '${mainName}', 'Alte Beschreibung');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${main}', '${ws.own}', 'teamspace', '${ids.manager}', ${role("project_manager")}),
  ('${main}', '${ws.own}', 'teamspace', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.base (id, workspace_id, name, archived_at) VALUES
  ('${base}', '${ws.own}', '${baseName}', NULL), ('${otherBase}', '${ws.own}', 'Archiv ${run}', now());
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.manager}', ${role("project_manager")}),
  ('${otherBase}', '${ws.own}', 'base', '${ids.manager}', ${role("project_manager")});`,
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

describe("the teamspace pages", () => {
  it("lists, creates, and shows the empty state", async () => {
    const start = await html(list());
    expect(start).toContain(mainName);
    const add = `${list()}/neu`;
    expect(start).toContain(`href="${add}"`);
    const empty = form(await html(add), 'name="workspaceId"');
    const created = await send(add, empty, {
      name: `Neu ${run}`,
      description: "Zeile eins\r\nZeile zwei",
    });
    expect(created.status).toBe(303);
    const id = created.location!.split("/").at(-1)!;
    expect(
      sql(`SELECT description FROM app.teamspace WHERE id = '${id}'`),
    ).toBe("Zeile eins\nZeile zwei");
    expect(await html(page(id))).toContain("Noch keine Seiten");

    const refused = await send(add, empty, {
      name: " ",
      description: "bleibt stehen",
    });
    expect(refused.html).toContain("Der Name ist leer");
    expect(refused.html).toContain("bleibt stehen");
  });

  it("changes, reports a conflict, archives and brings back", async () => {
    const settings = page(main, "/einstellungen");
    const first = form(await html(settings), 'data-setting="description"');
    const saved = await send(settings, first, { value: "Neu gefasst" });
    expect(saved.html).toContain(">Neu gefasst</textarea>");

    const conflict = await send(settings, first, { value: "Meine Eingabe" });
    expect(conflict.html).toContain("Diese Angabe wurde inzwischen geändert.");
    expect(conflict.html).toContain("Neu gefasst");
    expect(conflict.html).toContain(">Meine Eingabe</textarea>");

    const archive = form(await html(settings), 'name="archived"');
    expect((await send(settings, archive)).html).toContain(
      "Teamspace archiviert.",
    );
    expect(await html(list())).not.toContain(mainName);
    expect(await html(list(ws.own, "?ansicht=archiv"))).toContain(mainName);
    const restore = form(await html(settings), 'name="archived"');
    expect((await send(settings, restore)).html).toContain(
      "Teamspace zurückgeholt.",
    );
    expect(await html(list())).toContain(mainName);
  });

  it("adds after a confirmation, changes, removes, and keeps the last manager", async () => {
    const members = page(main, "/einstellungen/personen");
    const former = await get(page(main, "/mitglieder"), "manager");
    expect(former.status).toBe(308);
    expect(former.headers.get("location")).toContain(members);
    const prepared = await send(
      members,
      form(await html(members), 'name="who"'),
      { who: email("plain") },
    );
    expect(prepared.html).toContain("erhält Zugriff.");
    expect(memberRole("plain")).toBe("");
    const added = await send(
      members,
      form(prepared.html, "Zugriff bestätigen"),
    );
    expect(added.html).toContain("Person hinzugefügt.");
    expect(memberRole("plain")).toBe("project_editor");

    const plain = `value="${ids.plain}"`;
    const viewer = sql(`SELECT ${role("project_viewer")}`);
    await send(members, form(await html(members), plain, 'name="roleId"'), {
      roleId: viewer,
    });
    expect(memberRole("plain")).toBe("project_viewer");

    const remove = () =>
      html(members).then((h) => form(h, plain, "den Zugriff entziehen"));
    await send(members, await remove());
    expect(memberRole("plain")).toBe("");

    const own = form(
      await html(members),
      `value="${ids.manager}"`,
      "den Zugriff entziehen",
    );
    const last = await send(members, own);
    expect(last.html).toContain("Die letzte Person");
    const demoted = await send(
      members,
      form(await html(members), `value="${ids.manager}"`, 'name="roleId"'),
      { roleId: viewer },
    );
    expect(demoted.html).toContain("Die letzte Person");
    expect(memberRole("manager")).toBe("project_manager");
  });
});

describe("access", () => {
  it("shows a reader everything read only and refuses its posts", async () => {
    const settings = page(main, "/einstellungen");
    const members = page(main, "/einstellungen/personen");
    const files = page(main, "/einstellungen/export");
    for (const path of [page(), settings, members, files]) {
      const seen = await html(path, "reader");
      expect(seen).toContain(mainName);
      expect(seen).not.toContain('name="teamspaceId"');
      expect(seen).not.toContain(email("manager"));
    }

    // A group with a role, so that the choice of the responsible one is there.
    const group = randomUUID();
    const viewer = sql(`SELECT ${role("project_viewer")}`);
    psqlSession(
      "postgres",
      `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Team ${run}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${main}', '${ws.own}', 'teamspace', '${group}', '${viewer}');`,
    );
    const groups = () =>
      sql(`SELECT g::text FROM app.place_group g WHERE place_id = '${main}'`);
    const managed = await html(members);
    const own = `value="${ids.manager}"`;
    const inGroup = `value="${group}"`;
    const attempts: [string, ReturnType<typeof form>, Entered][] = [
      [
        settings,
        form(await html(settings), 'data-setting="description"'),
        { value: "Fremd" },
      ],
      [settings, form(await html(settings), 'name="archived"'), {}],
      [
        members,
        form(managed, 'data-setting="responsibleGroupId"'),
        { value: group },
      ],
      [members, form(managed, 'name="who"'), { who: email("plain") }],
      [members, form(managed, own, 'name="roleId"'), { roleId: viewer }],
      [members, form(managed, own, "den Zugriff entziehen"), {}],
      [
        members,
        form(managed, inGroup, 'name="roleId"', 'name="groupId"'),
        { roleId: sql(`SELECT ${role("project_manager")}`) },
      ],
      [members, form(managed, inGroup, "den Zugriff entziehen"), {}],
    ];
    const groupsBefore = groups();
    const before = state();
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      for (const [path, fields, entered] of attempts) {
        const { html: answer } = await send(path, fields, entered, who);
        expect(answer, who).not.toContain("erhält Zugriff");
      }
    }
    expect(state()).toBe(before);
    expect(groups()).toBe(groupsBefore);

    // Its manager names it, and the version of the teamspace counts that.
    const [path, fields, entered] = attempts[2]!;
    await send(path, fields, entered);
    expect(groups()).not.toBe(groupsBefore);
    sql(`DELETE FROM app.account_group WHERE id = '${group}'`);
  });

  it("tells nothing to an account without a role", async () => {
    for (const who of ["plain", "stranger", "outsider"] as const) {
      for (const path of [
        page(),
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
    // The sidebar names it on every page to those who see it, and to nobody else.
    expect(await html("/hinweise", "reader")).toContain(mainName);
    expect(await html("/hinweise", "plain")).not.toContain(mainName);
    const listed = await html(list(), "plain");
    expect(listed).not.toContain(mainName);
    expect(listed).toContain("für dich noch keine Teamspaces");
    for (const who of ["stranger", "outsider"] as const) {
      expect((await get(list(), who)).status, who).toBe(404);
      expect((await get(`${list()}/neu`, who)).status, who).toBe(404);
    }
  });
});

describe("the token page", () => {
  const createToken = (fields: Fields, who: Name = "manager") =>
    callByName("createTokenAction", "/konto/tokens", cookies[who], [
      ...LEVEL_FIELDS,
      ...fields,
    ]);

  it("restricts a token to a teamspace and says so", async () => {
    const tokens = "/konto/tokens";
    const before = await html(tokens);
    expect(before).toContain(main);
    const created = await createToken([
      ["name", `Nur ${run}`],
      ["teamspace", main],
    ]);
    expect(created).toContain("Kopiere es jetzt");
    expect(
      sql(
        `SELECT array_to_string(project_ids, ',') FROM app.api_token WHERE user_id = '${ids.manager}'`,
      ),
    ).toBe(main);
    const after = (await html(tokens)).replaceAll("<!-- -->", "");
    expect(after).toContain(
      `Teamspace ${mainName} (Workspace Wissen 1 ${run})`,
    );
    expect(after).not.toContain("Alle Workspaces, auch künftige");

    // What the account does not see is neither offered nor accepted.
    const own = await html(tokens, "plain");
    expect(own).not.toContain(mainName);
    const forged = await createToken(
      [
        ["name", "x"],
        ["teamspace", main],
      ],
      "plain",
    );
    expect(forged).toContain("nicht mehr gehörst");
  });

  it("restricts a token to a base, which then reaches no other", async () => {
    const tokens = "/konto/tokens";
    const before = (await html(tokens)).replaceAll("<!-- -->", "");
    expect(before).toContain(baseName);
    expect(before).toContain(`Archiv ${run}`);
    const created = await createToken([
      ["name", `Base ${run}`],
      ["base", base],
    ]);
    const token = created.match(/bkt_[A-Za-z0-9_-]{43}/)?.[0];
    expect(token).toBeDefined();
    expect((await html(tokens)).replaceAll("<!-- -->", "")).toContain(
      `Base ${baseName} (Workspace Wissen 1 ${run})`,
    );

    const reached = async (id: string) =>
      (
        await fetch(new URL(`/api/v1/bases/${id}`, baseUrl), {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status;
    expect(await reached(base)).toBe(200);
    expect(await reached(otherBase)).toBe(404);

    const own = await html(tokens, "plain");
    expect(own).not.toContain(base);
    const forged = await createToken(
      [
        ["name", "x"],
        ["base", base],
      ],
      "plain",
    );
    expect(forged).toContain("nicht mehr gehörst");
    expect(forged).not.toMatch(/bkt_[A-Za-z0-9_-]{43}/);
  });
});

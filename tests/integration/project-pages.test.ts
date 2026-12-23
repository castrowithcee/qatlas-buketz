import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Projects through the pages and server actions of /workspaces/<id>/projekte, as seen by browsers
// with a session cookie. Accounts, sessions and workspaces are created and removed with SQL, so
// the stack stays free of test data and of an instance admin.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const SESSION_COOKIE = "buketz.session_token";

const names = [
  "owner", // member of w1, creates the project in the UI
  "second", // member of w1, becomes second manager
  "reader", // member of w1, Leser
  "commenter", // member of w1, Kommentator
  "editor", // member of w1, Bearbeiter
  "guest", // guest of w1, Kommentator
  "plain", // member of w1, no project membership
  "wsadmin", // admin of w1, no project membership
  "newcomer", // member of w1, to be added
  "outsider", // member of w2 only
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const email = (n: string) => `${n}-${run}@buketz.test`;
const ws = { w1: randomUUID(), w2: randomUUID() };
const cookies = {} as Record<Name, string>;
let projectId = "";
const projectName = `UI Projekt ${run}`;

const q = (value: string) => `'${value}'`;
const prRole = (key: string) =>
  psql(
    "postgres",
    `SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'project' AND key = '${key}'`,
  );
const listPath = (workspace: string) => `/workspaces/${workspace}/projekte`;
const pagePath = (workspace: string, project: string) =>
  `${listPath(workspace)}/${project}`;
const settingsPath = (workspace: string, project: string) =>
  `${pagePath(workspace, project)}/einstellungen`;

function sign(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`;
}

function get(pathname: string, cookie?: string): Promise<Response> {
  return fetch(new URL(pathname, baseUrl), {
    headers: cookie ? { Cookie: cookie } : {},
    redirect: "manual",
  });
}

type Fields = [string, string][];

function attribute(input: string, name: string): string {
  return (input.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** The hidden inputs (server action reference included) of the form that holds the marker. */
function template(html: string, marker: string): Fields {
  for (const form of html.match(/<form[^>]*>[\s\S]*?<\/form>/g) ?? []) {
    if (!form.includes(marker)) continue;
    return (form.match(/<input[^>]*type="hidden"[^>]*>/g) ?? []).map(
      (input): [string, string] => [
        attribute(input, "name"),
        attribute(input, "value"),
      ],
    );
  }
  throw new Error(`no form with ${marker}`);
}

const OWN = new Set([
  "projectId",
  "workspaceId",
  "userId",
  "roleId",
  "email",
  "name",
]);

function act(
  tmpl: Fields,
  cookie: string,
  pathname: string,
  input: Record<string, string>,
): Promise<Response> {
  const body = new FormData();
  for (const [key, value] of tmpl) if (!OWN.has(key)) body.append(key, value);
  for (const [key, value] of Object.entries(input)) body.append(key, value);
  return fetch(new URL(pathname, baseUrl), {
    method: "POST",
    headers: { Origin: origin, Cookie: cookie },
    body,
    redirect: "manual",
  });
}

const dbMembers = (project: string) =>
  psql(
    "postgres",
    `SELECT coalesce(string_agg(u.email || ':' || r.key, ',' ORDER BY u.email), '')
       FROM app.project_member m JOIN app.auth_user u ON u.id = m.user_id
       JOIN app.role r ON r.id = m.role_id WHERE m.project_id = '${project}'`,
  );
const projectCount = () =>
  psql(
    "postgres",
    `SELECT count(*) FROM app.project WHERE name LIKE '%${run}%'`,
  );

beforeAll(async () => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const rows = names
    .map((n) => `(${q(ids[n])}, ${q(n)}, ${q(email(n))}, true)`)
    .join(",");
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    cookies[n] = sign(token, secret);
    return `(${q(randomUUID())}, now() + interval '1 hour', ${q(token)}, now(), ${q(ids[n])})`;
  });
  const r = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `(${q(workspace)}, ${q(ids[n])}, ${r(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ${rows};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES (${q(ws.w1)}, 'Projekte w1 ${run}'), (${q(ws.w2)}, 'Projekte w2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.w1, "owner", "member"),
    member(ws.w1, "second", "member"),
    member(ws.w1, "reader", "member"),
    member(ws.w1, "commenter", "member"),
    member(ws.w1, "editor", "member"),
    member(ws.w1, "guest", "guest"),
    member(ws.w1, "plain", "member"),
    member(ws.w1, "wsadmin", "admin"),
    member(ws.w1, "newcomer", "member"),
    member(ws.w2, "outsider", "member"),
  ].join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const list = names.map((n) => `'${ids[n]}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE name LIKE 'Projekte w_ ${run}';
DELETE FROM app.auth_user WHERE id IN (${list});
DELETE FROM app.auth_rate_limit;`,
  );
});

describe("creating a project in the UI", () => {
  it("leads from the start page to the projects and offers the form to a member", async () => {
    const start = await get("/", cookies.owner);
    expect(start.status).toBe(307);
    expect(new URL(start.headers.get("location")!, baseUrl).pathname).toBe(
      listPath(ws.w1),
    );
    const html = await (await get(listPath(ws.w1), cookies.owner)).text();
    expect(html).toContain("Projekt anlegen");
  });

  it("does not show a guest the form, and refuses the create action", async () => {
    const owner = await (await get(listPath(ws.w1), cookies.owner)).text();
    const guest = await (await get(listPath(ws.w1), cookies.guest)).text();
    expect(guest).not.toContain("Projekt anlegen");
    const create = template(owner, "Projekt anlegen");
    const response = await act(create, cookies.guest, listPath(ws.w1), {
      workspaceId: ws.w1,
      name: `Gast ${run}`,
    });
    expect(await response.text()).toContain("Berechtigung");
    expect(projectCount()).toBe("0");
    // a member of another workspace cannot create here either, and the page does not exist for it
    expect((await get(listPath(ws.w1), cookies.outsider)).status).toBe(404);
    await act(create, cookies.outsider, listPath(ws.w1), {
      workspaceId: ws.w1,
      name: `Fremd ${run}`,
    });
    expect(projectCount()).toBe("0");
  });

  it("lets a member create a project and become its manager", async () => {
    const html = await (await get(listPath(ws.w1), cookies.owner)).text();
    const response = await act(
      template(html, "Projekt anlegen"),
      cookies.owner,
      listPath(ws.w1),
      { workspaceId: ws.w1, name: `  ${projectName}  ` },
    );
    expect([303, 307]).toContain(response.status);
    projectId = psql(
      "postgres",
      `SELECT id FROM app.project WHERE name = '${projectName}'`,
    );
    expect(projectId).toMatch(/^[0-9a-f-]{36}$/);
    expect(new URL(response.headers.get("location")!, baseUrl).pathname).toBe(
      pagePath(ws.w1, projectId),
    );
    expect(dbMembers(projectId)).toBe(`${email("owner")}:project_manager`);
    const page = await get(pagePath(ws.w1, projectId), cookies.owner);
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toContain(projectName);
    expect(text).toContain("Aufgaben");
    expect(text).toContain("Dokumentation");
    const settings = await get(settingsPath(ws.w1, projectId), cookies.owner);
    expect(await settings.text()).toContain("Mitglied hinzufügen");
  });

  it("seeds the members of the other roles", () => {
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${projectId}', '${ws.w1}', '${ids.reader}', '${prRole("project_viewer")}'),
  ('${projectId}', '${ws.w1}', '${ids.commenter}', '${prRole("project_commenter")}'),
  ('${projectId}', '${ws.w1}', '${ids.editor}', '${prRole("project_editor")}'),
  ('${projectId}', '${ws.w1}', '${ids.guest}', '${prRole("project_commenter")}');`,
    );
    expect(out).not.toContain("ERROR");
  });
});

describe("who sees the project", () => {
  it("shows it to every member and to nobody else, in the list and by id", async () => {
    for (const n of [
      "owner",
      "reader",
      "commenter",
      "editor",
      "guest",
    ] as const) {
      const page = await get(pagePath(ws.w1, projectId), cookies[n]);
      expect(page.status, n).toBe(200);
      expect(await page.text(), n).toContain(projectName);
      expect(
        await (await get(listPath(ws.w1), cookies[n])).text(),
        n,
      ).toContain(projectName);
    }
    for (const n of ["plain", "wsadmin", "outsider", "newcomer"] as const) {
      expect(
        (await get(pagePath(ws.w1, projectId), cookies[n])).status,
        n,
      ).toBe(404);
      const list = await get(listPath(ws.w1), cookies[n]);
      if (n !== "outsider") {
        expect(await list.text(), n).not.toContain(projectName);
      }
    }
    // the right project under the wrong workspace
    expect((await get(pagePath(ws.w2, projectId), cookies.owner)).status).toBe(
      404,
    );
    expect(
      (await get(pagePath(ws.w1, "not-a-uuid"), cookies.owner)).status,
    ).toBe(404);
  });

  it("shows addresses and management forms to the manager only", async () => {
    const manager = await (
      await get(settingsPath(ws.w1, projectId), cookies.owner)
    ).text();
    expect(manager).toContain(email("reader"));
    expect(manager).toContain("extern");
    const viewer = await (
      await get(settingsPath(ws.w1, projectId), cookies.reader)
    ).text();
    expect(viewer).not.toContain(email("owner"));
    expect(viewer).not.toContain("Entfernen");
    expect(viewer).not.toContain("Umbenennen");
  });
});

describe("only project.manage manages the project", () => {
  it("refuses a reader, a commenter and an editor every operation", async () => {
    const html = await (
      await get(settingsPath(ws.w1, projectId), cookies.owner)
    ).text();
    const forms = {
      prepare: template(html, ">Prüfen<"),
      role: template(html, ">Ändern<"),
      remove: template(html, ">Entfernen<"),
      rename: template(html, ">Umbenennen<"),
      archive: template(html, ">Archivieren<"),
    };
    const before = dbMembers(projectId);
    const path = settingsPath(ws.w1, projectId);
    for (const n of ["reader", "commenter", "editor"] as const) {
      const c = cookies[n];
      const prepare = await act(forms.prepare, c, path, {
        projectId,
        email: email("newcomer"),
      });
      expect(await prepare.text(), n).toContain("Berechtigung");
      await act(forms.role, c, path, {
        projectId,
        userId: ids.reader,
        roleId: prRole("project_manager"),
      });
      await act(forms.role, c, path, {
        projectId,
        userId: ids[n],
        roleId: prRole("project_manager"),
      });
      await act(forms.remove, c, path, { projectId, userId: ids.owner });
      await act(forms.rename, c, path, { projectId, name: `Gehackt ${run}` });
      await act(forms.archive, c, path, { projectId });
      expect(dbMembers(projectId), n).toBe(before);
    }
    expect(
      psql(
        "postgres",
        `SELECT name || ':' || (archived_at IS NULL) FROM app.project WHERE id = '${projectId}'`,
      ),
    ).toBe(`${projectName}:true`);
  });
});

describe("adding project members", () => {
  let html = "";
  const path = () => settingsPath(ws.w1, projectId);
  beforeAll(async () => {
    html = await (await get(path(), cookies.owner)).text();
  });

  it("refuses an account outside the workspace and shows nothing about foreign accounts", async () => {
    const response = await act(
      template(html, ">Prüfen<"),
      cookies.owner,
      path(),
      {
        projectId,
        email: email("outsider"),
      },
    );
    expect(await response.text()).toContain("kein Mitglied des Workspace");
    // the confirmed step cannot be forced for such an account either
    const confirmHtml = await (
      await act(template(html, ">Prüfen<"), cookies.owner, path(), {
        projectId,
        email: email("newcomer"),
      })
    ).text();
    await act(
      template(confirmHtml, "Zugriff bestätigen"),
      cookies.owner,
      path(),
      {
        projectId,
        userId: ids.outsider,
        roleId: prRole("project_viewer"),
      },
    );
    expect(dbMembers(projectId)).not.toContain(email("outsider"));
  });

  it("shows who gets access, marks a guest as external and suggests Kommentator", async () => {
    // the guest is a member already, so another guest-like check goes through newcomer first
    const known = await act(template(html, ">Prüfen<"), cookies.owner, path(), {
      projectId,
      email: email("guest"),
    });
    expect(await known.text()).toContain("schon Projektmitglied");

    psql(
      "postgres",
      `DELETE FROM app.project_member WHERE user_id = '${ids.guest}' AND project_id = '${projectId}'`,
    );
    const guest = await (
      await act(template(html, ">Prüfen<"), cookies.owner, path(), {
        projectId,
        email: email("guest").toUpperCase(),
      })
    ).text();
    expect(guest).toContain(email("guest"));
    expect(guest).toContain("Das Konto ist ein Gast und damit extern");
    expect(guest).toMatch(
      new RegExp(
        `<option[^>]*value="${prRole("project_commenter")}"[^>]*selected`,
      ),
    );
    // nothing is written before the confirmation
    expect(dbMembers(projectId)).not.toContain(email("guest"));
    await act(template(guest, "Zugriff bestätigen"), cookies.owner, path(), {
      projectId,
      userId: ids.guest,
      roleId: prRole("project_commenter"),
    });
    expect(dbMembers(projectId)).toContain(
      `${email("guest")}:project_commenter`,
    );

    const member = await (
      await act(template(html, ">Prüfen<"), cookies.owner, path(), {
        projectId,
        email: email("newcomer"),
      })
    ).text();
    expect(member).toContain(email("newcomer"));
    expect(member).not.toContain("Das Konto ist ein Gast");
    await act(template(member, "Zugriff bestätigen"), cookies.owner, path(), {
      projectId,
      userId: ids.newcomer,
      roleId: prRole("project_viewer"),
    });
    expect(dbMembers(projectId)).toContain(
      `${email("newcomer")}:project_viewer`,
    );
    expect(
      (await get(pagePath(ws.w1, projectId), cookies.newcomer)).status,
    ).toBe(200);
  });
});

describe("the last manager", () => {
  const path = () => settingsPath(ws.w1, projectId);
  let forms: { role: Fields; remove: Fields };
  beforeAll(async () => {
    const html = await (await get(path(), cookies.owner)).text();
    forms = {
      role: template(html, ">Ändern<"),
      remove: template(html, ">Entfernen<"),
    };
  });

  it("stays: neither removed nor demoted", async () => {
    for (const roleKey of ["project_editor", "project_viewer"]) {
      const response = await act(forms.role, cookies.owner, path(), {
        projectId,
        userId: ids.owner,
        roleId: prRole(roleKey),
      });
      expect(await response.text()).toContain("letzte Person");
    }
    const removed = await act(forms.remove, cookies.owner, path(), {
      projectId,
      userId: ids.owner,
    });
    expect(await removed.text()).toContain("letzte Person");
    expect(dbMembers(projectId)).toContain(`${email("owner")}:project_manager`);
  });

  it("keeps one manager when two managers remove each other at once", async () => {
    for (let i = 0; i < 3; i += 1) {
      await act(forms.role, cookies.owner, path(), {
        projectId,
        userId: ids.newcomer,
        roleId: prRole("project_manager"),
      });
      await Promise.all([
        act(forms.remove, cookies.owner, path(), {
          projectId,
          userId: ids.newcomer,
        }),
        act(forms.remove, cookies.newcomer, path(), {
          projectId,
          userId: ids.owner,
        }),
      ]);
      expect(
        psql(
          "postgres",
          `SELECT count(*) FROM app.project_member m JOIN app.role_permission rp ON rp.role_id = m.role_id AND rp.permission = 'project.manage' WHERE m.project_id = '${projectId}'`,
        ),
      ).toBe("1");
      // restore both managers for the next round
      psql(
        "postgres",
        `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
         SELECT '${projectId}', '${ws.w1}', u, '${prRole("project_manager")}' FROM unnest(ARRAY['${ids.owner}', '${ids.newcomer}']::uuid[]) u
         ON CONFLICT (project_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id`,
      );
    }
  });
});

describe("removing a member", () => {
  it("lets the account no longer see the project, in the same session", async () => {
    const path = settingsPath(ws.w1, projectId);
    const html = await (await get(path, cookies.owner)).text();
    expect((await get(pagePath(ws.w1, projectId), cookies.editor)).status).toBe(
      200,
    );
    const response = await act(
      template(html, ">Entfernen<"),
      cookies.owner,
      path,
      {
        projectId,
        userId: ids.editor,
      },
    );
    expect(await response.text()).toContain("Projektmitglied entfernt");
    expect(dbMembers(projectId)).not.toContain(email("editor"));
    expect((await get(pagePath(ws.w1, projectId), cookies.editor)).status).toBe(
      404,
    );
    expect(
      await (await get(listPath(ws.w1), cookies.editor)).text(),
    ).not.toContain(projectName);
    // still a workspace member
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.workspace_member WHERE user_id = '${ids.editor}'`,
      ),
    ).toBe("1");
  });

  it("changes a role and renames and archives as manager", async () => {
    const path = settingsPath(ws.w1, projectId);
    const html = await (await get(path, cookies.owner)).text();
    const changed = await act(template(html, ">Ändern<"), cookies.owner, path, {
      projectId,
      userId: ids.reader,
      roleId: prRole("project_editor"),
    });
    expect(await changed.text()).toContain("Rolle geändert");
    expect(dbMembers(projectId)).toContain(`${email("reader")}:project_editor`);
    // a workspace role is not accepted
    const bad = await act(template(html, ">Ändern<"), cookies.owner, path, {
      projectId,
      userId: ids.reader,
      roleId: psql(
        "postgres",
        "SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'admin'",
      ),
    });
    expect(await bad.text()).toContain("Rolle gibt es für Projekte nicht");
    expect(dbMembers(projectId)).toContain(`${email("reader")}:project_editor`);

    const renamed = await act(
      template(html, ">Umbenennen<"),
      cookies.owner,
      path,
      {
        projectId,
        name: `${projectName} neu`,
      },
    );
    expect(await renamed.text()).toContain("Name geändert");
    // the page from before the renaming carries an outdated version
    const stale = await act(
      template(html, ">Archivieren<"),
      cookies.owner,
      path,
      { projectId },
    );
    expect(await stale.text()).toContain("inzwischen geändert");
    const fresh = await (await get(path, cookies.owner)).text();
    const archived = await act(
      template(fresh, ">Archivieren<"),
      cookies.owner,
      path,
      { projectId },
    );
    expect(await archived.text()).toContain("Projekt archiviert");
    expect(
      psql(
        "postgres",
        `SELECT name || ':' || (archived_at IS NOT NULL) FROM app.project WHERE id = '${projectId}'`,
      ),
    ).toBe(`${projectName} neu:true`);
  });
});

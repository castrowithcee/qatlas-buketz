import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { offered } from "./frame";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The app frame, the start page, the project overview and /konto, as seen by browsers with a session cookie. Data is
// created and removed with SQL.
const run = randomBytes(4).toString("hex");
const SESSION_COOKIE = "buketz.session_token";

const names = [
  "manager", // admin of the workspace, member of the project
  "boss", // owner of the workspace, member of no place
  "admin", // admin of the workspace, member of no place
  "plain", // member of the workspace, no project
  "reader", // member of the workspace, Leser in the project
  "guest", // guest of the workspace, no project
  "foreign", // member of the other workspace
  "nowhere", // no workspace
  "ia", // instance admin
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const wsName = `Rahmen ${run}`;
const projectName = `Rahmen Projekt ${run}`;
const teamspace = randomUUID();
const teamspaceName = `Rahmen Teamspace ${run}`;
const task = randomUUID();
const cookies = {} as Record<Name, string>;

function sign(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`;
}

async function page(path: string, who: Name): Promise<string> {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
  expect(response.status, `${who} ${path}`).toBe(200);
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
  const rows = names
    .map((n) => `('${ids[n]}', '${n}', '${n}-${run}@buketz.test', true)`)
    .join(",");
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    cookies[n] = sign(token, secret);
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = '${key}'))`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ${rows};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.ia}');
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ('x', 'x', '${ids.boss}', true), ('x', 'x', '${ids.admin}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN ('${ids.boss}', '${ids.admin}');
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', '${wsName}'), ('${ws.other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "admin"),
    member(ws.own, "boss", "owner"),
    member(ws.own, "admin", "admin"),
    member(ws.own, "plain", "member"),
    member(ws.own, "reader", "member"),
    member(ws.own, "guest", "guest"),
    member(ws.other, "foreign", "member"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', '${projectName}');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', '${teamspaceName}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws.own}', '${ids.manager}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'project' AND key = 'project_manager')),
  ('${project}', '${ws.own}', '${ids.reader}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'project' AND key = 'project_viewer'));
BEGIN;
WITH added AS (
  INSERT INTO app.page (workspace_id, place_id, position, title, type_id)
    SELECT workspace_id, '${project}', 1, '<b>Handbuch ${run}', id FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;
COMMIT;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', 'Rahmen Aufgabe', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'open' LIMIT 1) FROM assigned;`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const list = names.map((n) => `'${ids[n]}'`).join(",");
  psql(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}')`,
  );
  psql("postgres", `DELETE FROM app.auth_user WHERE id IN (${list})`);
});

/** Without the navigation, which links to the overviews on every page. */
const main = (html: string) => html.match(/<main[\s\S]*<\/main>/)![0];

const projectHref = `/workspaces/${ws.own}/projekte/${project}`;
const teamspaceHref = `/workspaces/${ws.own}/wissen/${teamspace}`;
const projectsPath = `/workspaces/${ws.own}/projekte`;

/** Where the start page leads, with the workspace the device remembers. */
async function startOf(who: Name, remembered?: string) {
  const response = await fetch(new URL("/", baseUrl), {
    headers: {
      Cookie: remembered
        ? `${cookies[who]}; buketz-workspace=${remembered}`
        : cookies[who],
    },
    redirect: "manual",
  });
  expect(response.status, who).toBe(307);
  return new URL(response.headers.get("location")!, baseUrl).pathname;
}

describe("the app frame", () => {
  it("leads from the start page to the workspace last used, if it is one of the account", async () => {
    const elsewhere = `/workspaces/${ws.other}/projekte`;
    expect(await startOf("manager")).toBe(projectsPath);
    expect(await startOf("foreign")).toBe(elsewhere);
    expect(await startOf("foreign", ws.own)).toBe(elsewhere);
  });

  it("shows a project to its members, in the overview and in the sidebar", async () => {
    for (const path of [projectsPath, "/hinweise"]) {
      const html = await page(path, "manager");
      expect(html, path).toContain(`href="${projectHref}"`);
      expect(html, path).toContain(projectName);
    }
  });

  it("shows every place to an owner without membership, none to such an admin", async () => {
    // The overview, and "/hinweise" for the sidebar alone.
    for (const path of [projectsPath, "/hinweise"]) {
      const owner = await page(path, "boss");
      expect(owner, path).toContain(`href="${projectHref}"`);
      expect(owner, path).toContain(`href="${teamspaceHref}"`);
      const admin = await page(path, "admin");
      expect(admin, path).not.toContain(projectName);
      expect(admin, path).not.toContain(teamspaceName);
    }
  });

  it("lets such an owner manage a project and a teamspace", async () => {
    expect(await page(`${projectHref}/einstellungen`, "boss")).toContain(
      "Projekt abschließen",
    );
    await page(`${projectHref}/einstellungen/felder`, "boss");
    expect(
      await page(`${teamspaceHref}/einstellungen/personen`, "boss"),
    ).toContain("Person oder Gruppe hinzufügen");
    await page(`${teamspaceHref}/einstellungen`, "boss");
  });

  it("marks owners and keeps them from an admin", async () => {
    const path = `/workspaces/${ws.own}/mitglieder`;
    expect(await page(path, "admin")).toContain(
      "Nur ein Owner kann das ändern",
    );
    expect(await page(path, "boss")).not.toContain(
      "Nur ein Owner kann das ändern",
    );
  });

  it("shows a foreign account neither the project nor its workspace", async () => {
    for (const who of ["foreign", "nowhere"] as const) {
      // The start page or where it leads, and "/hinweise" for the sidebar alone.
      const start =
        who === "foreign" ? `/workspaces/${ws.other}/projekte` : "/";
      for (const path of [start, "/hinweise"]) {
        const html = await page(path, who);
        expect(html, `${who} ${path}`).not.toContain(projectName);
        expect(html, `${who} ${path}`).not.toContain(wsName);
        expect(html, `${who} ${path}`).not.toContain(project);
      }
    }
  });

  it("explains a missing workspace and a missing project", async () => {
    expect(await page("/", "nowhere")).toContain("in keinem Workspace");
    expect(await startOf("plain")).toBe(projectsPath);
    expect(await page(projectsPath, "plain")).toContain("Womit fangt ihr an?");
  });

  it("offers catalogs, members and creating only with the right", async () => {
    for (const [who, canManageMembers, canCreate] of [
      ["manager", true, true],
      ["plain", false, true],
      ["guest", false, false],
    ] as const) {
      const html = await page(projectsPath, who);
      expect(offered(html, ws.own), who).toMatchObject({
        canManageMembers,
        canCreate,
      });
      expect(main(html).includes("Projekt anlegen"), who).toBe(canCreate);
      // Who may manage the groups needs a second factor to open them.
      const areas = canManageMembers ? [] : ["gruppen"];
      for (const area of ["kataloge", "felder", ...areas]) {
        await page(`/workspaces/${ws.own}/${area}`, who);
      }
    }
  });

  it("offers the administration on /konto to instance admins only", async () => {
    expect(await page("/konto", "ia")).toContain('href="/admin/uebersicht"');
    for (const who of ["manager", "nowhere"] as const) {
      expect(await page("/konto", who), who).not.toContain('href="/admin');
    }
  });
});

describe("the areas of a workspace", () => {
  const readable = [
    ...["gruppen", "felder", "kataloge", "kataloge/status"],
    ...["kataloge/etiketten", "kataloge/seitentypen", "kataloge/synonyme"],
    "einstellungen/export",
  ];
  const managed = [
    ...["einstellungen", "einstellungen/uebersicht", "einstellungen/bots"],
    ...["mitglieder", "rollen", "zugriffe"],
  ];
  const owned = [
    "einstellungen/freigaben",
    ...["persoenliche-bereiche", "persoenliche-bereiche/protokoll"],
  ];
  const at = (path: string) => `/workspaces/${ws.own}/${path}`;
  const status = async (path: string, who: Name) =>
    (
      await fetch(new URL(at(path), baseUrl), {
        headers: { Cookie: cookies[who] },
        redirect: "manual",
      })
    ).status;
  /** Those of the list that the page links to. */
  const linked = (html: string, paths: string[]) =>
    paths.filter((path) => html.includes(`href="${at(path)}"`));

  it("answer each account at every address as its rights say", async () => {
    for (const [who, answers] of [
      ["boss", [200, 200, 200]],
      ["admin", [200, 200, 404]],
      ["plain", [200, 404, 404]],
      ["reader", [200, 404, 404]],
      ["guest", [200, 404, 404]],
      ["foreign", [404, 404, 404]],
      ["nowhere", [404, 404, 404]],
    ] as const) {
      for (const [index, paths] of [readable, managed, owned].entries()) {
        for (const path of paths) {
          expect(await status(path, who), `${who} ${path}`).toBe(
            answers[index],
          );
        }
      }
    }
    // An admin without a second factor sets it up first.
    for (const path of ["gruppen", ...managed]) {
      expect(await status(path, "manager"), path).toBe(307);
    }
  });

  it("are listed for whoever manages them", async () => {
    const owner = await page(at("gruppen"), "boss");
    expect(linked(owner, managed)).toEqual(managed);
    expect(linked(owner, owned)).toEqual(owned.slice(0, 2));
    const admin = await page(at("gruppen"), "admin");
    expect(linked(admin, managed)).toEqual(managed);
    expect(linked(admin, owned)).toEqual([]);
    for (const html of [owner, admin]) {
      expect(html).toContain(">Verwaltung<");
      expect(html).not.toContain(">Nur lesen<");
    }
  });

  it("show members and guests what they may read and nothing else", async () => {
    for (const who of ["plain", "reader", "guest"] as const) {
      for (const path of ["gruppen", "kataloge/status"]) {
        const html = await page(at(path), who);
        expect(html, `${who} ${path}`).toContain(">Nur lesen<");
        expect(html, `${who} ${path}`).not.toContain(">Verwaltung<");
        expect(
          linked(html, ["gruppen", "felder", "einstellungen/export"]),
          `${who} ${path}`,
        ).toHaveLength(3);
        expect(linked(html, [...managed, ...owned]), who).toEqual([]);
      }
    }
    for (const who of ["foreign", "nowhere"] as const) {
      const html = await page("/hinweise", who);
      expect(linked(html, [...readable, ...managed, ...owned]), who).toEqual(
        [],
      );
    }
  });
});

describe("the project areas", () => {
  const below = [
    "",
    "/dokumentation",
    "/einstellungen",
    "/einstellungen/personen",
    "/einstellungen/export",
    "/aufgaben/neu",
    `/aufgaben/${task}`,
  ];
  const status = async (path: string, who: Name) =>
    (
      await fetch(new URL(path, baseUrl), {
        headers: { Cookie: cookies[who] },
        redirect: "manual",
      })
    ).status;

  it("does not exist for a foreign account or under another workspace", async () => {
    for (const sub of below) {
      expect(await status(`${projectHref}${sub}`, "manager"), sub).toBe(200);
      for (const who of ["foreign", "plain"] as const) {
        expect(await status(`${projectHref}${sub}`, who), `${who} ${sub}`).toBe(
          404,
        );
      }
      const elsewhere = `/workspaces/${ws.other}/projekte/${project}${sub}`;
      for (const who of ["manager", "foreign"] as const) {
        expect(await status(elsewhere, who), `${who} ${elsewhere}`).toBe(404);
      }
    }
  });

  it("shows a reader members and roles, but no management", async () => {
    const html = await page(`${projectHref}/einstellungen/personen`, "reader");
    expect(html).toContain("manager");
    expect(html).toContain("Leser");
    expect(html).not.toContain("<form");
    const settings = await page(`${projectHref}/einstellungen`, "reader");
    expect(settings).toContain("wer das Projekt verwaltet");
    expect(settings).not.toContain("<form");
    expect(settings).not.toContain("Projekt abschließen");
  });

  it("keeps the settings off the task page", async () => {
    const html = await page(projectHref, "manager");
    expect(html).toContain(`href="${projectHref}/einstellungen"`);
    for (const text of [
      "Person oder Gruppe hinzufügen",
      "Projekt abschließen",
      "Aufgaben als CSV",
    ]) {
      expect(html).not.toContain(text);
    }
  });

  it("lists the page titles as text", async () => {
    const html = await page(`${projectHref}/dokumentation`, "reader");
    expect(html).toContain(`&lt;b&gt;Handbuch ${run}`);
    expect(html).not.toContain(`<b>Handbuch`);
  });
});

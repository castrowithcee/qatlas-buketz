import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The app frame, the start page and /konto, as seen by browsers with a session cookie. Data is
// created and removed with SQL.
const run = randomBytes(4).toString("hex");
const SESSION_COOKIE = "buketz.session_token";

const names = [
  "manager", // admin of the workspace, member of the project
  "plain", // member of the workspace, no project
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
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', '${wsName}'), ('${ws.other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "admin"),
    member(ws.own, "plain", "member"),
    member(ws.own, "guest", "guest"),
    member(ws.other, "foreign", "member"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', '${projectName}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws.own}', '${ids.manager}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'project' AND key = 'project_manager'));`,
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

const projectHref = `/workspaces/${ws.own}/projekte/${project}`;
const createHref = `href="/workspaces/${ws.own}/projekte"`;
const catalogsHref = `href="/workspaces/${ws.own}/kataloge"`;
const membersHref = `href="/workspaces/${ws.own}/mitglieder"`;

describe("the app frame", () => {
  it("shows a project to its members, on the start page and in the sidebar", async () => {
    for (const path of ["/", "/konto"]) {
      const html = await page(path, "manager");
      expect(html, path).toContain(`href="${projectHref}"`);
      expect(html, path).toContain(projectName);
    }
  });

  it("shows a foreign account neither the project nor its workspace", async () => {
    for (const who of ["foreign", "nowhere"] as const) {
      // "/" for the start page, "/konto" for the sidebar alone.
      for (const path of ["/", "/konto"]) {
        const html = await page(path, who);
        expect(html, `${who} ${path}`).not.toContain(projectName);
        expect(html, `${who} ${path}`).not.toContain(wsName);
        expect(html, `${who} ${path}`).not.toContain(project);
      }
    }
  });

  it("explains a missing workspace and a missing project", async () => {
    expect(await page("/", "nowhere")).toContain("in keinem Workspace");
    expect(await page("/", "plain")).toContain("in keinem Projekt");
  });

  it("links catalogs, members and creating only with the right", async () => {
    const manager = await page("/", "manager");
    for (const href of [createHref, catalogsHref, membersHref]) {
      expect(manager).toContain(href);
    }
    const plain = await page("/", "plain");
    expect(plain).toContain(createHref);
    expect(plain).toContain(catalogsHref);
    expect(plain).not.toContain(membersHref);
    const guest = await page("/", "guest");
    expect(guest).toContain(catalogsHref);
    expect(guest).not.toContain(createHref);
    expect(guest).not.toContain(membersHref);
  });

  it("offers the administration on /konto to instance admins only", async () => {
    expect(await page("/konto", "ia")).toContain('href="/admin"');
    for (const who of ["manager", "nowhere"] as const) {
      expect(await page("/konto", who), who).not.toContain('href="/admin"');
    }
  });
});

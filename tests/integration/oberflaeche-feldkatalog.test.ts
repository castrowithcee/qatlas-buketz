import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psqlSession } from "./stack";

// What the field page of a workspace shows to whom. Everything is created and removed with SQL;
// changing is covered by the unit tests of the page and the tests of the operations.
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
      expect(admin).toContain(text);
    }
    for (const who of ["member", "guest", "noTotp"] as const) {
      const seen = await page(who);
      expect(seen, who).toContain(`Stufe ${run}`);
      // For reading without JavaScript.
      expect(seen, who).toContain("Wie dringend");
      expect(seen, who).toContain("Hoch");
      expect(seen, who).not.toContain("Archivieren");
      expect(seen.includes('href="/konto/zwei-faktor"'), who).toBe(
        who === "noTotp",
      );
    }
    expect((await open("outsider")).status).toBe(404);
  });

  it("names a project only to who sees it", async () => {
    expect(await page("member")).toContain(`P ${run}`);
    // The sidebar lists projects too, so only the content of the page counts.
    const guest = await page("guest");
    expect(guest.slice(guest.indexOf("<main"))).not.toContain(`P ${run}`);
  });
});

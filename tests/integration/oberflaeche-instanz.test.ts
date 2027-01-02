import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { visible } from "./visible";

// Where an instance admin starts, and that nobody else notices the instance. Data is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const SESSION_COOKIE = "qatlas-one.session_token";

const names = [
  "bare", // instance admin without a workspace
  "working", // instance admin, member of the workspace
  "unsafe", // instance admin without a second factor
  "emptied", // instance admin whose only workspace is deleted
  "owner", // owner of the workspace
  "member", // member of the workspace
  "foreign", // no workspace
  "other", // member of the other workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const admins: Name[] = ["bare", "working", "unsafe", "emptied"];
const withTotp: Name[] = ["bare", "working", "emptied", "owner", "member"];
const ws = { own: randomUUID(), other: randomUUID(), gone: randomUUID() };
const goneName = `Instanz weg ${run}`;
const cookies = {} as Record<Name, string>;

/** Of the entry for the instance in the menu of the account. */
const ENTRY = "Du bist Instanz-Admin";
const OVERVIEW = "/admin/uebersicht";
const PAGES = [
  "/admin",
  OVERVIEW,
  "/admin/konten",
  "/admin/speicher",
  "/admin/protokoll",
  "/admin/anmeldung",
  "/admin/virenscan",
  "/admin/einstellungen",
];
const TROUBLE = "/api/instance-trouble";
const projectsOf = (workspace: string) => `/workspaces/${workspace}/projekte`;

function sign(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`;
}

const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });

async function page(path: string, who: Name): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}

async function leads(path: string, who: Name): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(307);
  return new URL(response.headers.get("location")!, baseUrl).pathname;
}

const main = (html: string) => html.match(/<main[\s\S]*<\/main>/)![0];

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const rows = names
    .map(
      (n) =>
        `('${ids[n]}', '${n}', '${n}-${run}@qatlas-one.test', true, ${withTotp.includes(n)})`,
    )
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
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES ${rows};
INSERT INTO app.instance_admin (user_id) VALUES ${admins.map((n) => `('${ids[n]}')`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ${withTotp.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Instanz ${run}'), ('${ws.other}', 'Instanz fremd ${run}'), ('${ws.gone}', '${goneName}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    member(ws.own, "member", "member"),
    member(ws.own, "working", "member"),
    member(ws.other, "other", "owner"),
    member(ws.gone, "emptied", "owner"),
  ].join(",")};
INSERT INTO app.deleted_workspace (workspace_id) VALUES ('${ws.gone}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const list = names.map((n) => `'${ids[n]}'`).join(",");
  psql(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}', '${ws.gone}')`,
  );
  psql("postgres", `DELETE FROM app.auth_user WHERE id IN (${list})`);
});

describe("the start of an instance admin", () => {
  it("is the overview of the instance without a workspace", async () => {
    expect(await leads("/", "bare")).toBe(OVERVIEW);
    const html = await page(OVERVIEW, "bare");
    expect(html).toContain('data-instance="true"');
    expect(visible(html)).not.toContain(ENTRY);
    expect(visible(await page("/konto", "bare"))).toContain(
      "Zurück zur Instanz",
    );
    // Where the setup of the second factor sends on.
    expect(main(await page("/konto/zwei-faktor", "bare"))).toContain(
      `href="${OVERVIEW}"`,
    );
  });

  it("is the workspace with one, with the way to the instance", async () => {
    expect(await leads("/", "working")).toBe(projectsOf(ws.own));
    const html = await page(projectsOf(ws.own), "working");
    // Its address comes with the opened menu.
    expect(visible(html)).toContain(ENTRY);
  });

  it("leads on to the second factor where it is missing", async () => {
    expect(await leads("/", "unsafe")).toBe(OVERVIEW);
    expect(await leads(OVERVIEW, "unsafe")).toBe("/konto/zwei-faktor");
  });

  it("is the overview with nothing but deleted workspaces, which the instance gives back", async () => {
    expect(await leads("/", "emptied")).toBe(OVERVIEW);
    const offer = `aria-label="Zurückholen: ${goneName}"`;
    expect(main(await page("/admin", "emptied"))).toContain(offer);
    // Only the own ones.
    expect(main(await page("/admin", "bare"))).not.toContain(offer);
  });

  it("stays as it was for everybody else", async () => {
    expect(await leads("/", "member")).toBe(projectsOf(ws.own));
    expect(await page("/", "foreign")).toContain("in keinem Workspace");
  });
});

describe("the instance for everybody else", () => {
  const others = [
    ["owner", projectsOf(ws.own)],
    ["member", projectsOf(ws.own)],
    ["foreign", "/"],
    ["other", projectsOf(ws.other)],
  ] as const;

  it("shows no way there", async () => {
    for (const [who, start] of others) {
      for (const path of [start, "/konto", "/hinweise"]) {
        const html = await page(path, who);
        expect(visible(html), `${who} ${path}`).not.toContain(ENTRY);
        expect(html, `${who} ${path}`).not.toContain('href="/admin');
        expect(html, `${who} ${path}`).not.toContain('data-instance="');
      }
    }
  });

  it("does not exist under any address", async () => {
    for (const [who] of others) {
      for (const path of PAGES) {
        const response = await get(path, who);
        expect(response.status, `${who} ${path}`).toBe(404);
        const html = await response.text();
        expect(visible(html), `${who} ${path}`).not.toContain(ENTRY);
        expect(html, `${who} ${path}`).not.toContain('data-instance="');
      }
    }
  });

  it("has no storage page for a token without a session", async () => {
    const response = await fetch(new URL("/admin/speicher", baseUrl), {
      headers: { Authorization: "Bearer bkz_not-a-session" },
      redirect: "manual",
    });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/anmelden");
  });

  it("tells of a trouble to an admin with a second factor alone", async () => {
    for (const who of [...others.map(([who]) => who), "unsafe"] as const) {
      const response = await get(TROUBLE, who);
      expect(response.status, who).toBe(404);
      expect(await response.json(), who).toEqual({ error: "not_found" });
    }
    for (const who of ["bare", "working"] as const) {
      const response = await get(TROUBLE, who);
      expect(response.status, who).toBe(200);
      expect(await response.json(), who).toEqual({
        trouble: expect.any(Boolean),
      });
    }
  });
});

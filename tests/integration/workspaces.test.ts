import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Workspace operations through the pages and the server action of /admin, as seen by browsers
// with a session cookie. Accounts, sessions and the instance admin entries are created and
// removed with SQL, so the stack stays free of an instance admin for the other test files.
// The database level (policies, reused connections) is covered by workspaces-db.test.ts.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const SESSION_COOKIE = "buketz.session_token";

const names = [
  "ia",
  "ia2",
  "plain",
  "m1",
  "m2",
  "m3",
  "other",
  "target",
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const email = (n: Name | "nobody") => `${n}-${run}@buketz.test`;
const wsName = `Acme ${run}`;
const otherWsName = `Other ${run}`;
const newWsName = `Neu ${run}`;
const cookies = {} as Record<Name, string>;

function sign(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`;
}

function get(path: string, cookie: string): Promise<Response> {
  return fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookie },
    redirect: "manual",
  });
}

/** The start page leads on to the projects of a workspace. */
function home(cookie: string): Promise<Response> {
  return fetch(new URL("/", baseUrl), { headers: { Cookie: cookie } });
}

async function hiddenFields(html: string): Promise<[string, string][]> {
  const form = html
    .match(/<form[^>]*>[\s\S]*?<\/form>/g)
    ?.find((candidate) => candidate.includes('name="workspaceName"'));
  expect(form).toBeDefined();
  const attribute = (input: string, name: string) =>
    (input.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? "")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  const fields = (form!.match(/<input[^>]*type="hidden"[^>]*>/g) ?? []).map(
    (input): [string, string] => [
      attribute(input, "name"),
      attribute(input, "value"),
    ],
  );
  expect(fields.length).toBeGreaterThan(0);
  return fields;
}

function createWorkspace(
  fields: [string, string][],
  cookie: string,
  name: string,
  ownerEmail: string,
): Promise<Response> {
  const body = new FormData();
  for (const [key, value] of fields) body.append(key, value);
  body.append("workspaceName", name);
  body.append("ownerEmail", ownerEmail);
  return fetch(new URL("/admin", baseUrl), {
    method: "POST",
    headers: { Origin: origin, Cookie: cookie },
    body,
    redirect: "manual",
  });
}

const count = (where: string) =>
  psql("postgres", `SELECT count(*) FROM app.workspace WHERE ${where}`);

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const quoted = (value: string) => `'${value}'`;
  const rows = names
    .map(
      (n) =>
        `(${quoted(ids[n])}, ${quoted(n)}, ${quoted(email(n))}, true, ${n === "ia" || n === "ia2" ? "true" : "false"})`,
    )
    .join(",");
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    cookies[n] = sign(token, secret);
    return `(${quoted(randomUUID())}, now() + interval '1 hour', ${quoted(token)}, now(), ${quoted(ids[n])})`;
  });
  const wsOther = randomUUID();
  const ws = randomUUID();
  const admin = `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'admin')`;
  const owner = `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')`;
  const member = `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES ${rows};
INSERT INTO app.instance_admin (user_id) VALUES (${quoted(ids.ia)}), (${quoted(ids.ia2)});
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', ${quoted(ids.ia)}, true);
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', ${quoted(ids.ia2)}, false);
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES (${quoted(ws)}, ${quoted(wsName)}), (${quoted(wsOther)}, ${quoted(otherWsName)});
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  (${quoted(ws)}, ${quoted(ids.m1)}, ${owner}), (${quoted(ws)}, ${quoted(ids.m2)}, ${member}),
  (${quoted(ws)}, ${quoted(ids.m3)}, ${admin}), (${quoted(wsOther)}, ${quoted(ids.other)}, ${owner});`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const list = names.map((n) => `'${ids[n]}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE name LIKE '% ${run}';
DELETE FROM app.auth_user WHERE id IN (${list});`,
  );
});

describe("workspaces through the app", () => {
  it("lists a workspace for its members", async () => {
    for (const n of ["m1", "m2", "m3"] as const) {
      const page = await home(cookies[n]);
      expect(page.status, n).toBe(200);
      const html = await page.text();
      expect(html, n).toContain(wsName);
      expect(html, n).not.toContain(otherWsName);
    }
  });

  it("does not list it for a non-member or a member of another workspace", async () => {
    for (const n of ["plain", "other"] as const) {
      const html = await (await home(cookies[n])).text();
      expect(html, n).not.toContain(wsName);
    }
    expect(await (await home(cookies.other)).text()).toContain(otherWsName);
  });

  it("shows the administration list only to an instance admin with TOTP", async () => {
    const page = await get("/admin", cookies.ia);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(wsName);
    expect(html).toContain(otherWsName);
    expect(html).toContain(email("m1"));
    // Names and owners only: nobody else in a workspace is shown.
    expect(html).not.toContain(email("m2"));
    expect(html).not.toContain(email("m3"));

    expect((await get("/admin", cookies.plain)).status).toBe(404);
    const noTotp = await get("/admin", cookies.ia2);
    expect(noTotp.status).toBe(307);
    expect(new URL(noTotp.headers.get("location")!, baseUrl).pathname).toBe(
      "/konto/zwei-faktor",
    );
  });

  it("creates a workspace with its first owner only for an instance admin with TOTP", async () => {
    const fields = await hiddenFields(
      await (await get("/admin", cookies.ia)).text(),
    );

    // The same action reference, called by accounts that must not be allowed to.
    for (const n of ["plain", "m1", "m3", "ia2"] as const) {
      await createWorkspace(fields, cookies[n], newWsName, email("target"));
      expect(count(`name = '${newWsName}'`), n).toBe("0");
    }

    await createWorkspace(fields, cookies.ia, newWsName, email("nobody"));
    expect(count(`name = '${newWsName}'`)).toBe("0");
    await createWorkspace(fields, cookies.ia, "   ", email("target"));
    expect(count(`name = '${newWsName}'`)).toBe("0");

    await createWorkspace(fields, cookies.ia, newWsName, email("target"));
    expect(
      psql(
        "postgres",
        `SELECT r.key FROM app.workspace w
           JOIN app.workspace_member m ON m.workspace_id = w.id
           JOIN app.role r ON r.id = m.role_id
          WHERE w.name = '${newWsName}' AND m.user_id = '${ids.target}'`,
      ),
    ).toBe("owner");
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.workspace_member m JOIN app.workspace w ON w.id = m.workspace_id WHERE w.name = '${newWsName}'`,
      ),
    ).toBe("1");

    expect(await (await home(cookies.target)).text()).toContain(newWsName);
    // The instance admin sees it in the administration, not on the start page.
    expect(await (await get("/admin", cookies.ia)).text()).toContain(newWsName);
    expect(await (await home(cookies.ia)).text()).not.toContain(newWsName);
  });
});

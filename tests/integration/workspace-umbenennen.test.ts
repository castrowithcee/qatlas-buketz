import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Renaming a workspace over the API and on its page: owners with TOTP only, never a token.
// Everything is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "bare", // owner without TOTP
  "admin",
  "plain", // member of the workspace
  "outsider", // owner of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const sessions = byName(() => randomBytes(24).toString("hex"));
const token = createApiTokenValue();
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const original = `Umbenennen ${run}`;

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const stored = () =>
  psql(
    "postgres",
    `SELECT name || '|' || version FROM app.workspace WHERE id = '${ws.own}'`,
  );

async function rename(
  who: Name | "token",
  body: object,
  workspace: string = ws.own,
) {
  const response = await fetch(
    new URL(`/api/v1/workspaces/${workspace}`, baseUrl),
    {
      method: "PATCH",
      headers: {
        ...(who === "token"
          ? { Authorization: `Bearer ${token.token}` }
          : { Cookie: cookies[who], Origin: new URL(baseUrl).origin }),
        "Idempotency-Key": randomUUID(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) };
}

async function settingsPage(who: Name) {
  const response = await fetch(
    new URL(`/workspaces/${ws.own}/einstellungen`, baseUrl),
    { headers: { Cookie: cookies[who] }, redirect: "manual" },
  );
  return { status: response.status, html: await response.text() };
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  const withTotp = names.filter((n) => n !== "bare");
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  sql(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-umbenennen-${run}@qatlas-one.test', true, ${n !== "bare"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${withTotp.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', '${original}'), ('${ws.other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    member(ws.own, "bare", "owner"),
    member(ws.own, "admin", "admin"),
    member(ws.own, "plain", "member"),
    member(ws.other, "outsider", "owner"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.owner}', 'umbenennen ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() => {
  const accounts = list(Object.values(ids));
  sql(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("renaming a workspace", () => {
  it("is refused to everybody but an owner with TOTP", async () => {
    const body = { name: "Nein", version: 1 };
    const cases = [
      ["admin", 403, "forbidden"],
      ["plain", 403, "forbidden"],
      ["outsider", 404, "not_found"],
      ["bare", 403, "totp_required"],
      ["token", 403, "token_not_allowed"],
    ] as const;
    for (const [who, status, code] of cases) {
      const answer = await rename(who, body);
      expect(answer.status, `${who}: ${answer.text}`).toBe(status);
      expect(answer.body.error.code, who).toBe(code);
    }
    expect(stored()).toBe(`${original}|1`);
  });

  it("offers the form to an owner alone", async () => {
    expect((await settingsPage("owner")).html).toContain("Umbenennen</button>");
    const admin = await settingsPage("admin");
    expect(admin.status).toBe(200);
    expect(admin.html).not.toContain("Umbenennen</button>");
    expect((await settingsPage("plain")).status).toBe(404);
    expect((await settingsPage("outsider")).status).toBe(404);
  });

  it("renames for an owner, checks the name and the version, and records it", async () => {
    const invalid = await rename("owner", { name: "   ", version: 1 });
    expect(invalid.status, invalid.text).toBe(400);

    const answer = await rename("owner", { name: "  Neu   da ", version: 1 });
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).toEqual({ id: ws.own, name: "Neu da", version: 2 });
    expect(stored()).toBe("Neu da|2");

    const stale = await rename("owner", { name: "Zu spät", version: 1 });
    expect(stale.status, stale.text).toBe(409);
    expect(stale.body.error.currentVersion).toBe(2);
    expect(stored()).toBe("Neu da|2");

    expect(
      psql(
        "postgres",
        `SELECT version FROM app.change WHERE workspace_id = '${ws.own}' AND object_type = 'workspace' AND kind = 'upsert'`,
      ),
    ).toBe("2");
  });
});

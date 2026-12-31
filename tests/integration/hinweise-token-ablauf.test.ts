import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlConnection, psqlSession } from "./stack";

// Reminders of tokens that end (app.tell_token_expiry). The test gives the moment itself and never waits.
// The worker of the stack asks with the real time, so every end here is either more than a week ahead or
// told by neither.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
// ben is in a workspace, stranger in none.
const names = ["ben", "stranger"] as const;
type Name = (typeof names)[number];
type Who = Name | { token: string };
const ids = { ben: randomUUID(), stranger: randomUUID() };
const sessions = {
  ben: randomBytes(24).toString("hex"),
  stranger: randomBytes(24).toString("hex"),
};
const cookies = {} as Record<Name, string>;
const reader = createApiTokenValue(); // of ben, without an end
const ws = randomUUID();
const accounts = `'${ids.ben}','${ids.stranger}'`;
const sql = (text: string) => psql("postgres", text);

const DAY = 86_400_000;
const HOUR = DAY / 24;
const after = (ms: number) => new Date(Date.now() + ms).toISOString();
const tell = (ms: number) =>
  sql(`SELECT app.tell_token_expiry('${after(ms)}')`);

/** end: SQL for expires_at. */
function addToken(end: string, account: Name = "ben", revoked = "NULL") {
  const value = createApiTokenValue();
  const id = randomUUID();
  sql(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, expires_at, revoked_at)
    VALUES ('${id}', '${ids[account]}', 'Laptop', '${value.hash}', '${value.displayPrefix}', ${end}, ${revoked})`);
  return id;
}
const inDays = (days: number) => `now() + interval '${days} days'`;
const rows = (account: Name = "ben") =>
  Number(
    sql(
      `SELECT count(*) FROM app.notification WHERE account_id = '${ids[account]}'`,
    ),
  );

type Told = {
  event: string;
  workspaceId: string | null;
  projectId: string | null;
  apiToken: { id: string; name: string; expiresAt: string } | null;
};
async function notifications(who: Who) {
  const response = await fetch(
    new URL(
      "/api/v1/notifications?fields=event,workspaceId,projectId,apiToken",
      baseUrl,
    ),
    {
      headers:
        typeof who === "string"
          ? { Cookie: cookies[who], Origin: origin }
          : { Authorization: `Bearer ${who.token}` },
    },
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return JSON.parse(text) as { data: Told[]; unread: number };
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
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-expiry-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Expiry ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${ids.ben}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member'));
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.ben}', 'reader', '${reader.hash}', '${reader.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
});

beforeEach(() => {
  sql(
    `DELETE FROM app.api_token WHERE user_id IN (${accounts}) AND label = 'Laptop'`,
  );
  sql(`DELETE FROM app.notification WHERE account_id IN (${accounts})`);
  sql(`UPDATE app.auth_user SET locked_at = NULL WHERE id IN (${accounts})`);
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${accounts});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("the end of a token", () => {
  it("is told seven days ahead, once, also when the notification is gone", () => {
    addToken(inDays(30));
    tell(23 * DAY - HOUR);
    expect(rows()).toBe(0);
    tell(23 * DAY + HOUR);
    tell(23 * DAY + HOUR);
    expect(rows()).toBe(1);
    sql(`DELETE FROM app.notification WHERE account_id IN (${accounts})`);
    tell(29 * DAY);
    expect(rows()).toBe(0);
  });

  it("is told one day ahead when it got its end at most seven days ahead", () => {
    // Only the trigger knows since when, also for a change by SQL alone.
    const id = addToken("NULL");
    sql(
      `UPDATE app.api_token SET expires_at = ${inDays(7)} WHERE id = '${id}'`,
    );
    tell(6 * DAY - HOUR);
    expect(rows()).toBe(0);
    tell(6 * DAY + HOUR);
    expect(rows()).toBe(1);
  });

  it("is told again for another end", () => {
    const id = addToken(inDays(30));
    tell(25 * DAY);
    sql(
      `UPDATE app.api_token SET expires_at = ${inDays(60)} WHERE id = '${id}'`,
    );
    tell(25 * DAY);
    expect(rows()).toBe(1);
    tell(55 * DAY);
    tell(55 * DAY);
    expect(rows()).toBe(2);
  });

  it("is told once when two calls run at the same time", async () => {
    addToken(inDays(30));
    const moment = after(25 * DAY);
    const calls = [psqlConnection("postgres"), psqlConnection("postgres")];
    await Promise.all(
      calls.map((call) => {
        const done = once(call, "exit");
        call.stdout!.resume();
        call.stdin!.end(`SELECT app.tell_token_expiry('${moment}');\n`);
        return done;
      }),
    );
    expect(rows()).toBe(1);
  });

  it("is not told for a token that is revoked, without an end or over, nor to a locked account", () => {
    addToken(inDays(30), "ben", "now()");
    addToken("NULL");
    addToken("now() - interval '1 minute'");
    tell(29 * DAY);
    // Over at the moment that is asked for.
    addToken(inDays(30));
    tell(31 * DAY);
    sql(`UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.ben}'`);
    tell(25 * DAY);
    expect(rows()).toBe(0);
  });

  it("is told to the person alone, without a workspace, and never to a token", async () => {
    const id = addToken(inDays(30));
    const own = addToken(inDays(30), "stranger");
    tell(25 * DAY);
    for (const [who, tokenId] of [
      ["ben", id],
      ["stranger", own],
    ] as const) {
      const listed = await notifications(who);
      expect(listed.unread).toBe(1);
      expect(listed.data).toMatchObject([
        {
          event: "token_expiry",
          workspaceId: null,
          projectId: null,
          apiToken: { id: tokenId, name: "Laptop" },
        },
      ]);
    }
    expect(await notifications(reader)).toMatchObject({ data: [], unread: 0 });
  });
});

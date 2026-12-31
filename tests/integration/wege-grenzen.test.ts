import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_LIMIT_VALUES } from "@/lib/rate-limit/values";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The limits outside the API: of accounts with a session, of a session that asks who is signed in,
// and of addresses nobody is known from. Counters are emptied with SQL instead of sending thousands
// of requests. An app process remembers a refusal for a few seconds, so every refused caller is used
// for one test only.
const run = randomBytes(4).toString("hex");
const names = ["anna", "ben", "cara"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const sessions = Object.fromEntries(
  names.map((n) => [n, randomBytes(24).toString("hex")]),
) as Record<Name, string>;
const cookies = {} as Record<Name, string>;
const token = createApiTokenValue();
/** Of TEST-NET-1 and TEST-NET-2, no other test uses them. */
const addresses = {
  office: "192.0.2.41",
  loud: "192.0.2.42",
  quiet: "198.51.100.42",
  unknown: "192.0.2.43",
};

const sql = (text: string) => psql("postgres", text);
const keys = [
  ...names.flatMap((n) => [
    `app:${ids[n]}:requests`,
    `session:${hashOf(sessions[n])}:checks`,
  ]),
  ...Object.values(addresses).map((address) => `address:${address}:requests`),
];
const keyList = () => keys.map((key) => `'${key}'`).join(",");

function hashOf(session: string) {
  return createHash("sha256").update(session).digest("hex");
}

/** Nothing is left. From an hour ahead nothing fills up before the next request that is counted. */
const empty = (key: string) =>
  sql(
    `INSERT INTO app.rate_limit_counter (key, available, updated_at) VALUES ('${key}', 0, clock_timestamp() + interval '1 hour')
     ON CONFLICT (key) DO UPDATE SET available = excluded.available, updated_at = excluded.updated_at`,
  );

function send(path: string, headers: Record<string, string>, method = "GET") {
  return fetch(new URL(path, baseUrl), { method, headers, redirect: "manual" });
}
const as = (name: Name, address = addresses.office) => ({
  Cookie: cookies[name],
  "X-Forwarded-For": address,
});
const HTML = { Accept: "text/html" };

function expectRefused(response: Response, most: number) {
  expect(response.status).toBe(429);
  const wait = Number(response.headers.get("retry-after"));
  expect(wait).toBeGreaterThan(0);
  expect(wait).toBeLessThanOrEqual(most);
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const name of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[name])
      .digest("base64");
    cookies[name] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[name]}.${signature}`)}`;
  }
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-wege-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.anna}', 'wege ${run}', '${token.hash}', '${token.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
});

const forget = () =>
  sql(`DELETE FROM app.rate_limit_counter WHERE key IN (${keyList()})`);
beforeEach(forget);
afterAll(() => {
  forget();
  sql(
    `DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")})`,
  );
});

describe("a session", () => {
  it("has one limit for pages, Server Actions and the API, apart from tokens and others", async () => {
    expect((await send("/konto", { ...as("anna"), ...HTML })).status).toBe(200);
    const counted = await send("/api/v1/me", as("anna"));
    expect(counted.status).toBe(200);
    expect(counted.headers.get("ratelimit-policy")).toContain(
      `"requests";q=${DEFAULT_LIMIT_VALUES.appRequests}`,
    );

    empty(`app:${ids.anna}:requests`);
    const page = await send("/konto", { ...as("anna"), ...HTML });
    expectRefused(page, 3);
    expect(page.headers.get("content-type")).toContain("text/html");
    const html = await page.text();
    expect(html).toContain('http-equiv="refresh"');
    expect(html).not.toContain("<script");

    empty(`app:${ids.anna}:requests`);
    expectRefused(await send("/api/v1/me", as("anna")), 3);
    empty(`app:${ids.anna}:requests`);
    const action = await send(
      "/konto",
      { ...as("anna"), Accept: "text/x-component", "Next-Action": "none" },
      "POST",
    );
    expectRefused(action, 3);
    expect(await action.json()).toMatchObject({ error: "rate_limited" });

    expect((await send("/konto", { ...as("ben"), ...HTML })).status).toBe(200);
    const agent = await send("/api/v1/me", {
      Authorization: `Bearer ${token.token}`,
      "X-Forwarded-For": addresses.office,
    });
    expect(agent.status).toBe(200);
  });

  it("asks who is signed in within a limit of its own", async () => {
    const ask = async (name: Name) => {
      const response = await send("/api/auth/get-session", as(name));
      const body = await response.json();
      return { response, user: body?.user?.id };
    };
    expect((await ask("cara")).user).toBe(ids.cara);
    empty(`session:${hashOf(sessions.cara)}:checks`);
    expectRefused((await ask("cara")).response, 12);
    expect((await ask("ben")).user).toBe(ids.ben);
    expect((await send("/konto", { ...as("cara"), ...HTML })).status).toBe(200);
  });
});

describe("an address nobody is known from", () => {
  it("has one limit that touches neither others nor whoever is signed in", async () => {
    const from = (address: string) => ({ "X-Forwarded-For": address });
    const { loud, quiet } = addresses;
    expect((await send("/anmelden", from(loud))).status).toBe(200);
    empty(`address:${loud}:requests`);
    for (const path of ["/anmelden", "/lizenzen", "/konto", "/einladung/x"]) {
      expectRefused(await send(path, from(loud)), 6);
    }
    expect((await send("/anmelden", from(quiet))).status).toBe(200);
    expect((await send("/konto", { ...as("ben", loud), ...HTML })).status).toBe(
      200,
    );
    expect((await send("/api/v1/me", as("ben", loud))).status).toBe(200);
  });

  it("is limited for wrong tokens and cookies as well", async () => {
    const from = { "X-Forwarded-For": addresses.unknown };
    const wrong = { Authorization: "Bearer wrong", ...from };
    expect((await send("/api/v1/me", wrong)).status).toBe(401);
    empty(`address:${addresses.unknown}:requests`);
    const refused = await send("/api/v1/me", wrong);
    expectRefused(refused, 6);
    expect((await refused.json()).error.code).toBe("rate_limited");
    empty(`address:${addresses.unknown}:requests`);
    const forged = { Cookie: "qatlas-one.session_token=a.b", ...from };
    expectRefused(await send("/api/auth/get-session", forged), 6);
  });
});

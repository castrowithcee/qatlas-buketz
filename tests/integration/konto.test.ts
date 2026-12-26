import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callByName, callWithValues } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The profile of the own account with its sessions. Accounts and sessions are created and removed with SQL.
const run = randomBytes(4).toString("hex");
const person = (name: string) => ({
  id: randomUUID(),
  name: `${name} ${run}`,
  email: `konto-${name}-${run}@buketz.test`,
  sessions: [randomUUID(), randomUUID(), randomUUID()] as const,
  tokens: [0, 1, 2].map(() => randomBytes(24).toString("hex")),
});
const anna = person("anna");
const ben = person("ben");
let cookie = "";

const open = async () => {
  const response = await fetch(new URL("/konto", baseUrl), {
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  expect(response.status).toBe(200);
  return (await response.text()).replaceAll("<!-- -->", "");
};
const nameOf = () =>
  psql("postgres", `SELECT name FROM app.auth_user WHERE id = '${anna.id}'`);
const sessionsOf = ({ id }: typeof anna) =>
  psql(
    "postgres",
    `SELECT string_agg(id::text, ',' ORDER BY id) FROM app.auth_session WHERE user_id = '${id}'`,
  );
const sorted = (ids: readonly string[]) => [...ids].sort().join(",");

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const token = anna.tokens[0]!;
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  cookie = `buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
  const agent = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Firefox/140.0";
  const out = psqlSession(
    "postgres",
    [anna, ben]
      .map(
        ({ id, name, email, sessions, tokens }) =>
          `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${id}', '${name}', '${email}', true);
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id, user_agent) VALUES ${sessions
            .map(
              (session, at) =>
                `('${session}', now() + interval '1 hour', '${tokens[at]}', now(), '${id}', '${agent}')`,
            )
            .join(",")};`,
      )
      .join("\n"),
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_verification WHERE value = '${ben.id}';
DELETE FROM app.auth_user WHERE id IN ('${anna.id}', '${ben.id}');`,
  );
});

describe("the profile", () => {
  it("shows name, address and the own sessions without their secrets", async () => {
    const html = await open();
    expect(html).toContain(`value="${anna.name}"`);
    expect(html).toContain(anna.email);
    expect(html).toContain("Firefox auf Linux (dieses Gerät)");
    for (const id of anna.sessions) expect(html).toContain(id);
    for (const secret of [...anna.tokens, ...ben.tokens, ...ben.sessions]) {
      expect(html).not.toContain(secret);
    }
  });

  it("renames the account, but not to nothing, too much or control characters", async () => {
    const rename = (name: string) =>
      callByName("renameAccountAction", "/konto", cookie, [["name", name]]);
    for (const wrong of ["  ", "x".repeat(201), "a\u0007b"]) {
      expect(await rename(wrong)).toContain("Der Name ist leer");
    }
    expect(nameOf()).toBe(anna.name);
    expect(await rename(`  Anna Neu ${run} `)).toContain("Name gespeichert.");
    expect(nameOf()).toBe(`Anna Neu ${run}`);
  });

  it("ends other sessions of the account, never the current one or one of somebody else", async () => {
    const [current, second] = anna.sessions;
    const end = (...ids: string[]) =>
      callWithValues("endSessionsAction", "/konto", cookie, ids);
    for (const id of [current, ben.sessions[0], "x' OR true --"]) {
      await end(id);
    }
    expect(sessionsOf(anna)).toBe(sorted(anna.sessions));

    await end(second);
    expect(sessionsOf(anna)).toBe(sorted([current, anna.sessions[2]]));
    await end();
    expect(sessionsOf(anna)).toBe(current);
    expect(sessionsOf(ben)).toBe(sorted(ben.sessions));
  });

  it("ends all former access with a new password, however many sessions there are", async () => {
    const former = randomBytes(18).toString("base64url");
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.auth_account (id, account_id, provider_id, user_id, password, updated_at)
  VALUES (gen_random_uuid(), '${anna.id}', 'credential', '${anna.id}', '${await hashPassword(former)}', now());
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  SELECT gen_random_uuid(), now() + interval '1 hour', gen_random_uuid(), now(), '${anna.id}' FROM generate_series(1, 150);
INSERT INTO app.auth_verification (id, identifier, value, expires_at)
  SELECT gen_random_uuid(), gen_random_uuid(), id, now() + interval '1 hour' FROM unnest(ARRAY['${anna.id}', '${ben.id}']) id;`,
    );
    expect(out).not.toContain("ERROR");
    const change = (currentPassword: string, headers: HeadersInit) =>
      fetch(new URL("/api/auth/change-password", baseUrl), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: new URL(baseUrl).origin,
          ...headers,
        },
        body: JSON.stringify({
          currentPassword,
          newPassword: randomBytes(18).toString("base64url"),
        }),
      });
    const count = () => sessionsOf(anna).split(",").length;
    const before = count();
    expect((await change("wrong", { Cookie: cookie })).status).toBe(400);
    expect(count()).toBe(before);

    expect((await change(former, { Cookie: cookie })).status).toBe(200);
    expect(sessionsOf(anna)).toBe(anna.sessions[0]);
    expect(sessionsOf(ben)).toBe(sorted(ben.sessions));
    expect(
      psql(
        "postgres",
        `SELECT string_agg(value, ',') FROM app.auth_verification WHERE value IN ('${anna.id}', '${ben.id}')`,
      ),
    ).toBe(ben.id);
  });
});

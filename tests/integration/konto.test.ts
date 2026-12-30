import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callByName, callWithValues } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The settings of the own account: profile, security, tokens and appearance. Accounts, sessions, tokens and
// workspaces are created and removed with SQL.
const run = randomBytes(4).toString("hex");
const person = (name: string) => ({
  id: randomUUID(),
  name: `${name} ${run}`,
  email: `konto-${name}-${run}@qatlas-one.test`,
  sessions: [randomUUID(), randomUUID(), randomUUID()] as const,
  tokens: [0, 1, 2].map(() => randomBytes(24).toString("hex")),
});
const anna = person("anna");
// A stranger without any workspace.
const ben = person("ben");
// Another member of anna's workspace, and a member of another one.
const carl = person("carl");
const dora = person("dora");
const everybody = [anna, ben, carl, dora];
const workspaces = [randomUUID(), randomUUID()] as const;
const annaToken = { id: randomUUID(), name: `Nachtlauf ${run}` };
const AREAS = [
  "/konto",
  "/konto/sicherheit",
  "/konto/tokens",
  "/konto/darstellung",
];
const cookies = new Map<typeof anna, string>();
let cookie = "";

const open = async (path = "/konto", as = anna) => {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies.get(as)! },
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
  for (const one of everybody) {
    const token = one.tokens[0]!;
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies.set(
      one,
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`,
    );
  }
  cookie = cookies.get(anna)!;
  const member = `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member')`;
  const agent = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Firefox/140.0";
  const out = psqlSession(
    "postgres",
    everybody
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
      .concat(
        `INSERT INTO app.workspace (id, name) VALUES ('${workspaces[0]}', 'Konto ${run}'), ('${workspaces[1]}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${workspaces[0]}', '${anna.id}', ${member}), ('${workspaces[0]}', '${carl.id}', ${member}), ('${workspaces[1]}', '${dora.id}', ${member});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES ('${annaToken.id}', '${anna.id}', '${annaToken.name}', '${randomBytes(32).toString("hex")}', 'bkt_test');`,
      )
      .join("\n"),
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_verification WHERE value = '${ben.id}';
DELETE FROM app.workspace WHERE id IN ('${workspaces[0]}', '${workspaces[1]}');
DELETE FROM app.auth_user WHERE id IN (${everybody.map(({ id }) => `'${id}'`).join(",")});`,
  );
});

describe("the settings", () => {
  it("shows name, address and the own sessions without their secrets", async () => {
    const profile = await open();
    expect(profile).toContain(`value="${anna.name}"`);
    expect(profile).toContain(anna.email);
    const html = await open("/konto/sicherheit");
    expect(html).toContain("Firefox auf Linux (dieses Gerät)");
    expect(html).toContain("Nicht eingerichtet");
    expect(html).toContain('href="/konto/zwei-faktor"');
    for (const id of anna.sessions) expect(html).toContain(id);
    for (const secret of [...anna.tokens, ...ben.tokens, ...ben.sessions]) {
      expect(html).not.toContain(secret);
    }
  });

  it("has all four areas without a workspace, but no choice of how items open", async () => {
    for (const path of AREAS) {
      const html = await open(path, ben);
      for (const area of AREAS) expect(html, path).toContain(`href="${area}"`);
    }
    const choice = "Aufgaben und Einträge öffnen als";
    expect(await open("/konto/darstellung", ben)).not.toContain(choice);
    expect(await open("/konto/darstellung")).toContain(choice);
  });

  it("keeps sessions and tokens from every other account", async () => {
    expect(await open("/konto/tokens")).toContain(annaToken.name);
    for (const other of [carl, ben, dora]) {
      const own = cookies.get(other)!;
      const tokens = await open("/konto/tokens", other);
      expect(tokens, other.name).not.toContain(annaToken.name);
      expect(tokens, other.name).not.toContain(annaToken.id);
      const sessions = await open("/konto/sicherheit", other);
      for (const id of anna.sessions) expect(sessions).not.toContain(id);
      expect(
        await callWithValues("revokeTokenAction", "/konto/tokens", own, [
          annaToken.id,
        ]),
        other.name,
      ).toContain("Das Token gibt es nicht.");
      await callWithValues("endSessionsAction", "/konto/sicherheit", own, [
        anna.sessions[1],
      ]);
    }
    expect(sessionsOf(anna)).toBe(sorted(anna.sessions));
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.api_token WHERE id = '${annaToken.id}' AND revoked_at IS NULL`,
      ),
    ).toBe("1");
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
      callWithValues("endSessionsAction", "/konto/sicherheit", cookie, ids);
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

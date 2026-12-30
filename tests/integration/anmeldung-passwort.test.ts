import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
} from "node:crypto";
import { once } from "node:events";
import { hashPassword, symmetricEncrypt } from "better-auth/crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  PASSWORD_MAIL_JOB,
  passwordMailKey,
} from "@/lib/accounts/password-mail";
import { createApiTokenValue } from "@/lib/tokens/token";
import { callByName, LEVEL_FIELDS } from "./forms";
import { withProof } from "./sign-in";
import {
  baseUrl,
  compose,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// What is left of an account after a new password: only what comes after it, and the session it was
// changed in. A transaction held open puts what happens at the same time into a fixed order.
const mailpitUrl =
  process.env.QATLAS_ONE_MAILPIT_URL ?? "http://mailpit.localhost:27000";
const run = randomBytes(4).toString("hex");
const address = `10.${randomInt(256)}.${randomInt(1, 255)}.7`;
const totpSecret = randomBytes(16).toString("hex");
const former = randomBytes(18).toString("base64url");
const next = () => randomBytes(18).toString("base64url");
const names = [
  ...(["links", "waits", "code", "twice", "often"] as const),
  ...(["changes", "resets", "races"] as const),
  // Never set one. The colleague shares a workspace with "changes".
  ...(["colleague", "elsewhere", "stranger"] as const),
];
type Name = (typeof names)[number];
const ids = Object.fromEntries(
  names.map((name) => [name, randomUUID()]),
) as Record<Name, string>;
const withFactor: Name[] = ["links", "code"];
const workspaces = { shared: randomUUID(), other: randomUUID() };
const mailOf = (name: Name) => `passwort-${name}-${run}@qatlas-one.test`;
const sql = (text: string) => psql("postgres", text);
const sessionsOf = (name: Name) =>
  Number(
    sql(`SELECT count(*) FROM app.auth_session WHERE user_id = '${ids[name]}'`),
  );

class Browser {
  private cookies = new Map<string, string>();

  get cookie() {
    return [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; ");
  }
  async post(path: string, body: object): Promise<Response> {
    const response = await fetch(new URL(`/api/auth${path}`, baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: new URL(baseUrl).origin,
        "X-Forwarded-For": address,
        Cookie: this.cookie,
      },
      body: JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (/max-age=0/i.test(line) || !value) this.cookies.delete(name!);
      else this.cookies.set(name!, value);
    }
    return response;
  }
  signIn(name: Name, password = former) {
    return withProof((proof) =>
      this.post("/sign-in/email", { email: mailOf(name), password, ...proof }),
    );
  }
  enterCode() {
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
    const mac = createHmac("sha1", totpSecret).update(message).digest();
    const value = mac.readUInt32BE(mac[mac.length - 1]! & 15) & 0x7fffffff;
    const code = String(value % 1_000_000).padStart(6, "0");
    return this.post("/two-factor/verify-totp", { code });
  }
  change(currentPassword: string, newPassword: string, revokeTokens = false) {
    const body = { currentPassword, newPassword, revokeTokens };
    return this.post("/change-password", body);
  }
}

async function signedIn(name: Name, password = former): Promise<Browser> {
  const browser = new Browser();
  expect((await browser.signIn(name, password)).status).toBe(200);
  return browser;
}

/** Runs the statement and commits it only once the request waits in one that contains `text`. */
async function during<T>(
  statement: string,
  text: string,
  request: () => Promise<T>,
): Promise<T> {
  const connection = psqlConnection("postgres");
  try {
    connection.stdin!.write(`BEGIN;\n${statement};\n\\echo changed\n`);
    let printed = "";
    while (!printed.includes("changed")) {
      printed += String((await once(connection.stdout!, "data"))[0]);
    }
    const answer = request();
    const waiting = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND query ILIKE '%${text}%' AND pid <> pg_backend_pid()`,
        ),
      (count) => count === "1",
      20_000,
      200,
    );
    connection.stdin!.end("COMMIT;\n");
    expect(waiting).toBe("1");
    return await answer;
  } finally {
    connection.stdin!.end();
  }
}
const changeDuring = async <T>(
  name: Name,
  password: string,
  text: string,
  request: () => Promise<T>,
  more = "",
) =>
  during(
    `UPDATE app.auth_account SET password = '${await hashPassword(password)}'${more} WHERE user_id = '${ids[name]}'`,
    text,
    request,
  );

/** The secret of a link to set a password, as a mail carries it. */
function newLink(name: Name): string {
  const token = next();
  const identifier = createHash("sha256")
    .update(`reset-password:${token}`)
    .digest("base64url");
  sql(
    `INSERT INTO app.auth_verification (identifier, value, expires_at) VALUES ('${identifier}', '${ids[name]}', now() + interval '1 hour')`,
  );
  return token;
}

const mailIds = new Set<string>();
/** The newest first. */
async function mailsTo(name: Name): Promise<string[]> {
  const response = await fetch(
    `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${mailOf(name)}"`)}`,
  );
  const { messages } = (await response.json()) as {
    messages: { ID: string }[];
  };
  messages.forEach(({ ID }) => mailIds.add(ID));
  return messages.map(({ ID }) => ID);
}
/** The text of the newest mail once there are that many, and no more. */
async function lastMail(name: Name, count: number): Promise<string> {
  const found = await waitFor(
    () => mailsTo(name),
    (mails) => mails.length >= count,
    30_000,
    500,
  );
  expect(found).toHaveLength(count);
  const mail = await fetch(`${mailpitUrl}/api/v1/message/${found[0]}`);
  return ((await mail.json()) as { Text: string }).Text;
}

beforeAll(async () => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const encrypt = (data: string) => symmetricEncrypt({ key: secret, data });
  const factor = await encrypt(totpSecret);
  const codes = await encrypt("[]");
  const hash = await hashPassword(former);
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${mailOf(n)}', true, ${withFactor.includes(n)})`).join(",")};
INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at) VALUES
  ${names.map((n) => `('${ids[n]}', 'credential', '${ids[n]}', '${hash}', now())`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${withFactor.map((n) => `('${factor}', '${codes}', '${ids[n]}', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES
  ('${workspaces.shared}', 'Passwort 1 ${run}'), ('${workspaces.other}', 'Passwort 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT m.workspace_id, m.user_id, r.id
    FROM app.role r, (VALUES
      ('${workspaces.shared}'::uuid, '${ids.changes}'::uuid), ('${workspaces.shared}', '${ids.colleague}'),
      ('${workspaces.other}', '${ids.elsewhere}')) m (workspace_id, user_id)
   WHERE r.workspace_id IS NULL AND r.level = 'workspace' AND r.key = 'member';`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(async () => {
  const accounts = names.map((name) => `'${ids[name]}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.job WHERE key IN (${accounts});
DELETE FROM app.rate_limit_counter WHERE key LIKE '%${address}' OR key IN (${names.map((name) => `'${passwordMailKey(ids[name])}'`).join(",")});
DELETE FROM app.auth_verification WHERE value IN (${accounts});
DELETE FROM app.workspace WHERE id IN ('${workspaces.shared}', '${workspaces.other}');
DELETE FROM app.auth_user WHERE id IN (${accounts});`,
  );
  if (mailIds.size > 0) {
    await fetch(`${mailpitUrl}/api/v1/messages`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ IDs: [...mailIds] }),
    });
  }
});

it("ends sessions, other links and waiting sign-ins with the link of a mail", async () => {
  const links = [newLink("links"), newLink("links")];
  const waiting = new Browser();
  const answer = await waiting.signIn("links");
  expect(await answer.json()).toMatchObject({ twoFactorRedirect: true });
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_session (expires_at, token, updated_at, user_id)
  SELECT now() + interval '1 hour', gen_random_uuid(), now(), '${ids.links}' FROM generate_series(1, 150);`,
  );
  expect(out).not.toContain("ERROR");

  const reset = (token: string, newPassword: string) =>
    new Browser().post("/reset-password", { token, newPassword });
  const password = next();
  expect((await reset(links[0]!, password)).status).toBe(200);
  expect(sessionsOf("links")).toBe(0);
  expect((await reset(links[1]!, next())).status).toBe(400);
  expect((await waiting.enterCode()).status).toBe(401);
  expect(sessionsOf("links")).toBe(0);

  const after = new Browser();
  expect((await after.signIn("links", password)).status).toBe(200);
  expect((await after.enterCode()).status).toBe(200);
  expect(sessionsOf("links")).toBe(1);
});

it("leaves no session to a sign-in that began before the new password", async () => {
  const password = next();
  const answer = await changeDuring("waits", password, "FOR SHARE", () =>
    new Browser().signIn("waits"),
  );
  expect(answer.status).toBe(401);
  expect(sessionsOf("waits")).toBe(0);
  expect((await new Browser().signIn("waits", password)).status).toBe(200);
});

it("leaves none to a code either", async () => {
  const browser = new Browser();
  await browser.signIn("code");
  const answer = await changeDuring("code", next(), "auth_verification", () =>
    browser.enterCode(),
  );
  expect(answer.status).toBe(401);
  expect(sessionsOf("code")).toBe(0);
});

it("lets only one of two changes from the same password through", async () => {
  const password = next();
  const late = next();
  const browser = await signedIn("twice");
  const answer = await changeDuring("twice", password, "auth_account", () =>
    browser.change(former, late),
  );
  expect(answer.ok).toBe(false);
  expect(sessionsOf("twice")).toBe(0);
  expect((await new Browser().signIn("twice", late)).status).toBe(401);
  expect((await new Browser().signIn("twice", password)).status).toBe(200);
});

it("mails a change, and many of them in one mail once the limit is reached", async () => {
  const browser = await signedIn("often");
  const key = passwordMailKey(ids.often);
  let current = former;
  const change = async (revokeTokens = false) => {
    const password = next();
    const answer = await browser.change(current, password, revokeTokens);
    expect(answer.status).toBe(200);
    current = password;
  };
  const waitingJobs = () =>
    sql(
      `SELECT count(*) FROM app.job WHERE type = '${PASSWORD_MAIL_JOB}' AND key = '${ids.often}'
         AND status = 'queued' AND run_at > now() + interval '1 minute'`,
    );
  await change();
  expect(await lastMail("often", 1)).toContain(
    "Deine API-Tokens gelten weiter.",
  );

  sql(
    `UPDATE app.rate_limit_counter SET available = 0, updated_at = clock_timestamp() + interval '1 hour' WHERE key = '${key}'`,
  );
  await change();
  expect(
    await waitFor(
      async () => waitingJobs(),
      (n) => n === "1",
      30_000,
      200,
    ),
  ).toBe("1");
  for (const revokeTokens of [false, true, false]) await change(revokeTokens);
  expect(waitingJobs()).toBe("1");
  expect(await mailsTo("often")).toHaveLength(1);
  expect(sessionsOf("often")).toBe(1);

  sql(`DELETE FROM app.rate_limit_counter WHERE key = '${key}'`);
  sql(
    `UPDATE app.job SET run_at = now() WHERE type = '${PASSWORD_MAIL_JOB}' AND key = '${ids.often}' AND status = 'queued'`,
  );
  expect(await lastMail("often", 2)).toContain(
    "Dabei wurden alle API-Tokens widerrufen.",
  );
  expect(waitingJobs()).toBe("0");
});

describe("the API tokens", () => {
  function newToken(name: Name): string {
    const { token, hash, displayPrefix } = createApiTokenValue();
    sql(
      `INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids[name]}', 'Agent', '${hash}', '${displayPrefix}')`,
    );
    return token;
  }
  const ask = (path: string, token: string) =>
    fetch(new URL(`/api/v1${path}`, baseUrl), {
      headers: { Authorization: `Bearer ${token}` },
    });
  const statuses = (...tokens: string[]) =>
    Promise.all(tokens.map(async (token) => (await ask("/me", token)).status));
  const validOf = (name: Name) =>
    sql(
      `SELECT count(*) FROM app.api_token WHERE user_id = '${ids[name]}' AND revoked_at IS NULL`,
    );
  let foreign: string[];
  beforeAll(() => {
    foreign = (["colleague", "elsewhere", "stranger"] as const).map(newToken);
  });
  afterEach(async () => {
    expect(await statuses(...foreign)).toEqual([200, 200, 200]);
  });

  it("go on after a change, and all end with it if the person wants that", async () => {
    const own = [newToken("changes"), newToken("changes")];
    const browser = await signedIn("changes");
    const second = next();
    expect((await browser.change(former, second)).status).toBe(200);
    expect(await statuses(...own)).toEqual([200, 200]);
    expect(await lastMail("changes", 1)).toContain(
      "Deine API-Tokens gelten weiter.",
    );

    for (const [current, password] of [
      ["wrong", next()],
      [second, "kurz"],
    ] as const) {
      expect((await browser.change(current, password, true)).status).toBe(400);
    }
    expect(await statuses(...own)).toEqual([200, 200]);

    const stream = await ask(
      `/workspaces/${workspaces.shared}/changes/stream`,
      own[0]!,
    );
    expect(stream.status).toBe(200);
    expect((await browser.change(second, next(), true)).status).toBe(200);
    expect(await statuses(...own)).toEqual([401, 401]);
    // One line of the audit log for both, although nobody acts while a password is set.
    expect(
      sql(
        `SELECT concat_ws(' ', count(DISTINCT e.line_id), count(*)) FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
          WHERE e.workspace_id = '${workspaces.shared}' AND e.account_id = '${ids.changes}' AND i.after ->> 'cause' = 'password'`,
      ),
    ).toBe("1 2");
    expect(await stream.text()).toContain('"reason":"unauthenticated"');
    expect(await lastMail("changes", 2)).toContain(
      "Dabei wurden alle API-Tokens widerrufen.",
    );
    // Whoever changed it stays signed in, and new tokens are as good as any.
    expect(sessionsOf("changes")).toBe(1);
    expect(await statuses(newToken("changes"))).toEqual([200]);
  });

  it("go on after a reset, and all end with it if the person wants that", async () => {
    const own = newToken("resets");
    const reset = (token: string, newPassword: string, more = {}) =>
      new Browser().post("/reset-password", { token, newPassword, ...more });
    expect((await reset(newLink("resets"), next())).status).toBe(200);
    expect(await statuses(own)).toEqual([200]);

    const revoke = { revokeTokens: true };
    const link = newLink("resets");
    expect((await reset(next(), next(), revoke)).status).toBe(400);
    expect((await reset(link, "kurz", revoke)).status).toBe(400);
    expect(await statuses(own)).toEqual([200]);

    expect((await reset(link, next(), revoke)).status).toBe(200);
    expect(await statuses(own)).toEqual([401]);
  });

  it("go on if another change was faster, and none is created past the one that ends them", async () => {
    const own = newToken("races");
    const second = next();
    const late = await signedIn("races");
    const refused = await changeDuring("races", second, "auth_account", () =>
      late.change(former, next(), true),
    );
    expect(refused.ok).toBe(false);
    expect(await statuses(own)).toEqual([200]);

    // The new password comes first.
    const third = next();
    const creates = await signedIn("races", second);
    const created = await changeDuring(
      "races",
      third,
      "hashtext(",
      () =>
        callByName("createTokenAction", "/konto/tokens", creates.cookie, [
          ["name", "Agent"],
          ["scope", "all"],
          ...LEVEL_FIELDS,
        ]),
      ", revoke_tokens = true",
    );
    expect(created).not.toMatch(/bkt_[\w-]{43}/);
    expect(validOf("races")).toBe("0");

    // The token comes first.
    const changes = await signedIn("races", third);
    const changed = await during(
      `SELECT pg_advisory_xact_lock(hashtext('api_token:${ids.races}'));
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.races}', 'Agent', '${next()}', 'p')`,
      "auth_account",
      () => changes.change(third, next(), true),
    );
    expect(changed.status).toBe(200);
    expect(validOf("races")).toBe("0");
    expect(await lastMail("races", 1)).toContain(
      "Dabei wurden alle API-Tokens widerrufen.",
    );
  });
});

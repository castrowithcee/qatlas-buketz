import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
} from "node:crypto";
import { once } from "node:events";
import { hashPassword, symmetricEncrypt } from "better-auth/crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  PASSWORD_MAIL_JOB,
  passwordMailKey,
} from "@/lib/accounts/password-mail";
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
  process.env.BUKETZ_MAILPIT_URL ?? "http://mailpit.localhost:27000";
const run = randomBytes(4).toString("hex");
const address = `10.${randomInt(256)}.${randomInt(1, 255)}.7`;
const totpSecret = randomBytes(16).toString("hex");
const former = randomBytes(18).toString("base64url");
const next = () => randomBytes(18).toString("base64url");
const names = ["links", "waits", "code", "twice", "often"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(
  names.map((name) => [name, randomUUID()]),
) as Record<Name, string>;
const withFactor: Name[] = ["links", "code"];
const mailOf = (name: Name) => `passwort-${name}-${run}@buketz.test`;
const sql = (text: string) => psql("postgres", text);
const sessionsOf = (name: Name) =>
  Number(
    sql(`SELECT count(*) FROM app.auth_session WHERE user_id = '${ids[name]}'`),
  );

class Browser {
  private cookies = new Map<string, string>();

  async post(path: string, body: object): Promise<Response> {
    const response = await fetch(new URL(`/api/auth${path}`, baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: new URL(baseUrl).origin,
        "X-Forwarded-For": address,
        Cookie: [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; "),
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
  change(currentPassword: string, newPassword: string) {
    return this.post("/change-password", { currentPassword, newPassword });
  }
}

async function signedIn(name: Name): Promise<Browser> {
  const browser = new Browser();
  expect((await browser.signIn(name)).status).toBe(200);
  return browser;
}

/** Sets a new password and commits only once the request waits in a statement that contains `text`. */
async function changeDuring(
  name: Name,
  password: string,
  text: string,
  request: () => Promise<Response>,
): Promise<Response> {
  const hash = await hashPassword(password);
  const connection = psqlConnection("postgres");
  try {
    connection.stdin!.write(
      `BEGIN;\nUPDATE app.auth_account SET password = '${hash}' WHERE user_id = '${ids[name]}';\n\\echo changed\n`,
    );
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

const mailIds = new Set<string>();
async function mailsTo(name: Name): Promise<number> {
  const response = await fetch(
    `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${mailOf(name)}"`)}`,
  );
  const { messages } = (await response.json()) as {
    messages: { ID: string }[];
  };
  messages.forEach(({ ID }) => mailIds.add(ID));
  return messages.length;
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
  ${withFactor.map((n) => `('${factor}', '${codes}', '${ids[n]}', true)`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(async () => {
  const accounts = names.map((name) => `'${ids[name]}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.job WHERE key IN (${accounts});
DELETE FROM app.rate_limit_counter WHERE key LIKE '%${address}' OR key = '${passwordMailKey(ids.often)}';
DELETE FROM app.auth_verification WHERE value IN (${accounts});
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
  const links = [next(), next()];
  const identifiers = links.map((token) =>
    createHash("sha256").update(`reset-password:${token}`).digest("base64url"),
  );
  const waiting = new Browser();
  const answer = await waiting.signIn("links");
  expect(await answer.json()).toMatchObject({ twoFactorRedirect: true });
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_verification (identifier, value, expires_at) VALUES
  ${identifiers.map((id) => `('${id}', '${ids.links}', now() + interval '1 hour')`).join(",")};
INSERT INTO app.auth_session (expires_at, token, updated_at, user_id)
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
  const change = async () => {
    const password = next();
    expect((await browser.change(current, password)).status).toBe(200);
    current = password;
  };
  const mails = (count: number) =>
    waitFor(
      () => mailsTo("often"),
      (found) => found >= count,
      30_000,
      500,
    );
  const waitingJobs = () =>
    sql(
      `SELECT count(*) FROM app.job WHERE type = '${PASSWORD_MAIL_JOB}' AND key = '${ids.often}'
         AND status = 'queued' AND run_at > now() + interval '1 minute'`,
    );
  await change();
  expect(await mails(1)).toBe(1);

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
  for (let n = 0; n < 3; n++) await change();
  expect(waitingJobs()).toBe("1");
  expect(await mailsTo("often")).toBe(1);
  expect(sessionsOf("often")).toBe(1);

  sql(`DELETE FROM app.rate_limit_counter WHERE key = '${key}'`);
  sql(
    `UPDATE app.job SET run_at = now() WHERE type = '${PASSWORD_MAIL_JOB}' AND key = '${ids.often}' AND status = 'queued'`,
  );
  expect(await mails(2)).toBe(2);
  expect(waitingJobs()).toBe("0");
});

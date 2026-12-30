import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { hashPassword, symmetricEncrypt } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addressCounterKeys } from "@/lib/auth/attempts";
import { actionId, invoke } from "./forms";
import { withProof } from "./sign-in";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// The limits of the sign-in: failed attempts per account, device and address, codes of the second
// factor, and mails for a new password and for invitations. Counters are set with SQL instead of
// sending hundreds of requests. The proof against bots is asked for much earlier, see bot-schutz.test.ts; here every
// sign-in brings one along when it has to. Mails come from Mailpit (QATLAS_ONE_MAILPIT_URL).
const mailpitUrl =
  process.env.QATLAS_ONE_MAILPIT_URL ?? "http://mailpit.localhost:27000";
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const DEVICE = "qatlas-one.known_device";
const SESSION = "qatlas-one.session_token";
const SHARED = "sign-in-address:no-trusted-ip";

const network = `10.${randomInt(256)}.${randomInt(1, 255)}`;
const ip = (host: number) => `${network}.${host}`;
const password = randomBytes(18).toString("base64url");
const nextPassword = randomBytes(18).toString("base64url");
const totpSecret = randomBytes(16).toString("hex");
const backupCode = `${randomBytes(3).toString("hex")}-backup`;
const mailOf = (name: string) => `${name}-grenze-${run}@qatlas-one.test`;
const nobody = mailOf("nobody");

const office = Array.from({ length: 50 }, (_, n) => `office${n}`);
const factors = Array.from({ length: 6 }, (_, n) => `factor${n}`);
const singles = [
  "home", // attacked, has a device of its own
  "crowd", // attacked at the same moment
  "neighbour", // shares a device with home
  "known", // compared with nobody
  "forgot", // sets a new password by mail
] as const;
const managers = {
  chief: "w1", // admin of w1, confirmed second factor
  deputy: "w1", // another one
  member: "w1", // may not invite
  foreign: "w2", // admin of w2
} as const;
type Manager = keyof typeof managers;
const ws = { w1: randomUUID(), w2: randomUUID() };
const ids = Object.fromEntries(
  [...office, ...factors, ...singles, ...Object.keys(managers)].map((name) => [
    name,
    randomUUID(),
  ]),
) as Record<string, string>;
const cookies = {} as Record<Manager, string>;

const sql = (text: string) => psql("postgres", text);
const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
/** What is left. From an hour ahead nothing fills up before the next attempt that is counted. */
const setCounter = (key: string, available: number) =>
  sql(
    `INSERT INTO app.rate_limit_counter (key, available, updated_at) VALUES ('${key}', ${available}, clock_timestamp() + interval '1 hour')
     ON CONFLICT (key) DO UPDATE SET available = excluded.available, updated_at = excluded.updated_at`,
  );
const counter = (key: string) =>
  Number(
    sql(`SELECT available FROM app.rate_limit_counter WHERE key = '${key}'`) ||
      NaN,
  );
/** Without solving anything, whose time would count. */
const asksNoProof = (host: number, emails: string[]) =>
  sql(
    `DELETE FROM app.rate_limit_counter WHERE key IN (${list([
      `sign-in-proof-address:${ip(host)}`,
      ...emails.map((email) => addressCounterKeys(email)[2]!),
    ])})`,
  );
const accountKey = (email: string) => addressCounterKeys(email)[0]!;
const resetKey = (email: string) => addressCounterKeys(email)[1]!;

class Browser {
  readonly cookies = new Map<string, string>();
  constructor(readonly address: string | null) {}

  async post(path: string, body: object): Promise<Response> {
    const response = await fetch(new URL(path, baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        ...(this.address ? { "X-Forwarded-For": this.address } : {}),
        ...(this.cookies.size > 0 ? { Cookie: this.header() } : {}),
      },
      body: JSON.stringify(body),
      redirect: "manual",
    });
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (/max-age=0/i.test(line) || !value) this.cookies.delete(name!);
      else this.cookies.set(name!, value);
    }
    return response;
  }
  header() {
    return [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; ");
  }
  signIn(email: string, entered = password) {
    return withProof((proof) =>
      this.post("/api/auth/sign-in/email", {
        ...{ email, password: entered },
        ...proof,
      }),
    );
  }
  code(value: string) {
    return this.post("/api/auth/two-factor/verify-totp", { code: value });
  }
}

const statuses = (answers: Response[]) => answers.map(({ status }) => status);

async function expectRefused(response: Response, most: number) {
  expect(response.status).toBe(429);
  const wait = Number(response.headers.get("retry-after"));
  expect(wait).toBeGreaterThan(0);
  expect(wait).toBeLessThanOrEqual(most);
  expect((await response.json()).retryAfter).toBe(wait);
}

/** What somebody sees of an answer, without what differs between any two of them. */
async function seen(response: Response) {
  const body = await response.json();
  if (response.status === 429) body.retryAfter = "some time";
  const headers = [...response.headers]
    .filter(([name]) => name !== "date")
    .map(([name, value]) => [
      name,
      name === "retry-after" ? "" : value!.replace(/'nonce-[^']+'/, "'nonce'"),
    ]);
  return { status: response.status, body, headers };
}

function totp(step: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", totpSecret).update(message).digest();
  const value = mac.readUInt32BE(mac[mac.length - 1]! & 15) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}
const step = () => Math.floor(Date.now() / 30_000);
/** Not one of the codes that hold around now. */
function wrongCode(): string {
  const valid = [-2, -1, 0, 1, 2].map((offset) => totp(step() + offset));
  return ["000000", "111111", "222222", "333333", "444444", "555555"].find(
    (code) => !valid.includes(code),
  )!;
}

const mailIds = new Set<string>();
async function mailsTo(address: string): Promise<string[]> {
  const response = await fetch(
    `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
  );
  const { messages } = (await response.json()) as {
    messages: { ID: string }[];
  };
  messages.forEach(({ ID }) => mailIds.add(ID));
  return messages.map(({ ID }) => ID);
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
  const hash = await hashPassword(password);
  const factorSecret = await encrypt(totpSecret);
  const factorCodes = await encrypt(JSON.stringify([backupCode]));
  const twoFactor = [...factors, "chief", "deputy", "foreign"];
  const names = Object.keys(ids);
  const sessions = (Object.keys(managers) as Manager[]).map((name) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[name] = `${SESSION}=${encodeURIComponent(`${token}.${signature}`)}`;
    return `(now() + interval '1 hour', '${token}', now(), '${ids[name]}')`;
  });
  const members = Object.entries(managers).map(
    ([name, workspace]) =>
      `('${ws[workspace]}', '${ids[name]}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = '${name === "member" ? "member" : "admin"}'))`,
  );
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${mailOf(n)}', true, ${twoFactor.includes(n)})`).join(",")};
INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at) VALUES
  ${names.map((n) => `('${ids[n]}', 'credential', '${ids[n]}', '${hash}', now())`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${twoFactor.map((n) => `('${factorSecret}', '${factorCodes}', '${ids[n]}', true)`).join(",")};
INSERT INTO app.auth_session (expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.w1}', 'Anmeldung 1 ${run}'), ('${ws.w2}', 'Anmeldung 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ${members.join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(async () => {
  const accounts = Object.values(ids);
  const keys = [
    SHARED,
    ...[...Object.keys(ids).map(mailOf), nobody].flatMap(addressCounterKeys),
    ...accounts.map((id) => `second-factor:${id}`),
    ...Object.values(ws).map((id) => `invitation-mails:${id}`),
  ];
  sql(
    `DELETE FROM app.rate_limit_counter WHERE key IN (${list(keys)}) OR key LIKE '%:${network}.%' OR key LIKE 'test-${run}:%'`,
  );
  sql(`DELETE FROM app.auth_rate_limit WHERE key LIKE 'test-${run}:%'`);
  sql(
    `DELETE FROM app.invitation WHERE email LIKE '%-grenze-${run}@qatlas-one.test'`,
  );
  sql(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))})`);
  sql(`DELETE FROM app.auth_user WHERE id IN (${list(accounts)})`);
  if (mailIds.size > 0) {
    await fetch(`${mailpitUrl}/api/v1/messages`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ IDs: [...mailIds] }),
    });
  }
});

describe("the counting of attempts", () => {
  const consume = (key: string, cost: number) =>
    JSON.parse(
      psql(
        "buketz_app",
        `SELECT row_to_json(c) FROM app.consume_rate_limits(ARRAY['test-${run}:${key}'], ARRAY[10], ARRAY[3600], ARRAY[${cost}], NULL, '{}', '{}', 30) c`,
      ),
    ) as { allowed: boolean; available: number[] };

  it("gives back, but never beyond the capacity", () => {
    expect(consume("back", 4).available[0]).toBeCloseTo(6, 1);
    const back = consume("back", -1);
    expect(back.allowed).toBe(true);
    expect(back.available[0]).toBeCloseTo(7, 1);
    expect(consume("back", -9).available[0]).toBe(10);
    expect(consume("back", 0).available[0]).toBe(10);
  });

  it("forgets the windows that nobody else removes any more", () => {
    sql(`INSERT INTO app.auth_rate_limit (key, count, last_request) VALUES
      ('test-${run}:old', 1, extract(epoch FROM now() - interval '2 hours') * 1000),
      ('test-${run}:young', 1, extract(epoch FROM now()) * 1000)`);
    psql("buketz_app", "SELECT app.delete_unused_rate_limits()");
    expect(
      sql(
        `SELECT string_agg(key, ',') FROM app.auth_rate_limit WHERE key LIKE 'test-${run}:%'`,
      ),
    ).toBe(`test-${run}:young`);
  });
});

describe("an office behind one address", () => {
  it("signs in with fifty people at once, and none of it counts", async () => {
    const answers = await Promise.all(
      office.map((name) => new Browser(ip(1)).signIn(mailOf(name))),
    );
    expect(statuses(answers)).toEqual(Array(50).fill(200));
    expect(counter(`sign-in-address:${ip(1)}`)).toBeCloseTo(100, 3);
    expect(counter(accountKey(mailOf("office0")))).toBeCloseTo(10, 3);
  });

  it("enters the codes of its second factors at once", async () => {
    const answers = await Promise.all(
      factors.slice(1).map(async (name) => {
        const browser = new Browser(ip(1));
        await browser.signIn(mailOf(name));
        return browser.code(totp(step()));
      }),
    );
    expect(statuses(answers)).toEqual(Array(5).fill(200));
  });
});

describe("an account under attack from many addresses", () => {
  const home = new Browser(ip(2));

  it("lets the person in on their own device, whatever others do", async () => {
    const email = mailOf("home");
    const first = await home.signIn(email);
    expect(first.status).toBe(200);
    const cookie = first.headers
      .getSetCookie()
      .find((line) => line.startsWith(`${DEVICE}=`));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(decodeURIComponent(cookie!)).not.toContain("home");

    setCounter(accountKey(email), 3);
    const guesses: Response[] = [];
    for (let n = 0; n < 5; n++) {
      guesses.push(await new Browser(ip(10 + n)).signIn(email, `wrong-${n}`));
    }
    expect(statuses(guesses)).toEqual([401, 401, 401, 429, 429]);
    await expectRefused(guesses[4]!, 90);
    // Not even the right password helps whoever is not known.
    expect((await new Browser(ip(15)).signIn(email)).status).toBe(429);

    setCounter(`sign-in-address:${ip(2)}`, 0);
    for (let n = 0; n < 3; n++) {
      expect((await home.signIn(email)).status).toBe(200);
    }
    // The others of that address are refused, and other accounts are not affected.
    expect((await new Browser(ip(2)).signIn(mailOf("known"))).status).toBe(429);
    expect((await new Browser(ip(16)).signIn(mailOf("known"))).status).toBe(
      200,
    );
  });

  it("checks no more than ten of a hundred guesses at the same time", async () => {
    const email = mailOf("crowd");
    const answers = await Promise.all(
      Array.from({ length: 100 }, (_, n) =>
        new Browser(ip(100 + n)).signIn(email, `wrong-${n}`),
      ),
    );
    const checked = statuses(answers).filter((status) => status !== 429);
    expect(checked.length).toBeGreaterThan(0);
    expect(checked.length).toBeLessThanOrEqual(10);
    expect(checked.every((status) => status === 401)).toBe(true);
    expect((await new Browser(ip(99)).signIn(email)).status).toBe(429);
  });

  it("gives nothing to whoever has only the mark of the device", async () => {
    const email = mailOf("home");
    const stolen = new Browser(ip(20));
    stolen.cookies.set(DEVICE, home.cookies.get(DEVICE)!);
    const session = await fetch(new URL("/api/auth/get-session", baseUrl), {
      headers: { Cookie: stolen.header(), "X-Forwarded-For": ip(20) },
    });
    expect(await session.json()).toBeNull();
    const page = await fetch(new URL("/konto", baseUrl), {
      headers: { Cookie: stolen.header(), "X-Forwarded-For": ip(20) },
      redirect: "manual",
    });
    expect(page.status).toBe(307);

    // For another account it is no mark at all.
    setCounter(accountKey(mailOf("neighbour")), 0);
    expect((await stolen.signIn(mailOf("neighbour"))).status).toBe(429);

    setCounter(accountKey(email), 0);
    const forged = new Browser(ip(21));
    const value = decodeURIComponent(stolen.cookies.get(DEVICE)!);
    const at = value.lastIndexOf(".") + 1;
    const other = value[at] === "A" ? "B" : "A";
    forged.cookies.set(
      DEVICE,
      encodeURIComponent(value.slice(0, at) + other + value.slice(at + 1)),
    );
    expect((await forged.signIn(email)).status).toBe(429);

    const guesses: Response[] = [];
    for (let n = 0; n < 11; n++) {
      guesses.push(await stolen.signIn(email, `wrong-${n}`));
    }
    expect(statuses(guesses)).toEqual([...Array(10).fill(401), 429]);
  });
});

describe("an address", () => {
  it("is limited over all accounts, and all without a trustworthy one together", async () => {
    setCounter(`sign-in-address:${ip(3)}`, 1);
    expect(
      (await new Browser(ip(3)).signIn(mailOf("office1"), "wrong")).status,
    ).toBe(401);
    await expectRefused(
      await new Browser(ip(3)).signIn(mailOf("office2"), "wrong"),
      9,
    );

    setCounter(SHARED, 500);
    try {
      const several = new Browser(`${ip(4)}, ${ip(5)}`);
      expect((await several.signIn(mailOf("office3"), "wrong")).status).toBe(
        401,
      );
      expect(counter(SHARED)).toBeCloseTo(499, 3);
      setCounter(SHARED, 0);
      // Which entry comes first changes nothing.
      const turned = new Browser(`${ip(5)}, ${ip(4)}`);
      expect((await turned.signIn(mailOf("office4"), "wrong")).status).toBe(
        429,
      );
      expect((await new Browser(ip(4)).signIn(mailOf("office4"))).status).toBe(
        200,
      );
      sql(`DELETE FROM app.rate_limit_counter WHERE key = '${SHARED}'`);
      expect((await new Browser(null).signIn(mailOf("office5"))).status).toBe(
        200,
      );
    } finally {
      sql(`DELETE FROM app.rate_limit_counter WHERE key = '${SHARED}'`);
    }
  });
});

describe("known and unknown addresses", () => {
  const known = mailOf("known");
  const refill = () => {
    for (const email of [known, nobody]) setCounter(accountKey(email), 10);
    setCounter(`sign-in-address:${ip(6)}`, 100);
  };

  it("get the same answers, before and after the limit", async () => {
    refill();
    const wrong = async (email: string) =>
      seen(await new Browser(ip(6)).signIn(email, "wrong"));
    const refused = await wrong(known);
    expect(refused.status).toBe(401);
    expect(await wrong(nobody)).toEqual(refused);

    for (const email of [known, nobody]) setCounter(accountKey(email), 0);
    const limited = await wrong(known);
    expect(limited.status).toBe(429);
    expect(await wrong(nobody)).toEqual(limited);

    const reset = async (email: string) =>
      seen(
        await new Browser(ip(6)).post("/api/auth/request-password-reset", {
          email,
        }),
      );
    const sent = await reset(known);
    expect(sent.status).toBe(200);
    expect(await reset(nobody)).toEqual(sent);
    for (const email of [known, nobody]) setCounter(resetKey(email), 0);
    const stopped = await reset(known);
    expect(stopped.status).toBe(429);
    expect(await reset(nobody)).toEqual(stopped);
    await waitFor(
      () => mailsTo(known),
      ({ length }) => length > 0,
      30_000,
    );
  });

  it("take the same time", async () => {
    const times = { [known]: [] as number[], [nobody]: [] as number[] };
    for (let round = 0; round < 45; round++) {
      if (round % 9 === 0) refill();
      asksNoProof(6, [known, nobody]);
      // Taking turns, so that a slow moment of the machine meets both.
      for (const email of round % 2 ? [known, nobody] : [nobody, known]) {
        const start = performance.now();
        const answer = await new Browser(ip(6)).signIn(email, "wrong");
        await answer.text();
        times[email]!.push(performance.now() - start);
        expect(answer.status).toBe(401);
      }
    }
    const median = (values: number[]) =>
      values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
    const [a, b] = [median(times[known]!), median(times[nobody]!)];
    // Hashing the password takes most of the time. Leaving it out for one of them would be several
    // times faster; that both ask the same of the database is checked in server.test.ts.
    expect(Math.max(a, b) / Math.min(a, b)).toBeLessThan(1.5);
  });
});

describe("the second factor", () => {
  const email = mailOf("factor0");
  const key = `second-factor:${ids.factor0}`;
  const challenge = async (host: number) => {
    const browser = new Browser(ip(host));
    const answer = await browser.signIn(email);
    expect((await answer.json()).twoFactorRedirect).toBe(true);
    return browser;
  };

  it("counts wrong, used and backup codes per account, not the right one", async () => {
    const browser = await challenge(30);
    expect(browser.cookies.has(DEVICE)).toBe(false);
    setCounter(key, 9);
    const right = totp(step());
    expect((await browser.code(right)).status).toBe(200);
    expect(browser.cookies.has(DEVICE)).toBe(true);
    expect(counter(key)).toBeCloseTo(9, 0);

    const next = await challenge(31);
    setCounter(key, 9);
    expect((await next.code(right)).status).toBe(401);
    expect((await next.code(wrongCode())).status).toBe(401);
    const backup = (code: string) =>
      next.post("/api/auth/two-factor/verify-backup-code", { code });
    expect((await backup("wrong")).status).toBe(401);
    expect(counter(key)).toBeCloseTo(6, 0);

    setCounter(key, 0);
    await expectRefused(await backup(backupCode), 90);
    // The refusal has not used the code up.
    setCounter(key, 1);
    expect((await backup(backupCode)).status).toBe(200);
  });

  it("stays within the limit for codes at the same time", async () => {
    const browsers = await Promise.all([32, 33, 34, 35, 36].map(challenge));
    setCounter(key, 2);
    const answers = await Promise.all(
      browsers.map((browser) => browser.code(wrongCode())),
    );
    expect(statuses(answers).sort()).toEqual([401, 401, 429, 429, 429]);
    // Another account is not affected.
    const other = new Browser(ip(37));
    await other.signIn(mailOf("factor1"));
    expect((await other.code(wrongCode())).status).toBe(401);
  });
});

describe("a new password by mail", () => {
  const email = mailOf("forgot");

  it("is mailed five times an hour, and lets a locked out person in again", async () => {
    const browser = new Browser(ip(40));
    const ask = () =>
      browser.post("/api/auth/request-password-reset", { email });
    const answers: Response[] = [];
    for (let n = 0; n < 6; n++) answers.push(await ask());
    expect(statuses(answers)).toEqual([200, 200, 200, 200, 200, 429]);
    await expectRefused(answers[5]!, 720);
    const mails = await waitFor(
      () => mailsTo(email),
      ({ length }) => length >= 5,
      30_000,
      500,
    );
    expect(mails).toHaveLength(5);

    setCounter(accountKey(email), 0);
    expect((await browser.signIn(email)).status).toBe(429);
    const { Text } = (await (
      await fetch(`${mailpitUrl}/api/v1/message/${mails[0]}`)
    ).json()) as { Text: string };
    const token = /\/reset-password\/([^?\s]+)/.exec(Text)![1]!;
    const reset = await browser.post("/api/auth/reset-password", {
      newPassword: nextPassword,
      token,
    });
    expect(reset.status).toBe(200);
    expect((await browser.signIn(email, nextPassword)).status).toBe(200);
    expect((await new Browser(ip(41)).signIn(email, nextPassword)).status).toBe(
      429,
    );
  });

  it("counts links that do not work per address, for invitations as well", async () => {
    const token = randomBytes(32).toString("base64url");
    const browser = new Browser(ip(42));
    const reset = () =>
      browser.post("/api/auth/reset-password", {
        newPassword: nextPassword,
        token,
      });
    const accept = (entered = nextPassword) =>
      browser.post("/einladung/annehmen", { token, password: entered });
    setCounter(`link-address:${ip(42)}`, 2);
    const weak = await accept("short");
    expect(await weak.json()).toEqual({ error: "weak_password" });
    expect((await accept()).status).toBe(400);
    expect((await reset()).status).toBe(400);
    await expectRefused(await accept(), 9);
    await expectRefused(await reset(), 9);
  });
});

describe("the invitations of a workspace", () => {
  const page = (workspace: string) => `/workspaces/${workspace}/mitglieder`;
  const key = (workspace: string) => `invitation-mails:${workspace}`;
  let action: string;
  const invite = (who: Manager, workspace: string, name: string) =>
    invoke(page(workspace), cookies[who], action, [
      ["workspaceId", workspace],
      ["email", mailOf(name)],
      ["name", "Test"],
      [
        "roleId",
        sql(
          "SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = 'guest'",
        ),
      ],
    ]);
  const invited = (name: string) =>
    sql(`SELECT count(*) FROM app.invitation WHERE email = '${mailOf(name)}'`);

  beforeAll(async () => {
    action = await actionId(page(ws.w1), cookies.chief, "addMemberAction");
  });

  it("count together for all who may invite, and for nobody else", async () => {
    setCounter(key(ws.w1), 2);
    for (const who of ["member", "foreign"] as const) {
      await invite(who, ws.w1, "refused");
      expect(counter(key(ws.w1)), who).toBe(2);
    }
    expect(await invite("chief", ws.w1, "guest1")).toContain("Einladung an");
    // Sending it again is a mail as well.
    expect(await invite("deputy", ws.w1, "guest1")).toContain(
      "frühere Einladung",
    );
    expect(counter(key(ws.w1))).toBeLessThan(1);
    for (const who of ["chief", "deputy"] as const) {
      setCounter(key(ws.w1), 0);
      const html = await invite(who, ws.w1, "guest2");
      expect(html, who).toContain("sehr viele Einladungen verschickt");
      expect(html, who).toContain("Bitte warte eine Minute");
    }
    expect(invited("guest1")).toBe("1");
    expect(invited("guest2")).toBe("0");
    expect(invited("refused")).toBe("0");
    // The other workspace has its own.
    expect(await invite("foreign", ws.w2, "guest2")).toContain("Einladung an");
    expect(invited("guest2")).toBe("1");
    for (const name of ["guest1", "guest2"]) {
      await waitFor(
        () => mailsTo(mailOf(name)),
        (m) => m.length > 0,
        30_000,
      );
    }
  });
});

it("tells the log that a limit was reached, without address or account", () => {
  const lines = compose(["logs", "--no-color", "app"])
    .split("\n")
    .filter((line) => line.includes("attempt limit reached"));
  for (const limit of [
    "sign-in-account",
    "sign-in-device",
    "sign-in-address",
    "second-factor",
    "reset-recipient",
    "link-address",
    "invitation-mails",
  ]) {
    expect(lines.join("\n"), limit).toContain(`"limit":"${limit}"`);
  }
  const all = lines.join("\n");
  for (const plain of [run, network, "no-trusted-ip", password]) {
    expect(all.includes(plain)).toBe(false);
  }
  for (const id of Object.values(ids)) expect(all.includes(id)).toBe(false);
});

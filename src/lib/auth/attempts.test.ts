import { hashPassword, symmetricDecrypt } from "better-auth/crypto";
import { memoryAdapter } from "better-auth/adapters/memory";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Counter } from "@/lib/rate-limit/counting";

const ORIGIN = "http://qatlas-one.test";
const SECRET = "s".repeat(40);
const KEEPS = "correct horse battery";
const NEXT = "another horse battery";

/** What is left of each counter. Nothing fills up during a test. */
const left = new Map<string, number>();
/** Whether failures make the sign-in ask for a proof against bots. The other limits are looked at without it. */
let asksForProof = false;
const consumeLimits = vi.fn(async (counters: Counter[]) => {
  if (!asksForProof && counters[0]!.key.startsWith("sign-in-proof-")) {
    return { allowed: true, available: counters.map(() => 1) };
  }
  const levels = counters.map(({ key, capacity }) => left.get(key) ?? capacity);
  const allowed = counters.every(({ cost }, index) => levels[index]! >= cost);
  if (allowed) {
    counters.forEach(({ key, capacity, cost }, index) =>
      left.set(key, Math.min(capacity, levels[index]! - cost)),
    );
  }
  return { allowed, available: levels };
});
vi.mock("@/lib/rate-limit/counting", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit/counting")>()),
  consumeLimits,
}));
const query = vi.fn();
vi.mock("@/lib/db", () => ({ getPool: vi.fn(), query }));
/** Of the sign-in at the address of an app, as the database tells it. */
const alwaysAsks = new Set<string>();
const usedProofs = new Set<unknown>();
/** What the database is asked for besides, by the start of the statement. */
async function answerProtection(text: string, [value]: unknown[] = []) {
  if (text.startsWith("SELECT app.sign_in_protection(")) {
    const always = alwaysAsks.has(value as string);
    return { rows: [{ found: { always, turnstile: null } }] };
  }
  if (text.startsWith("INSERT INTO bot_challenge_use")) {
    const isFirst = !usedProofs.has(value);
    usedProofs.add(value);
    return { rowCount: isFirst ? 1 : 0, rows: [] };
  }
  return { rowCount: 0, rows: [] };
}
const recordSignIn = vi.fn();
const passwordOf = (accountId: string) =>
  tables.auth_account!.find((row) => row.user_id === accountId)!
    .password as string;
/** Lets something else happen before the password is looked at again. */
let meanwhile: (() => void) | undefined;
const holdsPassword = vi.fn(
  async (accountId: string, password: string | null) => {
    meanwhile?.();
    return passwordOf(accountId) === password;
  },
);
vi.mock("./account-state", () => ({
  isAccountOpen: async () => true,
  readPassword: async (accountId: string) => passwordOf(accountId),
  holdsPassword,
  recordSignIn,
}));
const log = vi.fn();
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));

vi.mock("@/lib/apps/sign-in", () => ({
  readAppSignIn: async (address: string) =>
    address === "lager" ? { name: "Lager", icon: null, color: null } : null,
}));

const usedSteps = new Set<number>();
vi.mock("./totp-replay", async (original) => ({
  ...(await original<typeof import("./totp-replay")>()),
  readEncryptedTotpSecret: async () => tables.auth_two_factor![0]?.secret,
  claimTotpStep: async (_: string, step: number) =>
    !usedSteps.has(step) && usedSteps.add(step).size > 0,
}));

vi.stubEnv("PUBLIC_URL", ORIGIN);
vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
const { createAuth } = await import("./server");
const { addressCounterKeys } = await import("./attempts");
const { confirmTotpCode } = await import("./confirm-code");
const { issueSignInChallenge } = await import("./sign-in-protection");
const { solveBotChallenge } = await import("@/lib/bot-protection/solve");

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
let tables: Tables;
let auth: ReturnType<typeof createAuth>;
const mails: { to: string; text: string }[] = [];

const people = {
  anna: "anna@example.org",
  ben: "ben@example.org",
  /** Only for the log, which tells a limit once for all tests. */
  cara: "cara@example.org",
};

beforeEach(async () => {
  left.clear();
  log.mockClear();
  consumeLimits.mockClear();
  query.mockReset().mockImplementation(answerProtection);
  asksForProof = false;
  alwaysAsks.clear();
  usedProofs.clear();
  mails.length = 0;
  meanwhile = undefined;
  const password = await hashPassword(KEEPS);
  const now = new Date();
  const stamps = { created_at: now, updated_at: now };
  tables = {
    auth_user: Object.entries(people).map(([id, email]) => ({
      id,
      name: id,
      email,
      email_verified: true,
      two_factor_enabled: false,
      ...stamps,
    })),
    auth_account: Object.keys(people).map((id) => ({
      id: `account-${id}`,
      account_id: id,
      provider_id: "credential",
      user_id: id,
      password,
      ...stamps,
    })),
    auth_session: [],
    auth_verification: [],
    auth_two_factor: [],
  };
  auth = createAuth({
    database: memoryAdapter(tables) as never,
    sendMail: async (mail) => void mails.push(mail),
  });
});

class Browser {
  private cookies = new Map<string, string>();
  constructor(private address?: string) {}

  get device() {
    return this.cookies.get("qatlas-one.known_device");
  }
  set device(value: string | undefined) {
    this.cookies.set("qatlas-one.known_device", value!);
  }

  async post(path: string, body: Row): Promise<Response> {
    const headers = new Headers({
      "Content-Type": "application/json",
      Origin: ORIGIN,
    });
    if (this.address) headers.set("X-Forwarded-For", this.address);
    if (this.cookies.size > 0) {
      headers.set(
        "Cookie",
        [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      );
    }
    const response = await auth.handler(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      if (/max-age=0/i.test(cookie)) this.cookies.delete(name!);
      else this.cookies.set(name!, value!);
    }
    return response;
  }

  get headers() {
    const cookie = [...this.cookies].map((pair) => pair.join("=")).join("; ");
    return new Headers({ cookie });
  }

  signIn(email: string, password = KEEPS, more: Row = {}) {
    return this.post("/sign-in/email", { email, password, ...more });
  }
}

const statuses = (answers: Response[]) => answers.map(({ status }) => status);
/** Uses up what others may guess at the account. */
const attack = (email: string) => left.set(addressCounterKeys(email)[0]!, 0);

describe("the sign-in", () => {
  it("lets a whole office in behind one address and counts nothing of it", async () => {
    for (let n = 0; n < 12; n++) {
      const answer = await new Browser("203.0.113.1").signIn(people.anna);
      expect(answer.status).toBe(200);
    }
    expect([...left.values()]).toEqual([10, 100]);
  });

  it("stops after ten failures, also at the same time, and says how long", async () => {
    const answers = await Promise.all(
      Array.from({ length: 15 }, (_, n) =>
        new Browser(`203.0.113.${n}`).signIn(people.anna, "wrong"),
      ),
    );
    expect(statuses(answers).filter((status) => status === 401)).toHaveLength(
      10,
    );
    const refused = answers.find(({ status }) => status === 429)!;
    expect(refused.headers.get("retry-after")).toBe("90");
    expect(await refused.json()).toMatchObject({ retryAfter: 90 });
    expect((await new Browser().signIn(people.anna)).status).toBe(429);
    expect((await new Browser().signIn(people.ben)).status).toBe(200);
  });

  it("limits an address, and all without a trustworthy one together", async () => {
    for (const [address, capacity] of [
      ["203.0.113.1", 100],
      [undefined, 1000],
      ["203.0.113.1, 203.0.113.2", 1000],
    ] as const) {
      left.clear();
      await new Browser(address).signIn(people.anna, "wrong");
      expect([...left.values()]).toEqual([9, capacity - 1]);
    }
    left.set("sign-in-address:no-trusted-ip", 0);
    expect((await new Browser().signIn(people.ben)).status).toBe(429);
  });

  it("answers for an unknown address like for a known one", async () => {
    const told = async (email: string) => {
      const answer = await new Browser("203.0.113.1").signIn(email, "wrong");
      return [answer.status, await answer.text(), [...answer.headers]];
    };
    expect(await told("nobody@example.org")).toEqual(await told(people.anna));
    for (const email of ["nobody@example.org", people.anna]) attack(email);
    expect(await told("nobody@example.org")).toEqual(await told(people.anna));
  });

  it("gives an attempt back that the app could not check, and lets none pass uncounted", async () => {
    vi.spyOn(tables.auth_user!, "filter").mockImplementation(() => {
      throw new Error("gone");
    });
    expect((await new Browser().signIn(people.anna)).status).toBe(500);
    expect([...left.values()]).toEqual([10, 1000]);
    vi.restoreAllMocks();
    consumeLimits.mockRejectedValueOnce(new Error("gone"));
    expect((await new Browser().signIn(people.anna)).status).toBe(500);
  });

  it("tells the log once that a limit is reached, without the address", async () => {
    attack(people.cara);
    for (let n = 0; n < 3; n++) {
      await new Browser("203.0.113.9").signIn(people.cara, "wrong");
    }
    const lines = log.mock.calls.filter(
      ([, message]) => message === "attempt limit reached",
    );
    expect(lines).toEqual([
      [
        "warn",
        "attempt limit reached",
        {
          limit: "sign-in-account",
          id: expect.stringMatching(/^[0-9a-f]{12}$/),
        },
      ],
    ]);
  });
});

describe("the proof that no bot is at work", () => {
  beforeEach(() => {
    asksForProof = true;
  });
  const solve = async (app: string | null = null) => {
    const challenge = await issueSignInChallenge(app, {
      withoutTurnstile: false,
    });
    if (challenge.kind !== "altcha") throw new Error(challenge.kind);
    expect(challenge.waitMs).toBe(0);
    return { botProof: (await solveBotChallenge(challenge))! };
  };
  const told = async (answer: Response) => {
    const { code } = (await answer.json()) as { code?: string };
    return [answer.status, code];
  };
  const WRONG = [401, "INVALID_EMAIL_OR_PASSWORD"];
  const ASKED = [403, "BOT_PROOF_REQUIRED"];
  /** Each from another address on the internet. */
  let host = 0;
  const somewhere = () => new Browser(`203.0.113.${++host}`);

  it("is asked for after three failures, before the password is looked at", async () => {
    for (let n = 0; n < 3; n++) {
      expect(
        await told(await somewhere().signIn(people.anna, "wrong")),
      ).toEqual(WRONG);
    }
    const before = new Map(left);
    expect(await told(await somewhere().signIn(people.anna))).toEqual(ASKED);
    // That is no failure.
    expect(left.get(addressCounterKeys(people.anna)[0]!)).toBe(
      before.get(addressCounterKeys(people.anna)[0]!),
    );
    expect(tables.auth_session).toEqual([]);
    // Of others nobody asks.
    expect((await somewhere().signIn(people.ben)).status).toBe(200);
    const proof = await solve();
    expect((await somewhere().signIn(people.anna, KEEPS, proof)).status).toBe(
      200,
    );
  });

  it("is asked for per address on the internet as well", async () => {
    const browser = new Browser("198.51.100.1");
    for (const name of ["a", "b", "c"]) {
      await browser.signIn(`${name}@example.org`, "wrong");
    }
    expect(await told(await browser.signIn(people.anna))).toEqual(ASKED);
    expect((await somewhere().signIn(people.anna)).status).toBe(200);
  });

  it("counts once, for its sign-in alone, and is used up by a wrong password", async () => {
    left.set("sign-in-proof-address:198.51.100.2", 0);
    const browser = new Browser("198.51.100.2");
    const proof = await solve();
    expect(
      await told(await browser.signIn(people.anna, "wrong", proof)),
    ).toEqual(WRONG);
    expect(await told(await browser.signIn(people.anna, KEEPS, proof))).toEqual(
      ASKED,
    );
    for (const other of [
      await solve("lager"),
      ...[{ botProof: "x" }, { botProof: 1 }, { botProof: "{".repeat(9_999) }],
      { ...(await solve()), app: "lager" },
    ]) {
      expect(
        await told(await browser.signIn(people.anna, KEEPS, other)),
      ).toEqual(ASKED);
    }
    const own = { ...(await solve("lager")), app: "Lager" };
    expect((await browser.signIn(people.anna, KEEPS, own)).status).toBe(200);
  });

  it("is always asked for where an app wants it, and nowhere else", async () => {
    alwaysAsks.add("lager");
    const at = (app: unknown, more = {}) =>
      somewhere().signIn(people.anna, KEEPS, { app, ...more });
    expect(await told(await at("lager"))).toEqual(ASKED);
    expect((await at("lager", await solve("lager"))).status).toBe(200);
    for (const app of ["gibt-es-nicht", "//x", 1, undefined]) {
      expect((await at(app)).status, String(app)).toBe(200);
    }
    // No attempt was left taken.
    expect(left.get(addressCounterKeys(people.anna)[2]!)).toBe(3);
  });

  it("is asked for of a known device only after its own failures", async () => {
    const browser = somewhere();
    await browser.signIn(people.anna);
    left.set(addressCounterKeys(people.anna)[2]!, 0);
    expect(await told(await somewhere().signIn(people.anna))).toEqual(ASKED);
    for (let n = 0; n < 3; n++) await browser.signIn(people.anna, "wrong");
    expect(await told(await browser.signIn(people.anna))).toEqual(ASKED);
  });

  it("tells nothing of whether there is an account", async () => {
    alwaysAsks.add("lager");
    const nobody = "nobody@example.org";
    const proofs = {
      [people.anna]: [await solve("lager"), await solve()],
      [nobody]: [await solve("lager"), await solve()],
    };
    const seen = async (email: string) => {
      query.mockClear();
      consumeLimits.mockClear();
      const [atApp, own] = proofs[email]!;
      const answers = [];
      for (const more of [
        ...[{}, {}, {}, {}, own!],
        ...[{ app: "lager" }, { app: "lager", ...atApp }],
      ]) {
        const answer = await somewhere().signIn(email, "wrong", more);
        answers.push([answer.status, await answer.text(), [...answer.headers]]);
      }
      const statements = query.mock.calls.map(([text]) => text);
      const counters = consumeLimits.mock.calls.map(([taken]) =>
        taken.map(({ key, cost }) => [key.split(":")[0], cost]),
      );
      return { answers, statements, counters };
    };
    const known = await seen(people.anna);
    expect(known.answers.map(([status]) => status)).toEqual([
      401, 401, 401, 403, 401, 403, 401,
    ]);
    expect(await seen(nobody)).toEqual(known);
  });

  it("is no limit in the log", async () => {
    // Told once per address, so of one that no other test asks for.
    left.set(addressCounterKeys("dora@example.org")[2]!, 0);
    await somewhere().signIn("dora@example.org");
    expect(log.mock.calls).toEqual([
      [
        ...["warn", "bot proof asked for"],
        { limit: "sign-in-proof-account", id: expect.any(String) },
      ],
    ]);
  });
});

describe("a known device", () => {
  it("gets in while others guess, but never without the password", async () => {
    const browser = new Browser("203.0.113.1");
    expect((await browser.signIn(people.anna)).status).toBe(200);
    expect(browser.device).not.toContain("anna");
    attack(people.anna);
    left.set("sign-in-address:203.0.113.1", 0);
    expect((await new Browser("203.0.113.8").signIn(people.anna)).status).toBe(
      429,
    );
    expect((await browser.signIn(people.anna)).status).toBe(200);

    const stolen = new Browser("203.0.113.9");
    stolen.device = browser.device;
    for (let n = 0; n < 10; n++) {
      expect((await stolen.signIn(people.anna, "wrong")).status).toBe(401);
    }
    expect((await stolen.signIn(people.anna, "wrong")).status).toBe(429);
  });

  it("is none for another account and none with a forged cookie", async () => {
    const browser = new Browser();
    await browser.signIn(people.anna);
    attack(people.ben);
    expect((await browser.signIn(people.ben)).status).toBe(429);
    attack(people.anna);
    const forged = new Browser();
    const [value, signature] = decodeURIComponent(browser.device!).split(
      /\.(?=[^.]*$)/,
    );
    const wrong = `${signature!.startsWith("A") ? "B" : "A"}${signature!.slice(1)}`;
    forged.device = encodeURIComponent(`${value}.${wrong}`);
    expect((await forged.signIn(people.anna)).status).toBe(429);
  });

  it("is known for several accounts", async () => {
    const browser = new Browser();
    for (const email of Object.values(people)) await browser.signIn(email);
    for (const email of Object.values(people)) attack(email);
    for (const email of Object.values(people)) {
      expect((await browser.signIn(email)).status).toBe(200);
    }
  });

  it("comes with a new password too, and starts afresh", async () => {
    const browser = new Browser();
    await browser.signIn(people.anna);
    for (let n = 0; n < 10; n++) await browser.signIn(people.anna, "wrong");
    attack(people.anna);
    expect((await browser.signIn(people.anna)).status).toBe(429);

    await browser.post("/request-password-reset", { email: people.anna });
    await vi.waitFor(() => expect(mails).toHaveLength(1));
    const token = /reset-password\/([^?]+)/.exec(mails[0]!.text)![1]!;
    const set = (value: string) =>
      browser.post("/reset-password", { newPassword: NEXT, token: value });
    expect((await set("wrong")).status).toBe(400);
    expect(left.get("link-address:no-trusted-ip")).toBe(999);
    expect((await set(token)).status).toBe(200);
    expect(left.get("link-address:no-trusted-ip")).toBe(999);
    expect((await browser.signIn(people.anna, NEXT)).status).toBe(200);
  });
});

describe("the second factor", () => {
  let backupCodes: string[];
  const code = async () => {
    const data = tables.auth_two_factor![0]!.secret as string;
    const secret = await symmetricDecrypt({ key: SECRET, data });
    return (await auth.api.generateTOTP({ body: { secret } })).code;
  };
  const verify = (browser: Browser, value: string) =>
    browser.post("/two-factor/verify-totp", { code: value });

  beforeEach(async () => {
    const browser = new Browser();
    await browser.signIn(people.anna);
    const answer = await browser.post("/two-factor/enable", {
      password: KEEPS,
    });
    ({ backupCodes } = (await answer.json()) as { backupCodes: string[] });
    usedSteps.clear();
    expect((await verify(browser, await code())).status).toBe(200);
    usedSteps.clear();
    left.clear();
  });

  it("makes a device known only once it is done", async () => {
    const browser = new Browser();
    const answer = await browser.signIn(people.anna);
    expect(await answer.json()).toMatchObject({ twoFactorRedirect: true });
    expect(browser.device).toBeUndefined();
    expect([...left.values()]).toEqual([10, 1000]);
    expect((await verify(browser, await code())).status).toBe(200);
    expect(browser.device).toBeDefined();
    expect(left.get("second-factor:anna")).toBe(10);
  });

  it("is no way in once the password has changed", async () => {
    const isIn = (answer: Response) =>
      /session_token=[^;]/.test(answer.headers.getSetCookie().join());
    const right = passwordOf("anna");
    const change = () => (tables.auth_account![0]!.password = "changed");
    // Between the password and the wait for the code.
    holdsPassword.mockResolvedValueOnce(true);
    meanwhile = change;
    query.mockClear();
    const refused = await new Browser().signIn(people.anna);
    expect(refused.status).toBe(401);
    expect(isIn(refused)).toBe(false);
    expect(query.mock.calls).toEqual([
      [
        "DELETE FROM auth_verification WHERE id = $1",
        [tables.auth_verification!.at(-1)!.id],
      ],
    ]);

    // While the code is checked.
    meanwhile = undefined;
    tables.auth_account![0]!.password = right;
    const browser = new Browser();
    await browser.signIn(people.anna);
    meanwhile = change;
    const answer = await verify(browser, await code());
    expect(answer.status).toBe(401);
    expect(isIn(answer)).toBe(false);
    expect(query).toHaveBeenLastCalledWith(
      "DELETE FROM auth_session WHERE id = $1",
      [tables.auth_session!.at(-1)!.id],
    );
  });

  it("counts wrong, used and backup codes alike, and says how long to wait", async () => {
    const browser = new Browser();
    await browser.signIn(people.anna);
    const right = await code();
    expect((await verify(browser, right)).status).toBe(200);

    const next = new Browser();
    await next.signIn(people.anna);
    const backup = (value: string) =>
      next.post("/two-factor/verify-backup-code", { code: value });
    expect((await verify(next, right)).status).toBe(401);
    expect((await verify(next, "000000")).status).toBe(401);
    expect((await backup("wrong")).status).toBe(401);
    expect(left.get("second-factor:anna")).toBe(7);
    left.set("second-factor:anna", 0);
    const refused = await backup(backupCodes[0]!);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ retryAfter: 90 });
    left.set("second-factor:anna", 1);
    expect((await backup(backupCodes[0]!)).status).toBe(200);
  });

  it("confirms an operation of whoever is signed in like a sign-in", async () => {
    const browser = new Browser();
    await browser.signIn(people.anna);
    const right = await code();
    expect((await verify(browser, right)).status).toBe(200);
    const confirm = (value: string, who = browser) =>
      confirmTotpCode(who.headers, value, auth);

    // The code of the sign-in itself does not count twice.
    expect(await confirm(right)).toEqual({ status: "wrong_code" });
    expect(await confirm("000000")).toEqual({ status: "wrong_code" });
    expect(left.get("second-factor:anna")).toBe(8);

    usedSteps.clear();
    expect(await confirm(right)).toEqual({ status: "confirmed" });
    expect(await confirm(right)).toEqual({ status: "wrong_code" });
    expect(left.get("second-factor:anna")).toBe(7);

    left.set("second-factor:anna", 0);
    usedSteps.clear();
    expect(await confirm(right)).toEqual({
      status: "too_many_attempts",
      retryAfter: 90,
    });
    left.clear();
    expect(await confirm(right, new Browser())).toEqual({
      status: "wrong_code",
    });
  });

  it("counts per account, however many sign-ins are under way", async () => {
    const browsers = await Promise.all(
      Array.from({ length: 4 }, async (_, n) => {
        const browser = new Browser(`203.0.113.${n}`);
        await browser.signIn(people.anna);
        return browser;
      }),
    );
    left.set("second-factor:anna", 2);
    const answers = await Promise.all(
      browsers.map((browser) => verify(browser, "000000")),
    );
    expect(statuses(answers).sort()).toEqual([401, 401, 429, 429]);
  });
});

it("counts wrong passwords of whoever is signed in", async () => {
  const browser = new Browser();
  await browser.signIn(people.anna);
  left.set("password-account:anna", 1);
  const enable = (password: string) =>
    browser.post("/two-factor/enable", { password });
  expect((await enable("wrong")).status).toBe(400);
  expect((await enable(KEEPS)).status).toBe(429);
  left.clear();
  expect((await enable(KEEPS)).status).toBe(200);
  expect(left.get("password-account:anna")).toBe(10);
});

it("counts a password whatever else the request holds", async () => {
  const browser = new Browser();
  await browser.signIn(people.anna);
  for (const [path, body] of [
    ["/two-factor/enable", { password: "wrong", currentPassword: 1 }],
    [
      "/change-password",
      { currentPassword: "wrong", newPassword: NEXT, password: 1 },
    ],
  ] as const) {
    left.clear();
    expect((await browser.post(path, body)).status).toBe(400);
    expect(left.get("password-account:anna")).toBe(9);
  }
});

describe("a changed password", () => {
  const change = (browser: Browser, currentPassword: string, more: Row = {}) =>
    browser.post("/change-password", {
      currentPassword,
      newPassword: NEXT,
      ...more,
    });
  /** Of all accounts, what the database is told about their tokens. */
  const toldAboutTokens = () =>
    tables.auth_account!.map((row) => row.revoke_tokens);

  it("tells the database which session stays and which password it replaces", async () => {
    const browser = new Browser();
    await browser.signIn(people.anna);
    const former = passwordOf("anna");
    expect((await change(browser, "wrong")).status).toBe(400);
    expect(tables.auth_account![0]!.former_password).toBeUndefined();

    expect((await change(browser, KEEPS)).status).toBe(200);
    expect(tables.auth_account![0]).toMatchObject({
      changed_in: tables.auth_session![0]!.id,
      former_password: former,
    });
    expect((await new Browser().signIn(people.anna, NEXT)).status).toBe(200);
  });

  it("tells it to revoke the tokens of the account, and only if the person wants that", async () => {
    const browser = new Browser();
    await browser.signIn(people.anna);
    for (const more of [{}, { revokeTokens: false }, { revokeTokens: "on" }]) {
      expect((await change(browser, KEEPS, more)).status).toBe(200);
      expect(toldAboutTokens()).toEqual([undefined, undefined, undefined]);
      tables.auth_account![0]!.password = passwordOf("ben");
    }
    const revoke = { revokeTokens: true };
    expect((await change(browser, "wrong", revoke)).status).toBe(400);
    expect(toldAboutTokens()).toEqual([undefined, undefined, undefined]);
    expect((await change(browser, KEEPS, revoke)).status).toBe(200);
    expect(toldAboutTokens()).toEqual([true, undefined, undefined]);
  });

  it("does the same with the link of a mail", async () => {
    const browser = new Browser();
    const reset = async (more: Row) => {
      mails.length = 0;
      await browser.post("/request-password-reset", { email: people.anna });
      await vi.waitFor(() => expect(mails).toHaveLength(1));
      const [, token] = /\/reset-password\/([^?]+)/.exec(mails[0]!.text)!;
      return browser.post("/reset-password", {
        token,
        newPassword: NEXT,
        ...more,
      });
    };
    expect((await reset({})).status).toBe(200);
    expect(toldAboutTokens()).toEqual([undefined, undefined, undefined]);
    const revoke = { revokeTokens: true };
    expect((await reset({ ...revoke, token: "unknown" })).status).toBe(400);
    expect(toldAboutTokens()).toEqual([undefined, undefined, undefined]);
    expect((await reset(revoke)).status).toBe(200);
    expect(toldAboutTokens()).toEqual([true, undefined, undefined]);
  });

  it("leaves no session to a sign-in with the former one", async () => {
    meanwhile = () => (tables.auth_account![0]!.password = "changed");
    const answer = await new Browser().signIn(people.anna);
    expect(answer.status).toBe(401);
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(query.mock.calls).toEqual([
      ["DELETE FROM auth_session WHERE id = $1", [tables.auth_session![0]!.id]],
    ]);
  });

  it("needs a session, a token is none", async () => {
    const answer = await auth.handler(
      new Request(`${ORIGIN}/api/auth/change-password`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ORIGIN,
          Authorization: `Bearer bkt_${"a".repeat(43)}`,
        },
        body: JSON.stringify({ currentPassword: KEEPS, newPassword: NEXT }),
      }),
    );
    expect(answer.status).toBe(401);
  });
});

describe("the mail for a new password", () => {
  const ask = (email: string, browser = new Browser("203.0.113.1")) =>
    browser.post("/request-password-reset", {
      email,
      redirectTo: "https://elsewhere.test/",
    });

  it("goes out five times an hour, and the answer never tells whether it does", async () => {
    const told = async (email: string) => {
      const answers = [];
      for (let n = 0; n < 6; n++) {
        const answer = await ask(email);
        answers.push([answer.status, await answer.text(), [...answer.headers]]);
      }
      return answers;
    };
    const known = await told(people.anna);
    expect(known.map(([status]) => status)).toEqual([
      200, 200, 200, 200, 200, 429,
    ]);
    expect(await told("nobody@example.org")).toEqual(known);
    await vi.waitFor(() => expect(mails).toHaveLength(5));
    expect(mails.every(({ to }) => to === people.anna)).toBe(true);
    expect(mails[0]!.text).not.toContain("elsewhere");
    expect(left.get("reset-address:203.0.113.1")).toBe(90);
  });

  it("leads back to the app it was asked for at, and says no word that somebody made up", async () => {
    const answers = [];
    for (const [redirectTo, callback] of [
      [`${ORIGIN}/passwort-neu?app=lager`, "/passwort-neu?app=lager"],
      // Only the name of the app counts, never where the address leads.
      ["https://elsewhere.test/x?app=Lager", "/passwort-neu?app=lager"],
      [`${ORIGIN}/passwort-neu?app=ruf-0190-an`, "/passwort-neu"],
      [`${ORIGIN}/passwort-neu?app=%2F%2Felsewhere.test`, "/passwort-neu"],
      ["//elsewhere.test?app=lager", "/passwort-neu"],
    ] as const) {
      mails.length = 0;
      const answer = await new Browser("203.0.113.9").post(
        "/request-password-reset",
        { email: people.anna, redirectTo },
      );
      answers.push([answer.status, await answer.text()]);
      await vi.waitFor(() => expect(mails).toHaveLength(1));
      const link = new URL(/http\S+/.exec(mails[0]!.text)![0]);
      expect(link.origin).toBe(ORIGIN);
      expect(link.searchParams.get("callbackURL"), redirectTo).toBe(
        ORIGIN + callback,
      );
      const opened = await auth.handler(new Request(link));
      const page = new URL(opened.headers.get("location")!);
      expect(page.origin + page.pathname).toBe(`${ORIGIN}/passwort-neu`);
      expect(page.searchParams.get("app")).toBe(
        callback.endsWith("lager") ? "lager" : null,
      );
      expect(page.searchParams.get("token")).toBeTruthy();
    }
    expect(new Set(answers.map(String)).size).toBe(1);
  });

  it("is refused for what is no address, and not counted for the app itself", async () => {
    expect((await ask("nobody")).status).toBe(400);
    await auth.api.requestPasswordReset({ body: { email: people.anna } });
    expect(consumeLimits).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mails).toHaveLength(1));
  });
});

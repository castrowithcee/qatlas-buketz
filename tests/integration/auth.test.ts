import { createHash, createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountLimitKey } from "@/lib/auth/account-limit";
import { baseUrl, compose, psql, waitFor } from "./stack";

// Needs a stack without instance admin whose PUBLIC_URL equals BUKETZ_TEST_URL, and Mailpit
// as its SMTP server (BUKETZ_MAILPIT_URL, default the local Traefik route).
const mailpitUrl =
  process.env.BUKETZ_MAILPIT_URL ?? "http://mailpit.localhost:27000";
const origin = new URL(baseUrl).origin;
const foreignOrigin = "https://evil.example";
const SESSION_COOKIE = "buketz.session_token";

const run = randomBytes(4).toString("hex");
const email = `admin-${run}@buketz.test`;
const firstPassword = randomBytes(18).toString("base64url");
const secondPassword = randomBytes(18).toString("base64url");
// Everything that must never show up in a log line.
const secrets: string[] = [firstPassword, secondPassword];
const mailIds: string[] = [];
const invitees: string[] = [];
const inviteePassword = randomBytes(18).toString("base64url");
secrets.push(inviteePassword);

function inviteeAddress(label: string): string {
  const address = `${label}-${run}@buketz.test`;
  invitees.push(address);
  return address;
}

class Jar {
  private cookies = new Map<string, string>();

  store(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = line.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      const expired = attributes.some((a) => /^\s*max-age=0\s*$/i.test(a));
      if (expired || value === "") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
        secrets.push(decodeURIComponent(value).split(".")[0]!);
      }
    }
  }

  set(name: string, value: string): void {
    this.cookies.set(name, value);
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }

  header(): string {
    return [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; ");
  }

  copy(): Jar {
    const jar = new Jar();
    jar.cookies = new Map(this.cookies);
    return jar;
  }
}

async function request(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    jar?: Jar;
    origin?: string | null;
    /** Client address as a trusted proxy would pass it on. */
    ip?: string;
  } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.ip) headers["X-Forwarded-For"] = options.ip;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const sendOrigin = options.origin === undefined ? origin : options.origin;
  if (sendOrigin && options.method === "POST") headers.Origin = sendOrigin;
  const cookie = options.jar?.header();
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(new URL(path, baseUrl), {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: "manual",
  });
  options.jar?.store(response);
  return response;
}

function post(
  path: string,
  body: unknown,
  jar?: Jar,
  from?: string | null,
  ip?: string,
) {
  return request(path, { method: "POST", body, jar, origin: from, ip });
}

function signIn(password: string, jar = new Jar(), ip?: string) {
  return post(
    "/api/auth/sign-in/email",
    { email, password },
    jar,
    undefined,
    ip,
  );
}

async function sessionUser(jar: Jar): Promise<string | null> {
  const response = await request("/api/auth/get-session", { jar });
  const body = (await response.json()) as { user?: { email: string } } | null;
  return body?.user?.email ?? null;
}

function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of input.replace(/=+$/, "").toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  }
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((byte) => parseInt(byte, 2)));
}

/** RFC 6238 with the authenticator defaults (SHA-1, 6 digits, 30 s). */
function totp(secret: string, time = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30_000)));
  const mac = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  const value = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}

/** Waits for the count-th mail to an address and returns the newest one's text. */
async function latestMail(to: string, count: number): Promise<string> {
  type Search = { messages: { ID: string }[] };
  const search = await waitFor(
    async () => {
      const response = await fetch(
        `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
      );
      return (await response.json()) as Search;
    },
    (result) => result.messages.length >= count,
    30_000,
    500,
  );
  expect(search.messages.length).toBe(count);
  for (const message of search.messages) {
    if (!mailIds.includes(message.ID)) mailIds.push(message.ID);
  }
  // Newest first.
  const message = (await (
    await fetch(`${mailpitUrl}/api/v1/message/${search.messages[0]!.ID}`)
  ).json()) as { Text: string };
  return message.Text;
}

/** Waits for the count-th mail to the test address and returns its link. */
async function resetLink(count: number): Promise<string> {
  const text = await latestMail(email, count);
  const link = text.match(/https?:\/\/\S+\/reset-password\/\S+/)?.[0];
  expect(link).toBeDefined();
  const token = new URL(link!).pathname.split("/").pop()!;
  secrets.push(token);
  return link!;
}

/** Waits for the count-th invitation mail to an address and returns the token of its link. */
async function invitationToken(to: string, count: number): Promise<string> {
  const text = await latestMail(to, count);
  const link = text.match(/https?:\/\/\S+\/einladung\/\S+/)?.[0];
  expect(link).toBeDefined();
  expect(new URL(link!).origin).toBe(origin);
  const token = new URL(link!).pathname.split("/").pop()!;
  secrets.push(token);
  return token;
}

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

type ActionForm = [name: string, value: string][];

/**
 * The hidden fields of the invitation form on the admin page, i.e. the server action
 * reference that a browser without JavaScript submits.
 */
async function inviteForm(jar: Jar): Promise<ActionForm> {
  const response = await request("/admin", { jar });
  expect(response.status).toBe(200);
  const html = await response.text();
  const form = html
    .match(/<form[^>]*>[\s\S]*?<\/form>/g)
    ?.find((candidate) => candidate.includes('name="email"'));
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

/** Submits the invitation form like a browser without JavaScript. */
function invite(
  form: ActionForm,
  address: string,
  jar: Jar,
  from: string = origin,
): Promise<Response> {
  const body = new FormData();
  for (const [name, value] of form) body.append(name, value);
  body.append("email", address);
  body.append("name", "Test Person");
  const cookie = jar.header();
  return fetch(new URL("/admin", baseUrl), {
    method: "POST",
    headers: { Origin: from, ...(cookie ? { Cookie: cookie } : {}) },
    body,
    redirect: "manual",
  });
}

function accept(token: string, password: string, from: string | null = origin) {
  return post("/einladung/annehmen", { token, password }, undefined, from);
}

function openInvitations(address: string): string {
  return psql(
    "buketz_app",
    `SELECT count(*) FROM invitation WHERE email = '${address}' AND accepted_at IS NULL`,
  );
}

function accounts(address: string): string {
  return psql(
    "buketz_app",
    `SELECT count(*) FROM auth_user WHERE email = '${address}'`,
  );
}

function location(response: Response): URL {
  return new URL(response.headers.get("location")!, baseUrl);
}

/** Follows the mail link like a browser and returns the token handed to the page. */
async function tokenFromLink(link: string): Promise<string> {
  expect(new URL(link).origin).toBe(origin);
  const response = await request(new URL(link).pathname + new URL(link).search);
  expect(response.status).toBe(302);
  const target = location(response);
  expect(target.pathname).toBe("/passwort-neu");
  return target.searchParams.get("token")!;
}

function createAdmin(address: string): { ok: boolean; output: string } {
  try {
    const output = compose([
      "exec",
      "-T",
      "app",
      "node",
      "create-admin.js",
      "--email",
      address,
      "--name",
      "Test Admin",
    ]);
    return { ok: true, output };
  } catch (error) {
    return { ok: false, output: String((error as { stderr?: string }).stderr) };
  }
}

let totpSecret = "";
let adminJar = new Jar();

beforeAll(() => {
  expect(
    psql("buketz_app", "SELECT count(*) FROM instance_admin"),
    "the stack under test must not have an instance admin yet",
  ).toBe("0");
});

afterAll(async () => {
  for (const address of [email, ...invitees]) {
    psql("buketz_app", `DELETE FROM invitation WHERE email = '${address}'`);
    psql("postgres", `DELETE FROM app.auth_user WHERE email = '${address}'`);
  }
  // Lets the next run sign in right away instead of waiting for the windows to pass.
  psql("buketz_app", "DELETE FROM auth_rate_limit");
  if (mailIds.length > 0) {
    await fetch(`${mailpitUrl}/api/v1/messages`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ IDs: mailIds }),
    });
  }
});

describe("sign-in", () => {
  it("redirects pages and rejects APIs without a valid session", async () => {
    for (const path of ["/", "/admin", "/konto", "/konto/zwei-faktor"]) {
      const response = await request(path);
      expect(response.status, path).toBe(307);
      expect(location(response).pathname).toBe("/anmelden");
    }
    const api = await request("/api/projects");
    expect(api.status).toBe(401);
    expect(await api.json()).toEqual({ error: "unauthorized" });
    expect(api.headers.get("cache-control")).toContain("no-store");

    const forged = new Jar();
    forged.set(SESSION_COOKIE, "forged.value");
    expect((await request("/api/projects", { jar: forged })).status).toBe(401);

    for (const path of ["/anmelden", "/passwort-vergessen", "/passwort-neu"]) {
      expect((await request(path)).status, path).toBe(200);
    }
    const health = await waitFor(
      () => request("/api/health"),
      (response) => response.status === 200,
      60_000,
    );
    expect(health.status).toBe(200);
  });

  it("offers no self sign-up", async () => {
    const response = await post("/api/auth/sign-up/email", {
      email: `signup-${run}@buketz.test`,
      password: firstPassword,
      name: "Signup",
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(
      psql(
        "buketz_app",
        `SELECT count(*) FROM auth_user WHERE email = 'signup-${run}@buketz.test'`,
      ),
    ).toBe("0");
  });

  it("bootstraps the first instance admin, whose mail sets the password", async () => {
    const created = createAdmin(email);
    expect(created.ok, created.output).toBe(true);
    expect(
      psql(
        "buketz_app",
        `SELECT count(*) FROM instance_admin ia JOIN auth_user u ON u.id = ia.user_id
          WHERE u.email = '${email}' AND u.email_verified`,
      ),
    ).toBe("1");

    const token = await tokenFromLink(await resetLink(1));
    const reset = await post("/api/auth/reset-password", {
      newPassword: firstPassword,
      token,
    });
    expect(reset.status).toBe(200);

    const second = createAdmin(`second-${run}@buketz.test`);
    expect(second.ok).toBe(false);
    expect(second.output).toContain("bereits einen Instanz-Admin");
  });

  it("rejects auth writes from a foreign origin", async () => {
    const response = await post(
      "/api/auth/sign-in/email",
      { email, password: firstPassword },
      new Jar(),
      foreignOrigin,
    );
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it("signs in and out, ending the session on the server", async () => {
    const jar = new Jar();
    const response = await signIn(firstPassword, jar);
    expect(response.status).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .find((line) => line.startsWith(`${SESSION_COOKIE}=`));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);

    const home = await request("/", { jar });
    expect(home.status).toBe(200);
    expect(home.headers.get("cache-control")).toContain("no-store");
    expect(await (await request("/konto", { jar })).text()).toContain(email);
    expect((await request("/api/projects", { jar })).status).toBe(404);

    // Cookie present, origin foreign: the session survives.
    const csrf = await post("/api/auth/sign-out", {}, jar, foreignOrigin);
    expect(csrf.status).toBe(403);
    // Cookie present, origin missing.
    expect((await post("/api/auth/sign-out", {}, jar, null)).status).toBe(403);
    expect(await sessionUser(jar)).toBe(email);

    const before = jar.copy();
    const token = decodeURIComponent(before.get(SESSION_COOKIE)!).split(".")[0];
    expect((await post("/api/auth/sign-out", {}, jar)).status).toBe(200);
    expect(await sessionUser(before)).toBeNull();
    expect((await request("/", { jar: before })).status).toBe(307);
    expect(
      psql(
        "buketz_app",
        `SELECT count(*) FROM auth_session WHERE token = '${token}'`,
      ),
    ).toBe("0");
  });

  it("requires a confirmed TOTP for the administration and ends older sessions on enabling", async () => {
    const jar = new Jar();
    expect((await signIn(firstPassword, jar)).status).toBe(200);
    const other = new Jar();
    expect((await signIn(firstPassword, other)).status).toBe(200);

    const blocked = await request("/admin", { jar });
    expect(blocked.status).toBe(307);
    expect(location(blocked).pathname).toBe("/konto/zwei-faktor");
    expect((await request("/konto/zwei-faktor", { jar })).status).toBe(200);

    const enable = await post(
      "/api/auth/two-factor/enable",
      { password: firstPassword },
      jar,
    );
    expect(enable.status).toBe(200);
    const { totpURI } = (await enable.json()) as { totpURI: string };
    totpSecret = new URL(totpURI).searchParams.get("secret")!;
    secrets.push(totpSecret);
    // Set up but not confirmed yet.
    expect((await request("/admin", { jar })).status).toBe(307);

    // The code of the previous step, which leaves the current one to the next test. It expires when
    // the next step begins, so both requests have to fit into this one.
    const left = 30_000 - (Date.now() % 30_000);
    if (left < 10_000) {
      await new Promise((resolve) => setTimeout(resolve, left + 100));
    }
    const code = totp(totpSecret, Date.now() - 30_000);
    const verify = await post(
      "/api/auth/two-factor/verify-totp",
      { code },
      jar,
    );
    expect(verify.status).toBe(200);
    // The same code does not confirm anything a second time.
    const replayed = await post(
      "/api/auth/two-factor/verify-totp",
      { code },
      jar,
      undefined,
      // Better Auth allows three TOTP verifications per address within ten seconds.
      "198.51.100.10",
    );
    expect(replayed.status).toBe(401);
    const admin = await request("/admin", { jar });
    expect(admin.status).toBe(200);
    expect(await admin.text()).toContain("Administration");
    expect(await sessionUser(other)).toBeNull();

    const disable = await post(
      "/api/auth/two-factor/disable",
      { password: firstPassword },
      jar,
    );
    expect(disable.status).toBe(403);
    expect((await request("/admin", { jar })).status).toBe(200);
  });

  it("asks for the TOTP code after the password", async () => {
    const jar = new Jar();
    const response = await signIn(firstPassword, jar);
    expect(response.status).toBe(200);
    // Only the flag: the body would carry a session token if the check failed.
    expect((await response.json()).twoFactorRedirect).toBe(true);
    expect(jar.get(SESSION_COOKIE)).toBeUndefined();
    expect((await request("/", { jar })).status).toBe(307);

    const trusted = await post(
      "/api/auth/two-factor/verify-totp",
      { code: totp(totpSecret), trustDevice: true },
      jar,
    );
    expect(trusted.status).toBe(400);

    const verify = await post(
      "/api/auth/two-factor/verify-totp",
      { code: totp(totpSecret) },
      jar,
    );
    expect(verify.status).toBe(200);
    expect((await request("/admin", { jar })).status).toBe(200);
    adminJar = jar;
  });

  it("accepts a TOTP code once per account, also for concurrent requests", async () => {
    const lastUsedStep = () =>
      Number(
        psql(
          "buketz_app",
          `SELECT t.last_used_step FROM auth_two_factor t
             JOIN auth_user u ON u.id = t.user_id WHERE u.email = '${email}'`,
        ),
      );
    // Taken from the account and not from the clock, which may have moved on to the next step.
    const used = lastUsedStep();
    // From other addresses, so that the sign-ins stay out of the counter of the test address.
    const verify = (jar: Jar, step: number, ip: string) =>
      post(
        "/api/auth/two-factor/verify-totp",
        { code: totp(totpSecret, step * 30_000) },
        jar,
        undefined,
        ip,
      );
    const challenge = async (ip: string) => {
      const jar = new Jar();
      const response = await signIn(firstPassword, jar, ip);
      expect((await response.json()).twoFactorRedirect).toBe(true);
      return jar;
    };

    const first = await challenge("198.51.100.11");
    for (const step of [used, used - 1]) {
      const rejected = await verify(first, step, "198.51.100.11");
      expect(rejected.status).toBe(401);
      expect((await rejected.json()).code).toBe("INVALID_CODE");
    }

    // The next step is accepted, by exactly one of two simultaneous requests. Its code stays valid
    // for at least a minute after the test above.
    const second = await challenge("198.51.100.12");
    const next = used + 1;
    const [a, b] = await Promise.all([
      verify(first, next, "198.51.100.11"),
      verify(second, next, "198.51.100.12"),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 401]);
    expect(lastUsedStep()).toBe(next);
  });

  describe("invitations", () => {
    const invited = inviteeAddress("invited");
    let token = "";
    const inviteeJar = new Jar();

    it("lets an instance admin invite by mail, storing only a hash of the token", async () => {
      const form = await inviteForm(adminJar);
      const response = await invite(form, invited, adminJar);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(`Einladung an ${invited}`);
      expect(openInvitations(invited)).toBe("1");

      token = await invitationToken(invited, 1);
      expect(Buffer.from(token, "base64url")).toHaveLength(32);
      expect(
        psql(
          "buketz_app",
          `SELECT token_hash = '${sha256(token)}' AND expires_at > now() + interval '6 days'
             FROM invitation WHERE email = '${invited}'`,
        ),
      ).toBe("t");
      expect(
        psql(
          "postgres",
          `SELECT count(*) FROM app.invitation WHERE token_hash LIKE '%${token}%'`,
        ),
      ).toBe("0");
      // No account before the invitation is accepted.
      expect(accounts(invited)).toBe("0");

      const admin = await (await request("/admin", { jar: adminJar })).text();
      expect(admin).toContain(invited);
      expect(admin).not.toContain(token);

      const page = await request(`/einladung/${token}`);
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toContain("no-store");
      expect(page.headers.get("referrer-policy")).toBe("no-referrer");
      const html = await page.text();
      expect(html).toContain("Konto aktivieren");
      expect(html).toContain(invited);
    });

    it("accepts an invitation once, after which the account signs in", async () => {
      expect((await accept(token, inviteePassword, foreignOrigin)).status).toBe(
        403,
      );
      expect((await accept(token, inviteePassword, null)).status).toBe(403);
      const weak = await accept(token, "short");
      expect(weak.status).toBe(400);
      expect(await weak.json()).toEqual({ error: "weak_password" });
      expect(accounts(invited)).toBe("0");

      const accepted = await accept(token, inviteePassword);
      expect(accepted.status).toBe(200);
      expect(accepted.headers.get("cache-control")).toContain("no-store");
      expect(accepted.headers.getSetCookie()).toEqual([]);
      expect(
        psql(
          "buketz_app",
          `SELECT u.email_verified, a.password IS NOT NULL AND a.password <> '${inviteePassword}'
             FROM auth_user u JOIN auth_account a ON a.user_id = u.id AND a.provider_id = 'credential'
            WHERE u.email = '${invited}'`,
        ),
      ).toBe("t|t");
      expect(openInvitations(invited)).toBe("0");

      const again = await accept(token, inviteePassword);
      expect(again.status).toBe(400);
      expect(await again.json()).toEqual({ error: "invalid" });
      const used = await request(`/einladung/${token}`);
      expect(used.status).toBe(200);
      expect(used.headers.get("cache-control")).toContain("no-store");
      expect(await used.text()).toContain(
        "ungültig, abgelaufen oder schon benutzt",
      );

      const signedIn = await post(
        "/api/auth/sign-in/email",
        { email: invited, password: inviteePassword },
        inviteeJar,
      );
      expect(signedIn.status).toBe(200);
      expect(await sessionUser(inviteeJar)).toBe(invited);
      const home = await request("/", { jar: inviteeJar });
      expect(home.status).toBe(200);
      const account = await request("/konto", { jar: inviteeJar });
      expect(await account.text()).not.toContain("Administration");
      expect(accounts(invited)).toBe("1");
    });

    it("rejects inviting without an instance admin session with confirmed TOTP", async () => {
      const form = await inviteForm(adminJar);
      const refused = inviteeAddress("refused");

      // Signed out: the proxy stops the request before the action runs.
      const anonymous = await invite(form, refused, new Jar());
      expect(anonymous.status).toBe(307);
      expect(location(anonymous).pathname).toBe("/anmelden");
      // Not an instance admin.
      expect((await invite(form, refused, inviteeJar)).status).toBe(404);
      // Foreign origin: Next.js refuses the action.
      expect(
        (await invite(form, refused, adminJar, foreignOrigin)).status,
      ).toBeGreaterThanOrEqual(400);

      // Instance admin whose second factor is no longer confirmed.
      const adminTotp = `UPDATE auth_two_factor SET verified = %s
                          WHERE user_id = (SELECT id FROM auth_user WHERE email = '${email}')`;
      psql("buketz_app", adminTotp.replace("%s", "false"));
      try {
        const response = await invite(form, refused, adminJar);
        expect(response.status).toBeGreaterThanOrEqual(300);
      } finally {
        psql("buketz_app", adminTotp.replace("%s", "true"));
      }
      expect(openInvitations(refused)).toBe("0");
      expect((await request("/admin", { jar: adminJar })).status).toBe(200);

      // The admin is told that the account exists; no second account and no mail.
      const existing = await invite(form, invited, adminJar);
      expect(await existing.text()).toContain("bereits ein Konto");
      expect(openInvitations(invited)).toBe("0");
      expect(accounts(invited)).toBe("1");
      await latestMail(invited, 1);
    });

    it("replaces an open invitation and rejects replaced, expired and unknown links", async () => {
      const form = await inviteForm(adminJar);
      const address = inviteeAddress("expired");
      expect((await invite(form, address, adminJar)).status).toBe(200);
      const first = await invitationToken(address, 1);
      const second = await invite(form, address, adminJar);
      expect(await second.text()).toContain("frühere Einladung");
      const current = await invitationToken(address, 2);
      expect(openInvitations(address)).toBe("1");

      expect(await (await accept(first, inviteePassword)).json()).toEqual({
        error: "invalid",
      });
      expect(await (await request(`/einladung/${first}`)).text()).toContain(
        "ungültig, abgelaufen oder schon benutzt",
      );

      psql(
        "buketz_app",
        `UPDATE invitation SET expires_at = now() - interval '1 minute' WHERE email = '${address}'`,
      );
      expect(await (await request(`/einladung/${current}`)).text()).toContain(
        "ungültig, abgelaufen oder schon benutzt",
      );
      const expired = await accept(current, inviteePassword);
      expect(expired.status).toBe(400);
      expect(await expired.json()).toEqual({ error: "invalid" });

      const unknown = await accept(
        randomBytes(32).toString("base64url"),
        inviteePassword,
      );
      expect(unknown.status).toBe(400);
      expect(await unknown.json()).toEqual({ error: "invalid" });
      expect(accounts(address)).toBe("0");
    });

    it("completes an existing account without a password instead of creating a second one", async () => {
      const address = inviteeAddress("passwordless");
      psql(
        "buketz_app",
        `INSERT INTO auth_user (name, email, email_verified) VALUES ('Ohne Passwort', '${address}', false)`,
      );
      const form = await inviteForm(adminJar);
      const response = await invite(form, address, adminJar);
      expect(await response.text()).toContain(`Einladung an ${address}`);
      const invitation = await invitationToken(address, 1);
      expect((await accept(invitation, inviteePassword)).status).toBe(200);
      expect(
        psql(
          "buketz_app",
          `SELECT count(DISTINCT u.id), bool_and(u.email_verified), count(a.password)
             FROM auth_user u JOIN auth_account a ON a.user_id = u.id AND a.provider_id = 'credential'
            WHERE u.email = '${address}'`,
        ),
      ).toBe("1|t|1");
    });

    it("limits repeated acceptance attempts", async () => {
      let limited: Response | undefined;
      for (let attempt = 0; attempt < 12 && !limited; attempt++) {
        const response = await accept(
          randomBytes(32).toString("base64url"),
          inviteePassword,
        );
        if (response.status === 429) limited = response;
        else expect(response.status).toBe(400);
      }
      expect(limited?.status).toBe(429);
      expect(Number(limited?.headers.get("x-retry-after"))).toBeGreaterThan(0);
    });
  });

  it("resets the password by mail and ends existing sessions", async () => {
    const unknown = await post("/api/auth/request-password-reset", {
      email: `nobody-${run}@buketz.test`,
      redirectTo: `${origin}/passwort-neu`,
    });
    const requested = await post("/api/auth/request-password-reset", {
      email,
      redirectTo: `${origin}/passwort-neu`,
    });
    expect(requested.status).toBe(200);
    // Same answer whether or not the address has an account.
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual(await requested.json());

    const token = await tokenFromLink(await resetLink(2));
    const reset = await post("/api/auth/reset-password", {
      newPassword: secondPassword,
      token,
    });
    expect(reset.status).toBe(200);
    const again = await post("/api/auth/reset-password", {
      newPassword: firstPassword,
      token,
    });
    expect(again.status).toBe(400);

    expect(await sessionUser(adminJar)).toBeNull();
    expect((await signIn(firstPassword)).status).toBe(401);
    const signedIn = await signIn(secondPassword);
    expect(signedIn.status).toBe(200);
    expect((await signedIn.json()).twoFactorRedirect).toBe(true);
  });

  it("answers a locked account like a wrong password and mails it nothing", async () => {
    const address = `invited-${run}@buketz.test`;
    // An own rate limit budget, so that the limits tested below start fresh.
    const ip = "203.0.113.77";
    const jar = new Jar();
    const enter = (password: string, into = new Jar()) =>
      post(
        "/api/auth/sign-in/email",
        { email: address, password },
        into,
        undefined,
        ip,
      );
    const lock = (value: string) =>
      psql(
        "postgres",
        `UPDATE app.auth_user SET locked_at = ${value} WHERE email = '${address}'`,
      );
    const lastSignIn = () =>
      psql(
        "postgres",
        `SELECT last_sign_in_at > now() - interval '1 minute' FROM app.auth_user WHERE email = '${address}'`,
      );
    expect((await enter(inviteePassword, jar)).status).toBe(200);
    expect((await request("/", { jar })).status).toBe(200);
    psql(
      "postgres",
      `UPDATE app.auth_user SET last_sign_in_at = NULL WHERE email = '${address}'`,
    );
    const mails = async () => {
      const response = await fetch(
        `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
      );
      return ((await response.json()) as { messages: unknown[] }).messages
        .length;
    };
    const mailed = await mails();

    lock("now()");
    try {
      const wrong = await enter(`wrong-${inviteePassword}`);
      const locked = await enter(inviteePassword);
      expect(wrong.status).toBe(401);
      expect(locked.status).toBe(wrong.status);
      expect(await locked.json()).toEqual(await wrong.json());
      expect(
        locked.headers
          .getSetCookie()
          .filter((line) => line.startsWith(`${SESSION_COOKIE}=`)),
      ).toEqual([]);
      expect(lastSignIn()).toBe("");
      // The lock alone closes a session that is still there.
      expect((await request("/", { jar })).status).toBe(307);

      const reset = (to: string) =>
        post(
          "/api/auth/request-password-reset",
          { email: to, redirectTo: `${origin}/passwort-neu` },
          undefined,
          undefined,
          ip,
        );
      const asked = await reset(address);
      const unknown = await reset(`nobody-${run}@buketz.test`);
      expect(asked.status).toBe(200);
      expect(await asked.json()).toEqual(await unknown.json());
      await new Promise((resolve) => setTimeout(resolve, 2000));
      expect(await mails()).toBe(mailed);
    } finally {
      lock("NULL");
    }
    expect((await enter(inviteePassword)).status).toBe(200);
    expect(lastSignIn()).toBe("t");
  });

  it("answers who is signed in however often it is asked", async () => {
    const jar = new Jar();
    for (let round = 0; round < 12; round++) {
      const answers = await Promise.all(
        Array.from({ length: 10 }, () =>
          request("/api/auth/get-session", { jar, ip: "203.0.113.78" }),
        ),
      );
      expect(answers.map(({ status }) => status)).toEqual(Array(10).fill(200));
    }
  });

  it("limits repeated failed sign-ins", async () => {
    let limited: Response | undefined;
    for (let attempt = 0; attempt < 12 && !limited; attempt++) {
      const response = await signIn(`wrong-${attempt}-${firstPassword}`);
      if (response.status === 429) limited = response;
      else expect(response.status).toBe(401);
    }
    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get("x-retry-after"))).toBeGreaterThan(0);
    // The limit holds for the right password as well.
    expect((await signIn(secondPassword)).status).toBe(429);
  });

  it("limits password sign-ins per account across addresses, without telling whether it exists", async () => {
    const invited = `invited-${run}@buketz.test`;
    const unknown = `nobody-${run}@buketz.test`;
    const attemptsFrom = (address: string, password: string, n: number) =>
      post(
        "/api/auth/sign-in/email",
        { email: address, password },
        undefined,
        undefined,
        `203.0.113.${n}`,
      );
    // Every attempt comes from another address, so only the account counter can stop them.
    const exhaust = async (address: string) => {
      let sent = 0;
      let first: Response | undefined;
      let limited: Response | undefined;
      while (!limited && sent < 30) {
        const response = await attemptsFrom(address, `wrong-${sent}`, ++sent);
        if (response.status === 429) limited = response;
        else {
          expect(response.status).toBe(401);
          first ??= response;
        }
      }
      return { first: first!, limited: limited!, sent };
    };

    const known = await exhaust(invited);
    const nobody = await exhaust(unknown);
    expect(known.limited.status).toBe(429);
    expect(Number(known.limited.headers.get("x-retry-after"))).toBeGreaterThan(
      0,
    );
    // Unknown addresses are counted too, and answer like known ones, before and after the limit.
    expect(nobody.limited.status).toBe(429);
    expect(nobody.sent).toBeGreaterThanOrEqual(10);
    expect(nobody.sent).toBeLessThanOrEqual(16);
    expect(await nobody.first.text()).toBe(await known.first.text());
    expect(await nobody.limited.text()).toBe(await known.limited.text());
    expect(known.sent).toBeGreaterThanOrEqual(10);
    expect(known.sent).toBeLessThanOrEqual(16);

    // The right password from yet another address is rejected, a reset still works.
    expect((await attemptsFrom(invited, inviteePassword, 200)).status).toBe(
      429,
    );
    const reset = await post(
      "/api/auth/request-password-reset",
      { email: invited, redirectTo: `${origin}/passwort-neu` },
      undefined,
      undefined,
      "203.0.113.201",
    );
    expect(reset.status).toBe(200);

    // The window passed: the counter starts again.
    psql(
      "buketz_app",
      `UPDATE auth_rate_limit SET last_request = last_request - 901000
        WHERE key = '${accountLimitKey(invited)}'`,
    );
    expect((await attemptsFrom(invited, inviteePassword, 202)).status).toBe(
      200,
    );

    // Only a hash of the address is stored.
    expect(
      psql(
        "buketz_app",
        `SELECT count(*) FROM auth_rate_limit WHERE key LIKE '%|/konto-anmeldung'
            AND key LIKE '%${run}%'`,
      ),
    ).toBe("0");
    secrets.push(invited, unknown);
  });

  it("keeps passwords, tokens and cookie values out of the logs", () => {
    const logs = compose(["logs", "--no-color", "app", "worker"]);
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of new Set(secrets)) {
      expect(logs.includes(secret), "a secret value appears in the logs").toBe(
        false,
      );
    }
  });
});

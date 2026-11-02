import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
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

function post(path: string, body: unknown, jar?: Jar, from?: string | null) {
  return request(path, { method: "POST", body, jar, origin: from });
}

function signIn(password: string, jar = new Jar()) {
  return post("/api/auth/sign-in/email", { email, password }, jar);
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

/** Waits for the count-th mail to the test address and returns its link. */
async function resetLink(count: number): Promise<string> {
  type Search = { messages: { ID: string }[] };
  const search = await waitFor(
    async () => {
      const response = await fetch(
        `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
      );
      return (await response.json()) as Search;
    },
    (result) => result.messages.length >= count,
    30_000,
    500,
  );
  expect(search.messages.length).toBe(count);
  // Newest first.
  const id = search.messages[0]!.ID;
  if (!mailIds.includes(id)) mailIds.push(id);
  const message = (await (
    await fetch(`${mailpitUrl}/api/v1/message/${id}`)
  ).json()) as { Text: string };
  const link = message.Text.match(/https?:\/\/\S+\/reset-password\/\S+/)?.[0];
  expect(link).toBeDefined();
  const token = new URL(link!).pathname.split("/").pop()!;
  secrets.push(token);
  return link!;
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
  psql("buketz_app", `DELETE FROM auth_user WHERE email = '${email}'`);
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
    for (const path of ["/", "/admin", "/konto/zwei-faktor"]) {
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
    expect(await home.text()).toContain(email);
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

    const verify = await post(
      "/api/auth/two-factor/verify-totp",
      { code: totp(totpSecret) },
      jar,
    );
    expect(verify.status).toBe(200);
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

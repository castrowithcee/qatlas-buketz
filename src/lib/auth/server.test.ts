import { createHmac } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { Pool } from "pg";
import { beforeEach, expect, it, vi } from "vitest";

const consumeLimits = vi.fn(async () => ({ allowed: true, available: [] }));
vi.mock("@/lib/rate-limit/counting", () => ({ consumeLimits }));
const isAccountOpen = vi.fn(async () => false);
vi.mock("./account-state", () => ({ isAccountOpen, recordSignIn: vi.fn() }));
const { createAuth } = await import("./server");

const ORIGIN = "http://qatlas-one.test";
const SECRET = "s".repeat(40);
/** The statements sent to the database, which knows only whoever is in accounts. */
let statements: string[];
let accounts: Record<string, object>;
let auth: ReturnType<typeof createAuth>;

beforeEach(async () => {
  vi.stubEnv("PUBLIC_URL", ORIGIN);
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  const database = new Pool();
  vi.spyOn(database, "connect").mockImplementation((async () => ({
    query: async (
      statement: string | { text: string },
      values: unknown[] = [],
    ) => {
      statements.push(
        typeof statement === "string" ? statement : statement.text,
      );
      const rows = values.flatMap((value) => accounts[String(value)] ?? []);
      return { rows, rowCount: rows.length, command: "SELECT" };
    },
    release: () => {},
  })) as never);
  auth = createAuth({ database });
  // This database has no tables to compare with.
  (await auth.$context).checkSchema = undefined;
  statements = [];
  accounts = {};
});

const session = (cookie?: string) =>
  auth.handler(
    new Request(`${ORIGIN}/api/auth/get-session`, {
      headers: cookie ? { cookie } : {},
    }),
  );
const signed = (token: string, secret: string) => {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
};

it("asks the database for a session only with a cookie it has signed itself", async () => {
  for (const cookie of [
    undefined,
    "qatlas-one.session_token=token",
    signed("token", "x".repeat(40)),
  ]) {
    const answer = await session(cookie);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toBeNull();
  }
  expect(statements).toEqual([]);

  await session(signed("token", SECRET));
  expect(statements.join()).toContain("auth_session");
  expect(statements.join()).not.toContain("auth_rate_limit");
});

it("asks the same of the database for an unknown address as for a wrong password", async () => {
  const signIn = async (email: string, password: string) => {
    statements = [];
    const answer = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify({ email, password }),
      }),
    );
    return { status: answer.status, asked: statements };
  };
  accounts["anna@example.org"] = {
    id: "anna",
    email: "anna@example.org",
    _joined_auth_account_id: "account",
    _joined_auth_account_account_id: "anna",
    _joined_auth_account_provider_id: "credential",
    _joined_auth_account_user_id: "anna",
    _joined_auth_account_password: await hashPassword("right"),
  };
  const known = await signIn("anna@example.org", "wrong");
  expect(known.status).toBe(401);
  expect(known.asked).toHaveLength(1);
  expect(await signIn("nobody@example.org", "wrong")).toEqual(known);
  // For each its attempt, and whether it needs a proof against bots.
  expect(consumeLimits).toHaveBeenCalledTimes(4);
  // The account was really found.
  expect(isAccountOpen).not.toHaveBeenCalled();
  await signIn("anna@example.org", "right");
  expect(isAccountOpen).toHaveBeenCalledWith("anna");
});

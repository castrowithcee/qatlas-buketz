import { createHmac } from "node:crypto";
import { Pool } from "pg";
import { beforeEach, expect, it, vi } from "vitest";
import { createAuth } from "./server";

const ORIGIN = "http://buketz.test";
const SECRET = "s".repeat(40);
/** The statements sent to the database, which knows nobody. */
let statements: string[];
let auth: ReturnType<typeof createAuth>;

beforeEach(async () => {
  vi.stubEnv("PUBLIC_URL", ORIGIN);
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  const database = new Pool();
  vi.spyOn(database, "connect").mockImplementation((async () => ({
    query: async (statement: string | { text: string }) => {
      statements.push(
        typeof statement === "string" ? statement : statement.text,
      );
      return { rows: [], rowCount: 0, command: "SELECT" };
    },
    release: () => {},
  })) as never);
  auth = createAuth({ database });
  // This database has no tables to compare with.
  (await auth.$context).checkSchema = undefined;
  statements = [];
});

const session = (cookie?: string) =>
  auth.handler(
    new Request(`${ORIGIN}/api/auth/get-session`, {
      headers: cookie ? { cookie } : {},
    }),
  );
const signed = (token: string, secret: string) => {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
};

it("asks the database for a session only with a cookie it has signed itself", async () => {
  for (const cookie of [
    undefined,
    "buketz.session_token=token",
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

it("still counts sign-ins", async () => {
  await auth.handler(
    new Request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ email: "anna@example.org", password: "wrong" }),
    }),
  );
  expect(statements.join()).toContain("auth_rate_limit");
});

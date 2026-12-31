import { createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import { signedSessionHash } from "./session-cookie";

const SECRET = "s".repeat(40);
vi.stubEnv("BETTER_AUTH_SECRET", SECRET);

const cookie = (token: string, secret = SECRET, name = "session_token") => {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `qatlas-one.${name}=${encodeURIComponent(`${token}.${signature}`)}`;
};
const hashOf = (value?: string) =>
  signedSessionHash(new Headers(value ? { cookie: value } : {}));

it("stands for a session whose cookie this app has signed", () => {
  const hash = hashOf(cookie("one"));
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(hashOf(`theme=dark; __Secure-${cookie("one")}`)).toBe(hash);
  expect(hashOf(cookie("two"))).not.toBe(hash);
});

it("is null for everything else", () => {
  for (const value of [
    undefined,
    "qatlas-one.session_token=",
    "qatlas-one.session_token=token",
    "qatlas-one.session_token=token.",
    "qatlas-one.session_token=token.c2lnbmF0dXJl",
    cookie("one", "x".repeat(40)),
    cookie("one", SECRET, "two_factor"),
  ]) {
    expect(hashOf(value), value).toBeNull();
  }
});

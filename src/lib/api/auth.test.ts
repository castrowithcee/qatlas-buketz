import { expect, it, vi } from "vitest";

const isApiTokenExpired = vi.fn(async () => true);
vi.mock("@/lib/tokens", () => ({
  isApiTokenExpired,
  bearerCredential: (headers: Headers) =>
    headers.get("authorization")!.trim().slice("bearer".length).trim(),
  hasBearerCredential: (headers: Headers) => headers.has("authorization"),
}));
vi.mock("@/lib/auth/access", () => ({ getSessionFor: vi.fn() }));
const { authenticationError } = await import("./auth");

it("tells an expired token from what is unknown, and asks for a token only", async () => {
  const codeFor = async (headers: Record<string, string>) =>
    (await authenticationError(new Headers(headers))).init.code;
  const authorization = " Bearer  presented ";
  expect(await codeFor({ authorization })).toBe("token_expired");
  expect(isApiTokenExpired).toHaveBeenCalledWith("presented");
  isApiTokenExpired.mockResolvedValue(false);
  expect(await codeFor({ authorization })).toBe("unauthenticated");
  isApiTokenExpired.mockClear();
  expect(await codeFor({ cookie: "x=1" })).toBe("unauthenticated");
  expect(isApiTokenExpired).not.toHaveBeenCalled();
});

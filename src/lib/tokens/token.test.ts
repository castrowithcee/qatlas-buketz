import { describe, expect, it } from "vitest";
import { normalizeTokenName } from "./name";
import {
  createApiTokenValue,
  hashApiToken,
  isApiTokenFormat,
  TOKEN_PREFIX,
} from "./token";

describe("api token value", () => {
  it("carries a recognizable lead and 32 random bytes, and stores only a hash", () => {
    const { token, hash, displayPrefix } = createApiTokenValue();
    expect(token.startsWith(TOKEN_PREFIX)).toBe(true);
    expect(
      Buffer.from(token.slice(TOKEN_PREFIX.length), "base64url"),
    ).toHaveLength(32);
    expect(isApiTokenFormat(token)).toBe(true);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiToken(token)).toBe(hash);
    expect(hash).not.toContain(token);
    expect(token.startsWith(displayPrefix)).toBe(true);
    expect(displayPrefix.length).toBeLessThan(token.length / 4);
  });

  it("differs on every call", () => {
    const tokens = new Set(
      Array.from({ length: 100 }, () => createApiTokenValue().token),
    );
    expect(tokens.size).toBe(100);
  });

  it("rejects other formats before any lookup", () => {
    const { token } = createApiTokenValue();
    for (const value of [
      "",
      "abc",
      token.slice(TOKEN_PREFIX.length),
      token.slice(1),
      `${token}x`,
      ` ${token}`,
      token.replace("bkt_", "BKT_"),
      `${token.slice(0, -1)}!`,
    ]) {
      expect(isApiTokenFormat(value), value).toBe(false);
    }
  });
});

describe("normalizeTokenName", () => {
  it("trims and bounds the name", () => {
    expect(normalizeTokenName("  Agent A ")).toBe("Agent A");
    expect(normalizeTokenName("   ")).toBeNull();
    expect(normalizeTokenName("x".repeat(61))).toBeNull();
    expect(normalizeTokenName("x".repeat(60))).toBe("x".repeat(60));
    expect(normalizeTokenName("a\nb")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import {
  createInvitationToken,
  hashInvitationToken,
  isInvitationTokenFormat,
} from "@/lib/invitations/token";

describe("invitation tokens", () => {
  it("carry 32 random bytes as base64url and store only a hash", () => {
    const { token, hash } = createInvitationToken();
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(isInvitationTokenFormat(token)).toBe(true);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(hashInvitationToken(token)).toBe(hash);
  });

  it("differ on every call", () => {
    const tokens = new Set(
      Array.from({ length: 100 }, () => createInvitationToken().token),
    );
    expect(tokens.size).toBe(100);
  });

  it("reject other formats before any lookup", () => {
    const { token } = createInvitationToken();
    for (const value of [
      "",
      "abc",
      token.slice(1),
      `${token}A`,
      `${token.slice(1)}=`,
      `${token.slice(1)}/`,
      `${token.slice(1)}.`,
    ]) {
      expect(isInvitationTokenFormat(value), value).toBe(false);
    }
  });

  it("hash differently for different tokens", () => {
    const a = createInvitationToken();
    const b = createInvitationToken();
    expect(hashInvitationToken(a.token)).not.toBe(hashInvitationToken(b.token));
  });
});

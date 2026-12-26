import { createCipheriv, hkdfSync } from "node:crypto";
import { expect, it, vi } from "vitest";
import { SEAL_BYTES, sealer } from "./seal";

vi.stubEnv("PUBLIC_URL", "http://app.test");
const SECRET = "x".repeat(32);
vi.stubEnv("BETTER_AUTH_SECRET", SECRET);

const { seal, unseal } = sealer("one");

it("opens only what was sealed for the same purpose and bound to the same", () => {
  const sealed = seal("Straße", "a");
  expect(sealed).toHaveLength(Buffer.byteLength("Straße") + SEAL_BYTES);
  expect(sealed).not.toEqual(seal("Straße", "a"));
  expect(unseal(sealed, "a")).toBe("Straße");
  expect(unseal(sealed, "b")).toBeNull();
  expect(unseal(sealed)).toBeNull();
  expect(sealer("two").unseal(sealed, "a")).toBeNull();
});

it("opens nothing that was changed or cut", () => {
  const sealed = seal("text");
  for (let at = 0; at < sealed.length; at++) {
    const changed = Buffer.from(sealed);
    changed[at]! ^= 1;
    expect(unseal(changed), String(at)).toBeNull();
    expect(unseal(sealed.subarray(0, at)), String(at)).toBeNull();
  }
});

it("opens what was sealed before anything could be bound to it", () => {
  const key = Buffer.from(hkdfSync("sha256", SECRET, "", "one", 32));
  const nonce = Buffer.alloc(12, 7);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const sealed = Buffer.concat([
    nonce,
    cipher.update("text"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  expect(unseal(sealed)).toBe("text");
});

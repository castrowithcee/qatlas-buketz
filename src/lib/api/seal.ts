import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { readAuthSecret } from "@/lib/auth/config";

/** What clients keep for the server without being able to read or change it. Never the same twice. */

const CIPHER = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
/** How much longer the sealed text is than the text. */
export const SEAL_BYTES = NONCE_BYTES + TAG_BYTES;

/** With a key of its own, so that nothing sealed for one purpose is taken for another. */
export function sealer(purpose: string) {
  let key: Buffer | undefined;
  const sealingKey = () =>
    (key ??= Buffer.from(
      hkdfSync("sha256", readAuthSecret(), "", purpose, 32),
    ));
  return {
    /** bound is not in it, but has to be the same to open it. */
    seal(text: string, bound = ""): Buffer {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(CIPHER, sealingKey(), nonce);
      cipher.setAAD(Buffer.from(bound));
      return Buffer.concat([
        nonce,
        cipher.update(text),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
    },
    /** Null for what this server has not sealed with its secret. */
    unseal(sealed: Buffer, bound = ""): string | null {
      try {
        const cipher = createDecipheriv(
          CIPHER,
          sealingKey(),
          sealed.subarray(0, NONCE_BYTES),
          { authTagLength: TAG_BYTES },
        );
        cipher.setAAD(Buffer.from(bound));
        cipher.setAuthTag(sealed.subarray(-TAG_BYTES));
        return Buffer.concat([
          cipher.update(sealed.subarray(NONCE_BYTES, -TAG_BYTES)),
          cipher.final(),
        ]).toString();
      } catch {
        return null;
      }
    },
  };
}

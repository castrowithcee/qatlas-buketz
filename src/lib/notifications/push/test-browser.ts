import {
  createDecipheriv,
  createECDH,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/** The side of a browser in Web Push: keys of a subscription, and reading what arrives for it (RFC 8291). */
export function pushBrowser() {
  const own = createECDH("prime256v1");
  const publicKey = own.generateKeys();
  const auth = randomBytes(16);
  return {
    keys: {
      p256dh: publicKey.toString("base64url"),
      auth: auth.toString("base64url"),
    },
    /** Throws for a message to another browser. */
    read(message: Buffer): unknown {
      const salt = message.subarray(0, 16);
      const keyEnd = 21 + message[20]!;
      const sender = message.subarray(21, keyEnd);
      const derive = (
        key: Uint8Array,
        salt: Uint8Array,
        info: Uint8Array | string,
        length: number,
      ) => Buffer.from(hkdfSync("sha256", key, salt, info, length));
      const key = derive(
        own.computeSecret(sender),
        auth,
        Buffer.concat([Buffer.from("WebPush: info\0"), publicKey, sender]),
        32,
      );
      const decipher = createDecipheriv(
        "aes-128-gcm",
        derive(key, salt, "Content-Encoding: aes128gcm\0", 16),
        derive(key, salt, "Content-Encoding: nonce\0", 12),
      );
      decipher.setAuthTag(message.subarray(-16));
      const text = Buffer.concat([
        decipher.update(message.subarray(keyEnd, -16)),
        decipher.final(),
      ]);
      // The text ends with a 2 and any number of zeros.
      return JSON.parse(text.subarray(0, text.lastIndexOf(2)).toString());
    },
  };
}

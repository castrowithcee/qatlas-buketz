import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { z } from "zod";
import { readAuthEnv, readAuthSecret } from "@/lib/auth/config";
import { errorFields, log } from "@/lib/log";
import {
  addressLimit,
  QUARTER_HOUR,
  takeAttempt,
} from "@/lib/rate-limit/attempts";
import { MAX_TURNSTILE_TOKEN } from "./challenge";
import { secretFor } from "./secrets";
import { siteverify } from "./siteverify";

/**
 * Cloudflare Turnstile. A token of its widget is exchanged once for a proof of this server, which counts like a solved
 * challenge of ALTCHA. So whoever takes a proof does not have to know where it comes from, and what somebody fills in
 * wrong does not cost them the token.
 */

const PROOF_SECONDS = 900;
/** Per address in a quarter of an hour, because each asks Cloudflare. Beyond it ALTCHA is still there. */
export const ADDRESS_EXCHANGES = 100;

/** Of a widget. The secret stays on the server and goes to Cloudflare alone. */
export type TurnstileKeys = { siteKey: string; secret: string };
/** As they are kept. */
export type StoredTurnstileKeys = { siteKey: string; encrypted: string };

/** As the secrets of webhooks. */
const encryptTurnstileSecret = (secret: string): Promise<string> =>
  symmetricEncrypt({ key: readAuthSecret(), data: secret });

/** Null without keys, and for those that were encrypted with another secret of the instance. */
export async function readTurnstileKeys(
  stored: StoredTurnstileKeys | null,
): Promise<TurnstileKeys | null> {
  if (!stored) return null;
  try {
    const secret = await symmetricDecrypt({
      key: readAuthSecret(),
      data: stored.encrypted,
    });
    return { siteKey: stored.siteKey, secret };
  } catch (error) {
    log("warn", "turnstile keys not readable", errorFields(error));
    return null;
  }
}

/** Names the purpose in the token, in the 32 characters that Cloudflare takes. */
export const turnstileAction = (purpose: string) =>
  createHash("sha256").update(purpose).digest("base64url").slice(0, 32);

type Judged =
  | { status: "good"; isTest: boolean }
  /** codes also says what does not fit an answer that Cloudflare itself calls good. */
  | { status: "refused"; codes: string[] }
  | { status: "wrong_secret" | "unavailable" };

/** Whether the token was solved for this purpose at the address of this instance. */
async function judge(
  purpose: string,
  secret: string,
  token: string,
): Promise<Judged> {
  const told = await siteverify(secret, token);
  if (told.status !== "answered") return told;
  const { success, codes, hostname, action, isTest } = told;
  if (!success) return { status: "refused", codes };
  const wrong = isTest
    ? []
    : [
        ...(hostname === readAuthEnv().publicUrl.hostname ? [] : ["hostname"]),
        ...(action === turnstileAction(purpose) ? [] : ["action"]),
      ];
  return wrong.length > 0
    ? { status: "refused", codes: wrong }
    : { status: "good", isTest };
}

export const turnstileProofSchema = z.object({
  turnstile: z.object({
    id: z.string().regex(/^[0-9a-f]{64}$/),
    /** Seconds since 1970. */
    expiresAt: z.int(),
    signature: z.string().regex(/^[0-9a-f]{64}$/),
  }),
});
type TurnstileProof = z.infer<typeof turnstileProofSchema>;

const sign = (purpose: string, id: string, expiresAt: number) =>
  createHmac("sha256", secretFor("turnstile", purpose))
    .update(`${id} ${expiresAt}`)
    .digest("hex");
export const isOwnProof = (
  purpose: string,
  { turnstile: { id, expiresAt, signature } }: TurnstileProof,
) =>
  timingSafeEqual(
    Buffer.from(sign(purpose, id, expiresAt)),
    Buffer.from(signature),
  );

export type TurnstileExchange =
  | { status: "ok"; proof: string }
  /** The token is over, used, or was solved for something else or elsewhere. */
  | { status: "refused" }
  /** There is no answer about it, or no keys any more. Only a challenge without Turnstile helps. */
  | { status: "unavailable" }
  /** Too many of this address. */
  | { status: "wait"; seconds: number };

/** Gives a proof for a token of the widget, see checkBotProof. Null for keys where Turnstile protects nothing. */
export async function exchangeTurnstileToken(
  purpose: string,
  keys: TurnstileKeys | null,
  token: string,
  headers: Headers,
): Promise<TurnstileExchange> {
  const { refusedFor } = await takeAttempt([
    addressLimit(
      "turnstile-exchange",
      headers,
      ADDRESS_EXCHANGES,
      QUARTER_HOUR,
    ),
  ]);
  if (refusedFor > 0) return { status: "wait", seconds: refusedFor };
  if (!keys) return { status: "unavailable" };
  const judged = await judge(purpose, keys.secret, token);
  if (judged.status === "refused") {
    log("info", "turnstile refused", { codes: judged.codes });
    return { status: "refused" };
  }
  if (judged.status !== "good") return { status: "unavailable" };
  // The same token never gives two that both count. All tokens of the keys for tests are the same one.
  const id = createHash("sha256")
    .update(judged.isTest ? randomBytes(32) : `turnstile ${token}`)
    .digest("hex");
  const expiresAt = Math.floor(Date.now() / 1000) + PROOF_SECONDS;
  const signature = sign(purpose, id, expiresAt);
  const proof: TurnstileProof = { turnstile: { id, expiresAt, signature } };
  return { status: "ok", proof: JSON.stringify(proof) };
}

/** What is told of the keys to those who manage them. The secret never is: that there are keys says that there is one. */
export type TurnstileKeysInfo = {
  /** isTest: those that Cloudflare gives everybody for tests, which stop nobody. */
  keys: { siteKey: string; isTest: boolean } | null;
  /** What Cloudflare has to know the widget for. */
  hostname: string;
  /** For the widget that gives the token of a TurnstileInput. */
  action: string;
};
export const tellTurnstileKeys = (
  purpose: string,
  keys: TurnstileKeysInfo["keys"],
): TurnstileKeysInfo => ({
  keys,
  hostname: readAuthEnv().publicUrl.hostname,
  action: turnstileAction(purpose),
});

/** What somebody has entered as the keys of a widget, with a token that the widget gave in their browser. */
const turnstileInputSchema = z.object({
  siteKey: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,100}$/),
  secret: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,200}$/),
  token: z.string().min(1).max(MAX_TURNSTILE_TOKEN),
});

export type TurnstileInput = z.input<typeof turnstileInputSchema>;

export type WrongTurnstileKeys = {
  status:
    | "wrong_secret"
    /** The two keys are not of one widget, or Cloudflare does not know the address of the instance for it. */
    | "mismatch"
    /** The token is over or was used. A new one helps. */
    | "expired_token"
    | "unavailable"
    /** Not even a pair of keys and a token by their form. */
    | "invalid";
};
export type TurnstileCheck =
  | { status: "ok"; keys: StoredTurnstileKeys & { isTest: boolean } }
  | WrongTurnstileKeys;

/**
 * Whether the keys work: the token was solved with the one, and Cloudflare knows it with the other. Gives them as they
 * are kept.
 */
export async function checkTurnstileKeys(
  purpose: string,
  input: TurnstileInput,
): Promise<TurnstileCheck> {
  const parsed = turnstileInputSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const { siteKey, secret, token } = parsed.data;
  const judged = await judge(purpose, secret, token);
  if (judged.status === "refused") {
    return {
      status: judged.codes.includes("timeout-or-duplicate")
        ? "expired_token"
        : "mismatch",
    };
  }
  if (judged.status !== "good") return { status: judged.status };
  const encrypted = await encryptTurnstileSecret(secret);
  return { status: "ok", keys: { siteKey, encrypted, isTest: judged.isTest } };
}

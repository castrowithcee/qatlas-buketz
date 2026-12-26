import { createHash, randomInt } from "node:crypto";
import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/sha";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { BotChallenge } from "./challenge";
import { secretFor } from "./secrets";
import {
  isOwnProof,
  turnstileAction,
  turnstileProofSchema,
  type TurnstileKeys,
} from "./turnstile";

/**
 * Protection against bots for whatever somebody without a session sends. It knows nothing of what that is: whoever uses
 * it names a purpose, and a challenge counts for that one alone. Everything about how it works is here and in the files
 * beside it. With the keys of a widget Cloudflare Turnstile takes the place of the challenge of ALTCHA, and what comes
 * of either is a proof that is checked and used up the same way.
 *
 * The challenge of ALTCHA makes sending much expensive and holds up no single visitor. It stops nobody who is
 * determined, so there have to be limits besides.
 */

export {
  MAX_BOT_PROOF,
  MAX_TURNSTILE_TOKEN,
  TRAP_FIELD,
  WITHOUT_TURNSTILE,
  type BotChallenge,
} from "./challenge";
export {
  checkTurnstileKeys,
  exchangeTurnstileToken,
  readTurnstileKeys,
  tellTurnstileKeys,
  type StoredTurnstileKeys,
  type TurnstileExchange,
  type TurnstileInput,
  type TurnstileKeys,
  type TurnstileKeysInfo,
  type WrongTurnstileKeys,
} from "./turnstile";

const LASTS_SECONDS = 3_600;
/** Nobody fills in and sends anything faster. */
const WAIT_MS = 3_000;
/**
 * Hashes per attempt, and between which attempts the right one is: at most 150,000 hashes. That takes about a quarter of
 * a second on a computer and about two seconds on an old phone.
 */
const COST = 100;
const ATTEMPTS = { min: 500, max: 1_500 };
/** So many times the work for whoever goes past Turnstile. Nobody can tell a browser that does not reach it from a bot. */
const DETOUR = 3;

const secretsFor = (purpose: string) => ({
  hmacSignatureSecret: secretFor("challenge", purpose),
  hmacKeySignatureSecret: secretFor("solution", purpose),
});

export async function issueBotChallenge(
  purpose: string,
  {
    waitMs = WAIT_MS,
    turnstile = null,
    withoutTurnstile = false,
  }: {
    /** Before that the proof does not count. */
    waitMs?: number;
    /** Those that protect this purpose, if any. */
    turnstile?: TurnstileKeys | null;
    /** See WITHOUT_TURNSTILE. */
    withoutTurnstile?: boolean;
  } = {},
): Promise<BotChallenge> {
  if (turnstile && !withoutTurnstile) {
    return {
      kind: "turnstile",
      siteKey: turnstile.siteKey,
      action: turnstileAction(purpose),
    };
  }
  const now = Date.now();
  const work = turnstile ? DETOUR : 1;
  const task = await createChallenge({
    algorithm: "SHA-256",
    cost: COST,
    counter: randomInt(work * ATTEMPTS.min, work * ATTEMPTS.max + 1),
    deriveKey,
    expiresAt: Math.floor(now / 1000) + LASTS_SECONDS,
    data: { notBefore: now + waitMs },
    ...secretsFor(purpose),
  });
  return { kind: "altcha", task, waitMs };
}

const altchaProofSchema = z.object({
  challenge: z.object({
    parameters: z.looseObject({
      algorithm: z.string(),
      nonce: z.string(),
      salt: z.string(),
      cost: z.number(),
      keyLength: z.number(),
      keyPrefix: z.string(),
      expiresAt: z.number(),
      data: z.object({ notBefore: z.number() }),
    }),
    signature: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  solution: z.object({ counter: z.number(), derivedKey: z.string() }),
});
const proofSchema = z.union([altchaProofSchema, turnstileProofSchema]);
type BotProof = z.infer<typeof proofSchema>;
/** Of the challenge or token that it came of. */
const idOf = (proof: BotProof) =>
  "turnstile" in proof ? proof.turnstile.id : proof.challenge.signature;
function readProof(proof: string): BotProof | null {
  try {
    return proofSchema.safeParse(JSON.parse(proof)).data ?? null;
  } catch {
    return null;
  }
}

export type SolvedChallenge = { id: string; expiresAt: Date };
export type BotProofResult =
  | ({ status: "solved" } & SolvedChallenge)
  /** A new challenge helps. unsolved: also of another purpose, and made up. */
  | { status: "expired" | "unsolved" }
  /** Sent too fast. The same one is good after these whole seconds. */
  | { status: "too_early"; seconds: number };

export async function checkBotProof(
  purpose: string,
  proof: string,
): Promise<BotProofResult> {
  const read = readProof(proof);
  if (!read) return { status: "unsolved" };
  if ("turnstile" in read) {
    if (!isOwnProof(purpose, read)) return { status: "unsolved" };
    const { id, expiresAt } = read.turnstile;
    return expiresAt * 1000 <= Date.now()
      ? { status: "expired" }
      : { status: "solved", id, expiresAt: new Date(expiresAt * 1000) };
  }
  const { challenge, solution } = read;
  const { verified, expired } = await verifySolution({
    ...{ challenge, solution, deriveKey },
    ...secretsFor(purpose),
  });
  if (expired) return { status: "expired" };
  if (!verified) return { status: "unsolved" };
  const { data, expiresAt } = challenge.parameters;
  const early = data.notBefore - Date.now();
  return early > 0
    ? { status: "too_early", seconds: Math.ceil(early / 1000) }
    : {
        status: "solved",
        id: challenge.signature,
        expiresAt: new Date(expiresAt * 1000),
      };
}

/** Tells the same request, sent once more, from every other one. A person's input must not be readable from it. */
export const markRequest = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

type Client = Pick<PoolClient, "query">;

/** Whether the request with this mark has been taken with this proof already. Then it gets the same answer again. */
export async function wasTakenBefore(
  client: Client,
  proof: string,
  mark: string,
): Promise<boolean> {
  const read = readProof(proof);
  if (!read) return false;
  const { rowCount } = await client.query(
    "SELECT 1 FROM bot_challenge_use WHERE id = $1 AND used_by = $2",
    [idOf(read), mark],
  );
  return rowCount === 1;
}

/**
 * Uses the challenge up, in the transaction of what it was solved for: if that is taken back, it is good again. Waits
 * for others who are about to use the same one. again: the same request has done so.
 */
export async function useBotChallenge(
  client: Client,
  { id, expiresAt }: SolvedChallenge,
  mark: string,
): Promise<"first" | "again" | "used"> {
  const { rowCount } = await client.query(
    `INSERT INTO bot_challenge_use (id, used_by, expires_at) VALUES ($1, $2, $3)
     ON CONFLICT (id) DO NOTHING`,
    [id, mark, expiresAt.toISOString()],
  );
  if (rowCount) return "first";
  const { rows } = await client.query<{ isSame: boolean }>(
    `SELECT used_by = $2 AS "isSame" FROM bot_challenge_use WHERE id = $1`,
    [id, mark],
  );
  return rows[0]?.isSame ? "again" : "used";
}

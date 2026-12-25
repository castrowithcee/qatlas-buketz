import { createHash, hkdfSync, randomInt } from "node:crypto";
import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/sha";
import type { PoolClient } from "pg";
import { z } from "zod";
import { readAuthSecret } from "@/lib/auth/config";
import type { BotChallenge } from "./challenge";

/**
 * Protection against bots for whatever somebody without a session sends. It knows nothing of what that is: whoever uses
 * it names a purpose, and a challenge counts for that one alone. Everything about how it works is here and in solve.ts,
 * so that another way can take its place.
 *
 * The challenge makes sending much expensive and holds up no single visitor. It stops nobody who is determined, so there
 * have to be limits besides.
 */

export { TRAP_FIELD, type BotChallenge } from "./challenge";

const LASTS_SECONDS = 3_600;
/** Nobody fills in and sends anything faster. */
const WAIT_MS = 3_000;
/**
 * Hashes per attempt, and between which attempts the right one is: at most 150,000 hashes. That takes about a quarter of
 * a second on a computer and about two seconds on an old phone.
 */
const COST = 100;
const ATTEMPTS = { min: 500, max: 1_500 };

/** Keys that nothing else uses, and other ones for every purpose. */
const secretFor = (part: "challenge" | "solution", purpose: string) =>
  Buffer.from(
    hkdfSync(
      "sha256",
      readAuthSecret(),
      "",
      `bot-protection ${part} ${purpose}`,
      32,
    ),
  ).toString("hex");
const secretsFor = (purpose: string) => ({
  hmacSignatureSecret: secretFor("challenge", purpose),
  hmacKeySignatureSecret: secretFor("solution", purpose),
});

export async function issueBotChallenge(
  purpose: string,
): Promise<BotChallenge> {
  const now = Date.now();
  const task = await createChallenge({
    algorithm: "SHA-256",
    cost: COST,
    counter: randomInt(ATTEMPTS.min, ATTEMPTS.max + 1),
    deriveKey,
    expiresAt: Math.floor(now / 1000) + LASTS_SECONDS,
    data: { issuedAt: now },
    ...secretsFor(purpose),
  });
  return { kind: "altcha", task, waitMs: WAIT_MS };
}

const proofSchema = z.object({
  challenge: z.object({
    parameters: z.looseObject({
      algorithm: z.string(),
      nonce: z.string(),
      salt: z.string(),
      cost: z.number(),
      keyLength: z.number(),
      keyPrefix: z.string(),
      expiresAt: z.number(),
      data: z.object({ issuedAt: z.number() }),
    }),
    signature: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  solution: z.object({ counter: z.number(), derivedKey: z.string() }),
});
function readProof(proof: string) {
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
  const { challenge, solution } = read;
  const { verified, expired } = await verifySolution({
    ...{ challenge, solution, deriveKey },
    ...secretsFor(purpose),
  });
  if (expired) return { status: "expired" };
  if (!verified) return { status: "unsolved" };
  const { data, expiresAt } = challenge.parameters;
  const early = data.issuedAt + WAIT_MS - Date.now();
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
    [read.challenge.signature, mark],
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

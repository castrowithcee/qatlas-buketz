import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  checkBotProof,
  exchangeTurnstileToken,
  issueBotChallenge,
  markRequest,
  readTurnstileKeys,
  // No hook of React.
  useBotChallenge as spendBotChallenge,
  type BotChallenge,
  type StoredTurnstileKeys,
  type TurnstileExchange,
  type TurnstileKeys,
} from "@/lib/bot-protection";
import { query, withPublicPool } from "@/lib/db";
import { readInstanceSetting } from "@/lib/instance-settings";

/**
 * What protects a sign-in against bots: that of an app has the keys of its workspace, that of Qatlas One itself those of the
 * instance, and without keys it is ALTCHA. When it is asked for is decided in attempts.ts.
 *
 * `app` is an address below /a/ as readAppAddress gives it, null for the sign-in of Qatlas One. Nobody learns here whether
 * there is an app: one that does not show itself at its sign-in is like none, and like none it has neither the keys of
 * a workspace nor those of the instance.
 */

const purposeOf = (app: string | null) => `sign-in ${app ?? ""}`;

type Stored = { always: boolean; turnstile: StoredTurnstileKeys | null };
async function selectProtection(app: string | null): Promise<Stored> {
  if (app === null) {
    const { value } = await readInstanceSetting("sign_in.turnstile");
    return { always: false, turnstile: value };
  }
  const { rows } = await query<{ found: Stored }>(
    "SELECT app.sign_in_protection($1) AS found",
    [app],
  );
  return rows[0]!.found;
}

/** Whether the sign-in asks for a proof from the first attempt on. */
export const isProofAlwaysAsked = async (
  app: string | null,
): Promise<boolean> => app !== null && (await selectProtection(app)).always;

/** Whether a page may need the widget of Cloudflare, without a look at the secret. */
export const hasSignInKeys = async (app: string | null): Promise<boolean> =>
  (await withPublicPool(() => selectProtection(app))).turnstile !== null;

/** With the secret: for the server alone. */
export async function readSignInProtection(
  app: string | null,
): Promise<{ always: boolean; keys: TurnstileKeys | null }> {
  const { always, turnstile } = await selectProtection(app);
  return { always, keys: await readTurnstileKeys(turnstile) };
}

export async function issueSignInChallenge(
  app: string | null,
  { withoutTurnstile }: { withoutTurnstile: boolean },
): Promise<BotChallenge> {
  const { keys } = await readSignInProtection(app);
  return issueBotChallenge(purposeOf(app), {
    // The browser of somebody with a password manager is done at once.
    waitMs: 0,
    turnstile: keys,
    withoutTurnstile,
  });
}

export async function exchangeSignInToken(
  app: string | null,
  token: string,
  headers: Headers,
): Promise<TurnstileExchange> {
  const { keys } = await readSignInProtection(app);
  return exchangeTurnstileToken(purposeOf(app), keys, token, headers);
}

/** Uses the proof up, whatever becomes of the password. False for one that does not count. */
export async function takeSignInProof(
  app: string | null,
  proof: string,
): Promise<boolean> {
  const checked = await checkBotProof(purposeOf(app), proof);
  if (checked.status !== "solved") return false;
  // Every attempt is one of its own, so that the same proof never counts for two.
  const mark = markRequest(randomUUID());
  const client = { query } as Pick<PoolClient, "query">;
  return (await spendBotChallenge(client, checked, mark)) === "first";
}

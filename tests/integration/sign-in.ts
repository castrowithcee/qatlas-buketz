import { signInProtectionPath } from "@/lib/auth/routes";
import { BOT_PROOF_REQUIRED, type SignInProof } from "@/lib/auth/sign-in-proof";
import {
  WITHOUT_TURNSTILE,
  type AltchaChallenge,
} from "@/lib/bot-protection/challenge";
import { solveBotChallenge } from "@/lib/bot-protection/solve";
import { baseUrl } from "./stack";

// All tests of a stack come from few addresses, and after some failures of any of them the sign-in asks for a proof
// against bots. So whoever signs in with a password goes through here.

/** What a browser that does not reach Cloudflare makes of the challenge, by default of the sign-in of Qatlas One itself. */
export async function solveSignIn(
  app: string | null = null,
  headers: Record<string, string> = {},
): Promise<string> {
  const url = new URL(signInProtectionPath(app), baseUrl);
  url.searchParams.set(WITHOUT_TURNSTILE.name, WITHOUT_TURNSTILE.value);
  const answer = await fetch(url, { headers });
  if (!answer.ok) throw new Error(`no challenge, but ${answer.status}`);
  return (await solveBotChallenge((await answer.json()) as AltchaChallenge))!;
}

export const asksForProof = async (answer: Response): Promise<boolean> =>
  answer.status === 403 &&
  ((await answer.clone().json()) as { code?: string }).code ===
    BOT_PROOF_REQUIRED;

/** Sends the sign-in, and when a proof is asked for once more with one, as the page does. */
export async function withProof(
  send: (proof: SignInProof) => Promise<Response>,
): Promise<Response> {
  const answer = await send({});
  return (await asksForProof(answer))
    ? send({ botProof: await solveSignIn() })
    : answer;
}

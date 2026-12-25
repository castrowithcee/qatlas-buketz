import type { BotChallenge } from "@/lib/bot-protection/challenge";
import { proveBotChallenge } from "@/lib/bot-protection/prove";
import type { FormGuard, FormProof, SendAnswer, SendRefused } from "./answers";

/** How a form of a public app is sent without an account, see src/app/app-daten/forms.ts. */

async function refusalOf(response: Response): Promise<SendRefused> {
  const { status, headers } = response;
  const { error, fieldId } = (await response.json().catch(() => ({}))) as {
    error?: string;
    fieldId?: string;
  };
  if (status === 404) return { status: "gone" };
  if (status === 413) return { status: "too_large" };
  if (status === 429) {
    return {
      status: "later",
      seconds: Number(headers.get("Retry-After")) || 60,
    };
  }
  if (error === "closed" || error === "full" || error === "expired") {
    return { status: error };
  }
  if (error === "invalid_value" && fieldId) {
    return { status: "invalid", fieldId };
  }
  if (status >= 400 && status < 500) return { status: "refused" };
  throw new Error(`The form answered ${status}`);
}

/** Nobody has to be told of a wait as short as that. */
const SOON_SECONDS = 5;

async function send(
  path: string,
  values: Record<string, unknown>,
  key: string,
  proof: FormProof,
): Promise<SendAnswer> {
  const request = {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ values, ...proof }),
  };
  let response = await fetch(path, request);
  const wait = Math.max(1, Number(response.headers.get("Retry-After")));
  if ([429, 503].includes(response.status) && wait <= SOON_SECONDS) {
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    // Unchanged, so that it adds nothing twice.
    response = await fetch(path, request);
  }
  return response.status === 204 ? { status: "sent" } : refusalOf(response);
}

/** Keeps one proof, which counts for a single entry, but still after a refusal of what was entered. */
function guardOf(path: string): FormGuard {
  let held: ReturnType<FormGuard["get"]> | null = null;
  async function prepare(): ReturnType<FormGuard["get"]> {
    const response = await fetch(path);
    if (!response.ok) return refusalOf(response);
    const challenge = (await response.json()) as BotChallenge;
    return { status: "ready", proof: await proveBotChallenge(challenge) };
  }
  return {
    get() {
      if (held) return held;
      const mine = prepare();
      held = mine;
      const forget = () => {
        if (held === mine) held = null;
      };
      mine.then(({ status }) => {
        if (status !== "ready") forget();
      }, forget);
      return mine;
    },
    drop() {
      held = null;
    },
  };
}

/** The form at this address below a page of a public app. */
export const publicForm = (path: string) => ({
  guard: guardOf(`${path}/challenge`),
  send: (values: Record<string, unknown>, key: string, proof: FormProof) =>
    send(`${path}/submissions`, values, key, proof),
});

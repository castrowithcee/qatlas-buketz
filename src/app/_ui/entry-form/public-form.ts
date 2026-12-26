import type { BotChallenge } from "@/lib/bot-protection/challenge";
import {
  proveBotChallenge,
  proveWithoutTurnstile,
} from "@/lib/bot-protection/prove";
import type {
  ChangeAnswer,
  EditLink,
  FormGuard,
  FormProof,
  OwnEntries,
  OwnEntry,
  SendAnswer,
  SendRefused,
} from "./answers";

/** How a form of a public app is sent without an account, see src/app/app-daten/forms.ts. */

const waitIn = ({ headers }: Response) =>
  Number(headers.get("Retry-After")) || 60;

async function refusalOf(
  response: Response,
): Promise<SendRefused | Extract<ChangeAnswer, { status: "conflict" }>> {
  const { status } = response;
  const { error, fieldId, entry } = (await response
    .json()
    .catch(() => ({}))) as {
    error?: string;
    fieldId?: string;
    entry?: OwnEntry;
  };
  if (status === 404) return { status: "gone" };
  if (status === 413) return { status: "too_large" };
  if (status === 429) {
    return { status: "later", seconds: waitIn(response) };
  }
  if (error === "conflict" && entry) return { status: error, entry };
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

/** With an answer to a new entry, which knows no conflict, or to a change. */
async function send<Answer extends ChangeAnswer>(
  path: string,
  body: object,
  key: string,
): Promise<Answer> {
  const request = {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  };
  let response = await fetch(path, request);
  const wait = Math.max(1, Number(response.headers.get("Retry-After")));
  if ([429, 503].includes(response.status) && wait <= SOON_SECONDS) {
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    // Unchanged, so that it adds nothing twice.
    response = await fetch(path, request);
  }
  if (response.status === 200) {
    const { editLink } = (await response.json()) as { editLink: EditLink };
    return { status: "sent", editLink } as Answer;
  }
  return (
    response.status === 204 ? { status: "sent" } : await refusalOf(response)
  ) as Answer;
}

/** Keeps one proof, which counts for a single entry, but still after a refusal of what was entered. */
function guardOf(path: string): FormGuard {
  let held: ReturnType<FormGuard["get"]> | null = null;
  async function prepare(): ReturnType<FormGuard["get"]> {
    const response = await fetch(path);
    if (!response.ok) return (await refusalOf(response)) as SendRefused;
    const challenge = (await response.json()) as BotChallenge;
    return {
      status: "ready",
      proof:
        challenge.kind === "turnstile"
          ? await proveWithoutTurnstile(path)
          : await proveBotChallenge(challenge),
    };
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

async function read(
  path: string,
  secret: string,
): ReturnType<OwnEntries["read"]> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret }),
  });
  if (response.ok) {
    return { status: "ok", entry: (await response.json()) as OwnEntry };
  }
  if (response.status === 429) {
    return { status: "later", seconds: waitIn(response) };
  }
  if (response.status < 500) return { status: "gone" };
  throw new Error(`The form answered ${response.status}`);
}

/** The form at this address below a page of a public app, and what somebody has sent with it. */
export const publicForm = (path: string) => ({
  guard: guardOf(`${path}/challenge`),
  send: (values: Record<string, unknown>, key: string, proof: FormProof) =>
    send<SendAnswer>(`${path}/submissions`, { values, ...proof }, key),
  own: {
    guard: guardOf(`${path}/own-entry/challenge`),
    read: (secret) => read(`${path}/own-entry`, secret),
    change: (secret, change, key, proof) =>
      send(`${path}/own-entry/changes`, { secret, ...change, ...proof }, key),
  } satisfies Omit<OwnEntries, "addressOf">,
});

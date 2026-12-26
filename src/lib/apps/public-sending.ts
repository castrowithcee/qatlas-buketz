import type { PoolClient } from "pg";
import {
  checkBotProof,
  markRequest,
  useBotChallenge,
  wasTakenBefore,
} from "@/lib/bot-protection";
import {
  addressLimit,
  takeAttempt,
  type Attempt,
} from "@/lib/rate-limit/attempts";
import { readPublic, writePublic } from "@/lib/shares/public-access";
import type { AppFormPlace } from "./forms";
import { MAX_FAILED_SENDS, SEND_WINDOW_SECONDS } from "./public-limits";

/**
 * What stands before everything that somebody without an account sends to a public app: the proof against bots, the
 * hidden input and the limits of an address on the internet. That address stands nowhere but at the counters.
 */

export const purposeOf = (
  kind: "app-form" | "app-own-entry",
  { appId, pageId, blockId }: AppFormPlace,
) => [kind, appId.toLowerCase(), pageId, blockId].join(" ");

export type PublicFormState = {
  state: "open" | "closed" | "full";
  /** New entries within ten minutes and address. */
  perAddress: number;
  /** How long a link to change what was sent lasts. Null where there is none. */
  editDays: number | null;
};
/** Null for everything that is no form of a public app. */
export async function selectPublicForm(
  client: PoolClient,
  { appId, pageId, blockId }: AppFormPlace,
): Promise<PublicFormState | null> {
  const { rows } = await client.query<{ form: PublicFormState | null }>(
    "SELECT app.app_form_state_public($1, $2, $3) AS form",
    [appId, pageId, blockId],
  );
  return rows[0]!.form;
}

export const limitInApp = (
  kind: string,
  appId: string,
  headers: Headers,
  capacity: number,
) => {
  const limit = addressLimit(kind, headers, capacity, SEND_WINDOW_SECONDS);
  return { ...limit, who: `${appId.toLowerCase()} ${limit.who}` };
};

export type PublicProof = {
  /** See solveBotChallenge. */
  proof: string;
  /** Of the input that no person sees. */
  trap: string;
};
/** The request as it came in. headers tell where from, key and body whether it is the same as one before. */
export type PublicFormRequest = { headers: Headers; key: string; body: string };

export type NotSent =
  | { status: "not_found" | "closed" | "full" }
  | { status: "invalid_value"; fieldId: string }
  /** The challenge is over, used up or not solved. Another one helps. */
  | { status: "expired" }
  /** The same request is good after these whole seconds. */
  | { status: "wait"; seconds: number };

/** Takes back everything that the transaction has done, the use of the challenge as well. */
export class Refusal extends Error {
  constructor(readonly result: { status: string; [more: string]: unknown }) {
    super(result.status);
  }
}

/** The status sent stands for everything that was done, also before. The rest of Result are refusals. */
export async function sendProtected<Result extends { status: string }>(
  place: AppFormPlace,
  purpose: string,
  { proof, trap }: PublicProof,
  { headers, key, body }: PublicFormRequest,
  {
    write,
    again,
    pretend,
  }: {
    /** Throws a Refusal for what is not taken. mark is of this request alone. */
    write: (client: PoolClient, mark: string) => Promise<Result>;
    /** The answer to a request that was taken before. */
    again: (client: PoolClient, mark: string) => Promise<Result>;
    /** The same for what the hidden input catches, which has to look like it. */
    pretend: (form: PublicFormState, mark: string) => Result;
  },
): Promise<Result | NotSent> {
  const { appId } = place;
  const mark = markRequest(purpose, key, body);
  const { taken, form } = await readPublic(async (client) => ({
    taken: (await wasTakenBefore(client, proof, mark))
      ? await again(client, mark)
      : null,
    form: await selectPublicForm(client, place),
  }));
  if (taken) return taken;
  if (!form) return { status: "not_found" };

  // Apart from the entries and more of them, but each failure costs the server something.
  const failure = await takeAttempt([
    limitInApp(
      ...(["public-form-failures", appId, headers] as const),
      Math.max(MAX_FAILED_SENDS, 5 * form.perAddress),
    ),
  ]);
  if (failure.refusedFor > 0) {
    return { status: "wait", seconds: failure.refusedFor };
  }
  if (trap !== "") return pretend(form, mark);
  if (form.state !== "open") return { status: form.state };
  const checked = await checkBotProof(purpose, proof);
  if (checked.status === "too_early") {
    return { status: "wait", seconds: checked.seconds };
  }
  if (checked.status !== "solved") return { status: "expired" };

  let entry: Attempt | undefined;
  let result: Result | NotSent | undefined;
  try {
    entry = await takeAttempt([
      limitInApp("public-form-entries", appId, headers, form.perAddress),
    ]);
    result =
      entry.refusedFor > 0
        ? { status: "wait", seconds: entry.refusedFor }
        : await writePublic(async (client) => {
            const use = await useBotChallenge(client, checked, mark);
            if (use === "again") return again(client, mark);
            if (use === "used") throw new Refusal({ status: "expired" });
            return write(client, mark);
          });
    return result;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    result = error.result as Result | NotSent;
    return result;
  } finally {
    if (result?.status !== "sent") await entry?.giveBack();
    // Neither who has to wait nor who meets an error of the server has failed.
    if (!result || result.status === "sent" || result.status === "wait") {
      await failure.giveBack();
    }
  }
}

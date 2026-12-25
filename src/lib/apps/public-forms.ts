import type { PoolClient } from "pg";
import { UUID } from "@/lib/bases/shared";
import {
  checkBotProof,
  issueBotChallenge,
  markRequest,
  useBotChallenge,
  wasTakenBefore,
  type BotChallenge,
  type SolvedChallenge,
} from "@/lib/bot-protection";
import {
  addressLimit,
  takeAttempt,
  type Attempt,
} from "@/lib/rate-limit/attempts";
import { readPublic, writePublic } from "@/lib/shares/public-access";
import { isAppPlace } from "./entries";
import {
  writeForm,
  type AppFormChoice,
  type AppFormPlace,
  type PublicRefused,
} from "./forms";
import { MAX_FORM_CHOICES } from "./format";
import { MAX_FAILED_SENDS, SEND_WINDOW_SECONDS } from "./public-limits";

/**
 * Sending the forms of a public app without an account. The database judges with every call whether the app is public
 * and its base takes something, and counts the entries of a day. The proof against bots and the limits of an address on
 * the internet are checked here, before anything is written. That address stands nowhere but at the counters.
 */

const purposeOf = ({ appId, pageId, blockId }: AppFormPlace) =>
  ["app-form", appId.toLowerCase(), pageId, blockId].join(" ");

type FormState = {
  state: "open" | "closed" | "full";
  /** New entries within ten minutes and address. */
  perAddress: number;
};
async function selectState(
  client: PoolClient,
  { appId, pageId, blockId }: AppFormPlace,
): Promise<FormState | null> {
  const { rows } = await client.query<{ form: FormState | null }>(
    "SELECT app.app_form_state_public($1, $2, $3) AS form",
    [appId, pageId, blockId],
  );
  return rows[0]!.form;
}

export type PublicFormChallengeResult =
  | { status: "ok"; challenge: BotChallenge }
  /** closed: the form takes nothing now. full: nothing more today. */
  | { status: "not_found" | "closed" | "full" };

/** What the browser has to solve before it sends this form. */
export async function issueFormChallenge(
  place: AppFormPlace,
): Promise<PublicFormChallengeResult> {
  if (!isAppPlace(place)) return { status: "not_found" };
  const form = await readPublic((client) => selectState(client, place));
  if (!form) return { status: "not_found" };
  if (form.state !== "open") return { status: form.state };
  return { status: "ok", challenge: await issueBotChallenge(purposeOf(place)) };
}

export type PublicFormInput = {
  values: Record<string, unknown>;
  /** See solveBotChallenge. */
  proof: string;
  /** Of the input that no person sees. */
  trap: string;
};
/** The request as it came in. headers tell where from, key and body whether it is the same as one before. */
export type PublicFormRequest = { headers: Headers; key: string; body: string };

export type SendPublicFormResult =
  | { status: "sent" }
  | { status: "not_found" | "closed" | "full" }
  | { status: "invalid_value"; fieldId: string }
  /** The challenge is over, used up or not solved. Another one helps. */
  | { status: "expired" }
  /** The same request is good after these whole seconds. */
  | { status: "wait"; seconds: number };

/** Takes back everything that the transaction has done. */
class Refusal extends Error {
  constructor(readonly result: SendPublicFormResult) {
    super(result.status);
  }
}

async function write(
  place: AppFormPlace,
  values: Record<string, unknown>,
  solved: SolvedChallenge,
  mark: string,
): Promise<SendPublicFormResult> {
  try {
    return await writePublic<SendPublicFormResult>(async (client) => {
      const use = await useBotChallenge(client, solved, mark);
      if (use === "again") return { status: "sent" };
      if (use === "used") throw new Refusal({ status: "expired" });
      const written = await writeForm<PublicRefused>(
        ...([client, "_public", place, values, null] as const),
      );
      switch (written.status) {
        case "written":
          break;
        case "unavailable":
          throw new Refusal({ status: "closed" });
        case "invalid_value":
          throw new Refusal({
            status: "invalid_value",
            fieldId: written.fieldId,
          });
        default:
          throw new Refusal({ status: written.status });
      }
      await client.query("SELECT app.finish_app_form_public($1, $2::jsonb)", [
        place.appId,
        JSON.stringify(written.changes),
      ]);
      return { status: "sent" };
    });
  } catch (error) {
    if (error instanceof Refusal) return error.result;
    throw error;
  }
}

const inWindow = (
  kind: string,
  appId: string,
  headers: Headers,
  capacity: number,
) => {
  const limit = addressLimit(kind, headers, capacity, SEND_WINDOW_SECONDS);
  return { ...limit, who: `${appId.toLowerCase()} ${limit.who}` };
};

/**
 * Adds an entry with the values by field id and with what the form itself says. The same request gets the same answer
 * again and adds nothing more. What the hidden input catches is told that it was sent.
 */
export async function sendPublicForm(
  place: AppFormPlace,
  { values, proof, trap }: PublicFormInput,
  { headers, key, body }: PublicFormRequest,
): Promise<SendPublicFormResult> {
  if (!isAppPlace(place)) return { status: "not_found" };
  const { appId } = place;
  const purpose = purposeOf(place);
  const mark = markRequest(purpose, key, body);
  const { isTaken, form } = await readPublic(async (client) => ({
    isTaken: await wasTakenBefore(client, proof, mark),
    form: await selectState(client, place),
  }));
  if (isTaken) return { status: "sent" };
  if (!form) return { status: "not_found" };

  // Apart from the entries and more of them, but each failure costs the server something.
  const failure = await takeAttempt([
    inWindow(
      ...(["public-form-failures", appId, headers] as const),
      Math.max(MAX_FAILED_SENDS, 5 * form.perAddress),
    ),
  ]);
  if (failure.refusedFor > 0) {
    return { status: "wait", seconds: failure.refusedFor };
  }
  if (trap !== "") return { status: "sent" };
  if (form.state !== "open") return { status: form.state };
  const checked = await checkBotProof(purpose, proof);
  if (checked.status === "too_early") {
    return { status: "wait", seconds: checked.seconds };
  }
  if (checked.status !== "solved") return { status: "expired" };

  let entry: Attempt | undefined;
  let result: SendPublicFormResult | undefined;
  try {
    entry = await takeAttempt([
      inWindow("public-form-entries", appId, headers, form.perAddress),
    ]);
    result =
      entry.refusedFor > 0
        ? { status: "wait", seconds: entry.refusedFor }
        : await write(place, values, checked, mark);
    return result;
  } finally {
    if (result?.status !== "sent") await entry?.giveBack();
    // Neither who has to wait nor who meets an error of the server has failed.
    if (!result || result.status === "sent" || result.status === "wait") {
      await failure.giveBack();
    }
  }
}

/** What a link in the form can be set to, by the text in the names. Null for every field that is none there. */
export async function listPublicFormChoices(
  { appId, pageId, blockId }: AppFormPlace,
  fieldId: string,
  { q, limit = MAX_FORM_CHOICES }: { q?: string; limit?: number },
): Promise<{ choices: AppFormChoice[]; more: boolean } | null> {
  if (!isAppPlace({ appId, pageId, blockId }) || !UUID.test(fieldId)) {
    return null;
  }
  const { rows } = await readPublic((client) =>
    client.query<{ found: { choices: AppFormChoice[]; more: boolean } | null }>(
      "SELECT app.app_form_choices_public($1, $2, $3, $4, $5, $6) AS found",
      [
        ...[appId, pageId, blockId, fieldId.toLowerCase()],
        ...[q?.trim() || null, limit],
      ],
    ),
  );
  // Without a form there is no row.
  return rows[0]?.found ?? null;
}

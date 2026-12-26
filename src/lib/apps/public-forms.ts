import { UUID } from "@/lib/bases/shared";
import {
  exchangeTurnstileToken,
  issueBotChallenge,
  type BotChallenge,
  type TurnstileExchange,
} from "@/lib/bot-protection";
import { readPublic } from "@/lib/shares/public-access";
import { readAppFormKeys } from "./bot-protection";
import {
  editSecretOf,
  keepEditLink,
  selectOwnEntry,
  type EditLink,
} from "./edit-link";
import { isAppPlace } from "./entries";
import {
  writeForm,
  type AppFormChoice,
  type AppFormPlace,
  type PublicRefused,
} from "./forms";
import { MAX_FORM_CHOICES } from "./format";
import {
  purposeOf,
  Refusal,
  selectPublicForm,
  sendProtected,
  type NotSent,
  type PublicFormRequest,
  type PublicProof,
} from "./public-sending";

/**
 * Sending the forms of a public app without an account. The database judges with every call whether the app is public
 * and its base takes something, and counts the entries of a day. What else stands before that is in public-sending.ts.
 */

/** Sending the form, or changing what was sent with it. */
export type PublicFormKind = "app-form" | "app-own-entry";
/** closed: the form takes nothing now. full: nothing more today. */
type FormRefused = { status: "not_found" | "closed" | "full" };

/** Why there is nothing to solve for this form, null while it takes something. */
async function refusalOf(
  place: AppFormPlace,
  kind: PublicFormKind,
): Promise<FormRefused | null> {
  if (!isAppPlace(place)) return { status: "not_found" };
  const form = await readPublic((client) => selectPublicForm(client, place));
  if (!form || (kind === "app-own-entry" && form.editDays === null)) {
    return { status: "not_found" };
  }
  return form.state === "open" ? null : { status: form.state };
}

export type PublicFormChallengeResult =
  { status: "ok"; challenge: BotChallenge } | FormRefused;

/** What the browser has to solve before it sends this form, or before it changes what was sent with it. */
export async function issueFormChallenge(
  place: AppFormPlace,
  kind: PublicFormKind = "app-form",
  { withoutTurnstile = false } = {},
): Promise<PublicFormChallengeResult> {
  const refused = await refusalOf(place, kind);
  if (refused) return refused;
  const challenge = await issueBotChallenge(purposeOf(kind, place), {
    turnstile: await readAppFormKeys(place.appId),
    withoutTurnstile,
  });
  return { status: "ok", challenge };
}

export type PublicFormExchangeResult = TurnstileExchange | FormRefused;

/** Gives the proof for the token that the widget has given for this form. */
export async function exchangeFormToken(
  place: AppFormPlace,
  kind: PublicFormKind,
  token: string,
  headers: Headers,
): Promise<PublicFormExchangeResult> {
  const refused = await refusalOf(place, kind);
  if (refused) return refused;
  return exchangeTurnstileToken(
    purposeOf(kind, place),
    await readAppFormKeys(place.appId),
    token,
    headers,
  );
}

export type PublicFormInput = PublicProof & {
  values: Record<string, unknown>;
};
export type SendPublicFormResult =
  /** Without a link where the app gives none. */
  { status: "sent"; editLink?: EditLink } | NotSent;

const sentWith = (editLink: EditLink | null): SendPublicFormResult => ({
  status: "sent",
  ...(editLink && { editLink }),
});
const DAY_MS = 86_400_000;

/**
 * Adds an entry with the values by field id and with what the form itself says. The same request gets the same answer
 * again and adds nothing more. What the hidden input catches is told that it was sent.
 */
export async function sendPublicForm(
  place: AppFormPlace,
  { values, ...proof }: PublicFormInput,
  request: PublicFormRequest,
): Promise<SendPublicFormResult> {
  if (!isAppPlace(place)) return { status: "not_found" };
  const purpose = purposeOf("app-form", place);
  return sendProtected<SendPublicFormResult>(place, purpose, proof, request, {
    async write(client, mark) {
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
            ...{ status: "invalid_value", fieldId: written.fieldId },
          });
        default:
          throw new Refusal(written);
      }
      await client.query("SELECT app.finish_app_form_public($1, $2::jsonb)", [
        place.appId,
        JSON.stringify(written.changes),
      ]);
      const { entryId } = written;
      return sentWith(
        await keepEditLink(client, place, entryId, editSecretOf(mark)),
      );
    },
    async again(client, mark) {
      const secret = editSecretOf(mark);
      const found = await selectOwnEntry(client, place, secret);
      return sentWith(found && { secret, until: found.until });
    },
    pretend: ({ editDays }, mark) =>
      sentWith(
        editDays === null
          ? null
          : {
              secret: editSecretOf(mark),
              until: new Date(Date.now() + editDays * DAY_MS).toISOString(),
            },
      ),
  });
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

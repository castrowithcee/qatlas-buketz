import type { PoolClient } from "pg";
import { checkValues } from "@/lib/bases/entries";
import { takeAttempt } from "@/lib/rate-limit/attempts";
import { readPublic } from "@/lib/shares/public-access";
import type { FieldValues } from "@/lib/fields/values";
import { hashEditSecret, isEditSecret, selectOwnEntry } from "./edit-link";
import { isAppPlace } from "./entries";
import { chosen, isStateOf, stateOf, type ToldValues } from "./entry-state";
import {
  keepAppResults,
  linkedBy,
  type AppFormPlace,
  type FormRules,
  type LinkRefused,
  type PublicRefused,
  type Sent,
} from "./forms";
import { MAX_WRONG_SECRETS } from "./public-limits";
import {
  limitInApp,
  purposeOf,
  Refusal,
  selectPublicForm,
  sendProtected,
  type NotSent,
  type PublicFormRequest,
  type PublicProof,
} from "./public-sending";

/**
 * Whoever has sent a form of a public app looks at that entry again and changes it, with the secret of a link. That
 * opens the fields that the form asks for now and nothing else of the entry. Every link that opens nothing gets the same
 * answer.
 */

export type OwnEntry = {
  /** By field id, without the empty ones. A link has the ids and names of its entries. */
  values: ToldValues;
  /** What a change is based on. */
  state: string;
  /** Until when the link lasts, ISO 8601 in UTC. */
  until: string;
  /** Nothing can be changed right now. */
  closed: boolean;
};
export type ReadOwnEntryResult =
  | { status: "ok"; entry: OwnEntry }
  | { status: "not_found" }
  /** Too many wrong secrets came from there. */
  | { status: "wait"; seconds: number };

/** The hash stands for the entry, whose id is nobody's business. */
const markFields = (
  place: AppFormPlace,
  secret: string,
  fields: string[],
  values: ToldValues,
) => stateOf(place, hashEditSecret(secret), fields, values);

export async function readOwnEntry(
  place: AppFormPlace,
  secret: string,
  headers: Headers,
): Promise<ReadOwnEntryResult> {
  if (!isAppPlace(place) || !isEditSecret(secret)) {
    return { status: "not_found" };
  }
  const attempt = await takeAttempt([
    limitInApp(
      ...(["public-form-secrets", place.appId, headers] as const),
      MAX_WRONG_SECRETS,
    ),
  ]);
  if (attempt.refusedFor > 0) {
    return { status: "wait", seconds: attempt.refusedFor };
  }
  let isWrong = false;
  try {
    const { found, form } = await readPublic(async (client) => ({
      found: await selectOwnEntry(client, place, secret),
      form: await selectPublicForm(client, place),
    }));
    if (!found || !form) {
      isWrong = true;
      return { status: "not_found" };
    }
    const { fields, values, until } = found;
    return {
      status: "ok",
      entry: {
        ...{ values, until, closed: form.state === "closed" },
        state: markFields(place, secret, fields, values),
      },
    };
  } finally {
    if (!isWrong) await attempt.giveBack();
  }
}

export type OwnEntryChange = PublicProof & {
  secret: string;
  /** Of the entry, as it was read. */
  state: string;
  /** All that the form asks for, by field id. What is not named is empty afterwards. */
  values: Record<string, unknown>;
};
export type ChangeOwnEntryResult =
  | { status: "sent" }
  /** Somebody has changed one of the fields since. Nothing was written, and the entry is as it is now. */
  | { status: "conflict"; entry: OwnEntry }
  | NotSent;

const isSame = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * What of the filled in form differs from what the entry has, or the field that is not as the form wants it. A value that
 * stays may be one that cannot be chosen any more.
 */
export function checkOwnChange(
  { fields, options }: Pick<FormRules, "fields" | "options">,
  told: ToldValues,
  given: Record<string, unknown>,
):
  | { status: "ok"; values: FieldValues; links: Record<string, string[]> }
  | { status: "invalid_value"; fieldId: string } {
  const invalid = (fieldId: string) => ({
    ...{ status: "invalid_value" as const, fieldId },
  });
  // Without an account nobody can be named.
  const asked = fields.filter(
    (field) => field.asked !== null && field.type !== "person",
  );
  const before = Object.fromEntries(
    asked.map(({ id, type }) => [
      id,
      chosen(told[id]) ?? (type === "link" ? [] : null),
    ]),
  ) as FieldValues;
  const wanted = new Map<string, unknown>(asked.map(({ id }) => [id, null]));
  for (const [key, value] of Object.entries(given)) {
    if (!wanted.has(key.toLowerCase())) return invalid(key);
    wanted.set(key.toLowerCase(), value);
  }
  const checked = checkValues(
    {
      fields: new Map(
        asked.map((field) => [field.id, { ...field, defaultValue: null }]),
      ),
      optionIds: new Map(
        Object.entries(options).map(([id, known]) => [id, new Set(known)]),
      ),
      accountIds: new Set(),
    },
    Object.fromEntries(wanted),
    before,
  );
  if (checked.status === "invalid_value") return invalid(checked.fieldId);
  if (checked.status !== "ok") throw new Error("Only values are checked");
  const { values, links } = checked;
  const missing = asked.find(({ id, asked: required, type }) =>
    type === "link"
      ? !links[id]!.length && required
      : values[id] === null && required,
  );
  if (missing) return invalid(missing.id);
  const changed = <T>(of: Record<string, T>) =>
    Object.fromEntries(
      Object.entries(of).filter(([id, value]) => !isSame(value, before[id])),
    );
  return { status: "ok", values: changed(values), links: changed(links) };
}

type Held = FormRules & { values: ToldValues };

async function write(
  client: PoolClient,
  place: AppFormPlace,
  { secret, state, values }: OwnEntryChange,
): Promise<void> {
  const { appId, pageId, blockId } = place;
  const where = [appId, pageId, blockId, hashEditSecret(secret)];
  const { rows: holds } = await client.query<{ held: Held | PublicRefused }>(
    "SELECT app.hold_app_own_entry_public($1, $2, $3, $4, $5::uuid[]) AS held",
    [...where, linkedBy(values)],
  );
  const { held } = holds[0]!;
  if ("refused" in held) throw new Refusal({ status: held.refused });
  const fields = held.fields
    .filter(({ asked }) => asked !== null)
    .map(({ id }) => id);
  if (!isStateOf(state, place, hashEditSecret(secret), fields, held.values)) {
    const now = await selectOwnEntry(client, place, secret);
    throw new Refusal(
      now
        ? {
            status: "conflict",
            entry: {
              ...{ values: now.values, until: now.until, closed: false },
              state: markFields(place, secret, now.fields, now.values),
            } satisfies OwnEntry,
          }
        : { status: "not_found" },
    );
  }
  const checked = checkOwnChange(held, held.values, values);
  if (checked.status !== "ok") throw new Refusal(checked);
  if (isSame([checked.values, checked.links], [{}, {}])) return;

  const { rows } = await client.query<{
    result: Sent | PublicRefused | LinkRefused;
  }>(
    "SELECT app.change_app_own_entry_public($1, $2, $3, $4, $5::jsonb, $6::jsonb) AS result",
    [...where, JSON.stringify(checked.values), JSON.stringify(checked.links)],
  );
  const { result } = rows[0]!;
  if ("refused" in result) {
    throw new Refusal(
      "field" in result
        ? { status: "invalid_value", fieldId: result.field }
        : { status: result.refused },
    );
  }
  const { changes, sources } = result;
  if (changes.length === 0) return;
  await keepAppResults(client, "_public", appId, sources);
  await client.query("SELECT app.finish_app_form_public($1, $2::jsonb)", [
    appId,
    JSON.stringify(changes),
  ]);
}

/**
 * Changes what differs. It has the same protection and limits as sending the form, and a change counts like an entry,
 * because it sets off rules in the same way. The same request gets the same answer again and changes nothing more.
 */
export async function changeOwnEntry(
  place: AppFormPlace,
  change: OwnEntryChange,
  request: PublicFormRequest,
): Promise<ChangeOwnEntryResult> {
  if (!isAppPlace(place) || !isEditSecret(change.secret)) {
    return { status: "not_found" };
  }
  const sent = { status: "sent" as const };
  return sendProtected<ChangeOwnEntryResult>(
    place,
    purposeOf("app-own-entry", place),
    change,
    request,
    {
      async write(client) {
        await write(client, place, change);
        return sent;
      },
      again: async () => sent,
      pretend: () => sent,
    },
  );
}

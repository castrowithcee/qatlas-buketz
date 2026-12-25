import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import {
  checkValues,
  type CheckedField,
  type Rules,
} from "@/lib/bases/entries";
import {
  calculateSources,
  queueCalculation,
} from "@/lib/bases/formula-results";
import type { FormulaSources } from "@/lib/bases/formula-values";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import type { FieldValues } from "@/lib/fields/values";
import { recordChanges } from "@/lib/sync";
import { isAppPlace, type AppPlace } from "./entries";
import { MAX_FORM_CHOICES } from "./format";

/**
 * Forms of an app: sending one adds an entry for somebody who needs no right in the base. The published app alone says
 * where it goes, which fields it takes and which fixed values come with it, see app.hold_app_form. Those stay here:
 * nothing that is answered tells of them, of the entry or of a field that the form does not ask for.
 */

export type AppFormPlace = AppPlace & { blockId: string };

export type SendAppFormResult =
  | { status: "sent" }
  /** forbidden: the account only reads in this app, for now or at all. */
  | { status: "not_found" | "forbidden" }
  /** Of a field that was sent, or of one that the form asks for. */
  | { status: "invalid_value"; fieldId: string; message: string }
  /** The table takes no entry of this form, whatever is filled in. */
  | { status: "unavailable" };

type Refused = { refused: "not_found" | "forbidden" };
export type FormRules = {
  /** With asked those that the form asks for, and whether it requires them. */
  fields: (CheckedField & { asked: boolean | null })[];
  options: Record<string, string[]>;
  /** Those that defaults of the table name and that are still there. */
  accounts: string[];
  presets: FieldValues;
};
type Sent = {
  workspaceId: string;
  baseId: string;
  changes: { id: string; version: number }[];
  sources: FormulaSources[] | null;
};

/** The same for a fixed value, any other field of the table and one that does not exist. */
const NOT_ASKED = "Not a field of this form.";
const NOT_SELF = "Expected the id of your own account.";
const REQUIRED = "The field is required.";
const NOT_OFFERED =
  "Expected only ids of entries that can be chosen in this field.";

/** The checked values and links of a new entry, or why it cannot be sent. */
export function checkForm(
  { fields, options, accounts, presets }: FormRules,
  values: Record<string, unknown>,
  accountId: string,
):
  | { status: "ok"; values: FieldValues; links: Record<string, string[]> }
  | Extract<SendAppFormResult, { status: "invalid_value" | "unavailable" }> {
  const invalid = (fieldId: string, message: string) => ({
    status: "invalid_value" as const,
    fieldId,
    message,
  });
  const asked = new Map(
    fields.filter((field) => field.asked !== null).map((it) => [it.id, it]),
  );
  for (const [key, value] of Object.entries(values)) {
    const field = asked.get(key.toLowerCase());
    if (!field) return invalid(key, NOT_ASKED);
    const isSelf =
      typeof value === "string" && value.toLowerCase() === accountId;
    if (field.type === "person" && value !== null && !isSelf) {
      return invalid(key, NOT_SELF);
    }
  }
  const rules: Rules = {
    fields: new Map(
      fields.map((field) => [
        field.id,
        // What the form requires no default fills. A link is looked at below.
        field.asked && field.type !== "link"
          ? { ...field, required: true, defaultValue: null }
          : field,
      ]),
    ),
    optionIds: new Map(
      Object.entries(options).map(([id, known]) => [id, new Set(known)]),
    ),
    accountIds: new Set([accountId, ...accounts]),
  };
  const checked = checkValues(rules, { ...values, ...presets });
  if (checked.status === "invalid_value") {
    return asked.has(checked.fieldId.toLowerCase())
      ? checked
      : { status: "unavailable" };
  }
  if (checked.status !== "ok") throw new Error("Only values are checked");
  const { links } = checked;
  const missing = [...asked.values()].find(
    ({ id, type, asked: required }) =>
      type === "link" && required && !links[id]?.length,
  );
  return missing
    ? invalid(missing.id, REQUIRED)
    : { status: "ok", values: checked.values, links };
}

/** Adds an entry with the values by field id and with what the form itself says. */
export function sendAppForm(
  actor: Actor,
  place: AppFormPlace,
  values: Record<string, unknown>,
): Promise<SendAppFormResult> {
  if (!isAppPlace(place)) return Promise.resolve({ status: "not_found" });
  const { appId, pageId, blockId } = place;
  const where = [appId, pageId, blockId];
  return withActingAccount<SendAppFormResult>(actor, async (client) => {
    const named = Object.values(values).flat();
    const linked = named.filter(
      (id) => typeof id === "string" && UUID.test(id),
    );
    const { rows: holds } = await client.query<{ held: FormRules | Refused }>(
      "SELECT app.hold_app_form($1, $2, $3, $4::uuid[]) AS held",
      [...where, linked],
    );
    const { held } = holds[0]!;
    if ("refused" in held) return { status: held.refused };
    const checked = checkForm(held, values, actor.accountId.toLowerCase());
    if (checked.status !== "ok") return checked;

    const { rows } = await client.query<{
      result: Sent | Refused | { refused: "link"; field: string };
    }>(
      "SELECT app.send_app_form($1, $2, $3, $4, $5::jsonb, $6::jsonb) AS result",
      [
        ...where,
        randomUUID(),
        JSON.stringify(checked.values),
        JSON.stringify(checked.links),
      ],
    );
    const { result } = rows[0]!;
    if ("refused" in result) {
      return result.refused === "link"
        ? {
            status: "invalid_value",
            fieldId: result.field,
            message: NOT_OFFERED,
          }
        : { status: result.refused };
    }
    const { workspaceId, baseId, changes, sources } = result;
    const calculated = await calculateSources(
      sources ?? [],
      (tableId, revision, results) =>
        client.query(
          "SELECT app.keep_app_results($1, $2, $3, $4::jsonb) AS written",
          [appId, tableId, revision, results],
        ),
    );
    for (const { tableId, isAll } of calculated) {
      if (!isAll) await queueCalculation(client, tableId, "0 seconds");
    }
    await recordChanges(
      client,
      {
        workspaceId,
        projectId: baseId,
        objectType: "base_entry",
        kind: "upsert",
      },
      changes,
    );
    return { status: "sent" };
  });
}

/** An entry of the table that a link leads to. */
export type AppFormChoice = { id: string; name: string | null };
export type AppFormChoicesResult =
  | {
      status: "ok";
      choices: AppFormChoice[];
      /** There are others beyond the limit. */
      more: boolean;
    }
  | { status: "not_found" | "forbidden" };

/** What a link in a form can be set to, by the text in the names. not_found also for a field that is none there. */
export function listAppFormChoices(
  actor: Actor,
  place: AppFormPlace,
  fieldId: string,
  { q, limit = MAX_FORM_CHOICES }: { q?: string; limit?: number },
): Promise<AppFormChoicesResult> {
  if (!isAppPlace(place) || !UUID.test(fieldId)) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<AppFormChoicesResult>(actor, async (client) => {
    const { rows } = await client.query<{
      found: Refused | { choices: AppFormChoice[]; more: boolean };
    }>("SELECT app.app_form_choices($1, $2, $3, $4, $5, $6) AS found", [
      place.appId,
      place.pageId,
      place.blockId,
      fieldId.toLowerCase(),
      q?.trim() || null,
      limit,
    ]);
    const { found } = rows[0]!;
    return "refused" in found
      ? { status: found.refused }
      : { status: "ok", ...found };
  });
}

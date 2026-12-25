import { createHmac } from "node:crypto";
import { readAuthSecret } from "@/lib/auth/config";
import type { AppPlace, AppValue } from "./entries";
import type { AppFormChoice } from "./forms";

/**
 * What an entry of an app was like when somebody read it: a mark for each field that the account can change there, made
 * from the value that is told alone. So it tells nothing else, also not that something else was changed, and a change of
 * one field says nothing against one of another.
 */

const MARK_LENGTH = 8;

/** What is chosen, whatever it is called. */
export const chosen = (value?: ToldValue | AppFormChoice): unknown =>
  Array.isArray(value)
    ? value.map((one) => chosen(one))
    : typeof value === "object"
      ? value.id
      : (value ?? null);

/** A link is told with the ids of its entries where it can be changed. */
export type ToldValue = AppValue | (AppValue | AppFormChoice)[];
export type ToldValues = Record<string, ToldValue>;

function markOf(
  { appId, pageId, blockId }: AppPlace,
  entryId: string,
  fieldId: string,
  values: ToldValues,
): string {
  const marked = [
    ...["app entry", appId.toLowerCase(), pageId, blockId],
    ...[entryId.toLowerCase(), fieldId, chosen(values[fieldId])],
  ];
  return createHmac("sha256", readAuthSecret())
    .update(JSON.stringify(marked))
    .digest("base64url")
    .slice(0, MARK_LENGTH);
}

export const stateOf = (
  place: AppPlace,
  entryId: string,
  fieldIds: string[],
  values: ToldValues,
): string => fieldIds.map((id) => markOf(place, entryId, id, values)).join("");

/** Whether the fields still have the values that the state was made from. */
export function isStateOf(
  state: string,
  place: AppPlace,
  entryId: string,
  fieldIds: string[],
  values: ToldValues,
): boolean {
  const marks = new Set(state.match(/.{1,8}/gs));
  return fieldIds.every((id) => marks.has(markOf(place, entryId, id, values)));
}

"use server";

import { z } from "zod";
import {
  countEntriesWithoutAccount,
  deleteEntriesWithoutAccount,
  type CountWithoutAccountResult,
  type WithoutAccountQuery,
} from "@/lib/bases";
import {
  placeSchema,
  targetAt,
  whyNot,
  type Place,
} from "../../../entry-target";

/** Counts what was added to a table without an account and deletes it together. The operations check every right. */

export type Refused = { status: "refused"; message: string };
const refused = (message: string): Refused => ({ status: "refused", message });
const NO_TABLE =
  "Diese Tabelle gibt es hier nicht mehr, oder du bist nicht mehr angemeldet. Lade die Seite neu.";

const querySchema = z.object({
  appId: z.guid().optional(),
  since: z.string().max(40).optional(),
});
const untilSchema = querySchema.extend({ until: z.string().max(40) });

/** The table with what is asked of it, null for whoever is signed out or does not see its base. */
async function begin<T>(place: Place, schema: z.ZodType<T>, query: T) {
  const at = placeSchema.safeParse(place);
  const asked = schema.safeParse(query);
  if (!at.success || !asked.success) return null;
  const found = await targetAt(at.data);
  return typeof found === "string" ? null : { ...found, asked: asked.data };
}

export async function countWithoutAccountAction(
  place: Place,
  query: WithoutAccountQuery,
): Promise<Extract<CountWithoutAccountResult, { status: "ok" }> | Refused> {
  const found = await begin(place, querySchema, query);
  if (!found) return refused(NO_TABLE);
  const { who, baseId, tableId, asked } = found;
  const counted = await countEntriesWithoutAccount(who, baseId, tableId, asked);
  return counted.status === "ok" ? counted : refused(NO_TABLE);
}

/** Only a part of them, see deleteEntriesWithoutAccount. */
export async function deleteWithoutAccountAction(
  place: Place,
  query: WithoutAccountQuery & { until: string },
): Promise<{ status: "deleted"; count: number; more: boolean } | Refused> {
  const found = await begin(place, untilSchema, query);
  if (!found) return refused(NO_TABLE);
  const { who, baseId, tableId, asked } = found;
  const part = await deleteEntriesWithoutAccount(who, baseId, tableId, asked);
  if (part.status === "deleted") return part;
  return refused(part.status === "not_found" ? NO_TABLE : whyNot(part.status));
}

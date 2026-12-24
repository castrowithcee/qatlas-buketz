import { setTimeout } from "node:timers/promises";
import type { PoolClient } from "pg";
import { withTransaction } from "@/lib/db";
import {
  conversionPlanner,
  type ExistingOption,
} from "@/lib/fields/conversion-rules";
import type { BaseFieldType, FieldValue } from "@/lib/fields/value";
import { enqueueAfterChange } from "@/lib/jobs";
import { muteWebhooks } from "@/lib/webhooks";
import { calculateAndKeep } from "./formula-results";

/**
 * Converts the values of a field after convertBaseField gave it another type. Which entries are done
 * stands at the entries alone, so a job that dies or runs twice neither repeats nor leaves out anything,
 * and what somebody writes meanwhile stays. The database adds the jobs, see app.queue_base_conversion.
 * It acts for no account.
 */

export const BASE_CONVERSION_JOB = "bases.convert";

/** Entries per transaction. */
const PART = 500;
/** What one transaction spends on their formulas at most, because writers wait for what it has locked. */
const FORMULAS_MS = 500;
/** Then another job goes on, so that other tables get their turn. */
const RUN_MS = 60_000;
/** Between two changes that tell open pages how far it is. */
const TELL_MS = 5_000;
/** Before another round when somebody has locked all that is left. */
const PAUSE_MS = 200;

type Place = { revision: number; id: string };
const START: Place = {
  revision: -1,
  id: "00000000-0000-0000-0000-000000000000",
};
type Held = {
  from: BaseFieldType;
  to: BaseFieldType;
  options: ExistingOption[];
  /** How many more values may be lost. */
  mayEmpty: number;
  entries: (Place & { value: Exclude<FieldValue, null> })[];
};
type Part =
  /** Another worker converts the field. */
  | "busy"
  /** Nobody converts it any more. */
  | "over"
  | {
      converted: number;
      /** Values that would be lost although nobody confirmed that. They stay. */
      refused: number;
      /** Null when nothing is behind the place. */
      last: Place | null;
    };

/** Converts the next part behind a place. */
export async function convertPart(
  client: PoolClient,
  fieldId: string,
  after: Place = START,
  most = PART,
): Promise<Part> {
  const { rows } = await client.query<{ held: Held | { from?: never } | null }>(
    "SELECT app.hold_base_conversion($1, $2, $3, $4) AS held",
    [fieldId, after.revision, after.id, most],
  );
  const { held } = rows[0]!;
  if (!held) return "busy";
  if (!held.from) return "over";
  const { convert } = conversionPlanner(
    held.from,
    held.to,
    held.options,
    () => {
      throw new Error("The conversion began without one of its options");
    },
  );
  let { mayEmpty } = held;
  let refused = 0;
  const results: { id: string; value: FieldValue }[] = [];
  for (const { id, value } of held.entries) {
    const result = convert(value);
    if (result) results.push({ id, value: result.value });
    else if (mayEmpty-- > 0) results.push({ id, value: null });
    else refused++;
  }
  if (results.length > 0) {
    // Nobody edits the entries, they only read differently.
    await muteWebhooks(client);
    await client.query("SELECT app.keep_base_conversion($1, $2::jsonb)", [
      fieldId,
      JSON.stringify(results),
    ]);
    const ids = results.map(({ id }) => id);
    await calculateAndKeep(client, ids, FORMULAS_MS);
    await client.query("SELECT app.record_base_conversion($1, $2::uuid[])", [
      fieldId,
      ids,
    ]);
  }
  return {
    converted: results.length,
    refused,
    last: held.entries.at(-1) ?? null,
  };
}

/** The job BASE_CONVERSION_JOB. */
export async function convertValues(
  payload: unknown,
  _lastAttempt: boolean,
  stopping: () => boolean,
): Promise<void> {
  const { fieldId } = payload as { fieldId: string };
  const end = Date.now() + RUN_MS;
  let toldAt = Date.now();
  const goOnLater = (after: string) =>
    withTransaction((client) =>
      enqueueAfterChange(
        client,
        BASE_CONVERSION_JOB,
        fieldId,
        { fieldId },
        { after, latest: after },
      ),
    );
  for (;;) {
    let converted = 0;
    let refused = 0;
    for (let after: Place | null = START; after;) {
      if (stopping() || Date.now() > end) return goOnLater("0 seconds");
      const place: Place = after;
      const part = await withTransaction((client) =>
        convertPart(client, fieldId, place),
      );
      if (part === "busy") return goOnLater("10 seconds");
      if (part === "over") return;
      converted += part.converted;
      refused += part.refused;
      after = part.last;
      if (part.converted > 0 && Date.now() - toldAt > TELL_MS) {
        await withTransaction((client) =>
          client.query("SELECT app.record_base_conversion($1, '{}')", [
            fieldId,
          ]),
        );
        toldAt = Date.now();
      }
    }
    // Entries that somebody has locked, and those that a change has moved to the front, get another round.
    const isStuck = converted === 0 && refused > 0;
    const { rows } = await withTransaction((client) =>
      client.query<{ over: boolean }>(
        "SELECT app.end_base_conversion($1, $2) AS over",
        [fieldId, isStuck],
      ),
    );
    if (rows[0]!.over || isStuck) return;
    if (converted === 0) await setTimeout(PAUSE_MS);
  }
}

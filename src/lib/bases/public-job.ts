import { query } from "@/lib/db";
import { openSnapshot } from "@/lib/db/snapshot";
import { makePublicContent, type MadePublicContent } from "./public-content";
import type { PublicBaseDefinition } from "./public-rules";

/**
 * What the worker does for the bases on public pages. Which of them wait stands in the database, see
 * app.take_public_base: no job, because whoever writes an entry would then wait for everybody else who does.
 */

type Taken = {
  id: string;
  claim: string;
  baseId: string;
  accountId: string;
  definition: PublicBaseDefinition;
};

/** Makes the content of the next one that waits and tells whether there was any. */
export async function makeNextPublicBase(): Promise<boolean> {
  const { rows } = await query<Taken>(
    `SELECT id, claim, base_id AS "baseId", account_id AS "accountId", definition FROM app.take_public_base()`,
  );
  const taken = rows[0];
  if (!taken) return false;
  const actor = { accountId: taken.accountId };
  const opened = await openSnapshot(actor, []);
  // It is taken again once the claim has run out.
  if (opened.status === "busy") return true;
  // What failed shows nothing, not what stood there before.
  let made: MadePublicContent = { content: null, again: "1 minute" };
  try {
    made = await opened.snapshot.run(() =>
      makePublicContent(actor, taken.baseId, taken.definition),
    );
  } finally {
    await opened.snapshot.close();
    await query(
      "SELECT app.keep_public_base($1, $2, $3::jsonb, $4::interval)",
      [
        taken.id,
        taken.claim,
        made.content && JSON.stringify(made.content),
        made.again,
      ],
    );
  }
  return true;
}

/** Ends those whose publisher no longer manages the page or the base. */
export const endInvalidPublicBases = async (): Promise<void> => {
  await query("SELECT app.end_invalid_public_bases()");
};

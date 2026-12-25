import { createHash, createHmac, hkdfSync } from "node:crypto";
import type { PoolClient } from "pg";
import { readAuthSecret } from "@/lib/auth/config";
import type { ToldValues } from "./entry-state";
import type { AppFormPlace } from "./forms";

/**
 * The secret with which somebody without an account changes what they have sent. It is told in the answer to that alone
 * and is stored as a hash. It is never put into a log, an error or an address that a server gets.
 */

export type EditLink = {
  secret: string;
  /** Until when it lasts, ISO 8601 in UTC. */
  until: string;
};

const SECRET = /^[\w-]{43}$/;
export const isEditSecret = (secret: string) => SECRET.test(secret);

/**
 * Made from the mark of the request, in which the challenge is a random part, with a key that nothing else uses. So the
 * same request, sent once more because its answer was lost, gets the same link again although nobody has kept it.
 */
export const editSecretOf = (mark: string): string =>
  createHmac(
    "sha256",
    Buffer.from(hkdfSync("sha256", readAuthSecret(), "", "app edit link", 32)),
  )
    .update(mark)
    .digest("base64url");

export const hashEditSecret = (secret: string): string =>
  createHash("sha256").update(secret).digest("hex");

const toIso = (time: string) => new Date(time).toISOString();

/** For the entry that this transaction has added. Null where the app gives no link. */
export async function keepEditLink(
  client: PoolClient,
  { appId, pageId, blockId }: AppFormPlace,
  entryId: string,
  secret: string,
): Promise<EditLink | null> {
  const { rows } = await client.query<{ until: string | null }>(
    "SELECT app.keep_app_edit_link_public($1, $2, $3, $4, $5)::text AS until",
    [appId, pageId, blockId, entryId, hashEditSecret(secret)],
  );
  const { until } = rows[0]!;
  return until === null ? null : { secret, until: toIso(until) };
}

/** What a link opens. Null for every one that opens nothing in this form, whatever the reason. */
export async function selectOwnEntry(
  client: PoolClient,
  { appId, pageId, blockId }: AppFormPlace,
  secret: string,
): Promise<{ fields: string[]; values: ToldValues; until: string } | null> {
  const { rows } = await client.query<{
    found: { fields: string[]; values: ToldValues; until: string } | null;
  }>("SELECT app.app_own_entry_public($1, $2, $3, $4) AS found", [
    ...[appId, pageId, blockId],
    hashEditSecret(secret),
  ]);
  const found = rows[0]?.found;
  return found ? { ...found, until: toIso(found.until) } : null;
}

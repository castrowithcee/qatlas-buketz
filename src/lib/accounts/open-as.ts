import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { DEFAULT_OPEN_AS, OPEN_AS, type OpenAs } from "./open-as-rules";

export function getOpenAs(actor: Actor): Promise<OpenAs> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ openAs: OpenAs }>(
      `SELECT open_as AS "openAs" FROM account_open_as WHERE account_id = $1`,
      [actor.accountId],
    );
    return rows[0]?.openAs ?? DEFAULT_OPEN_AS;
  });
}

/** False for a value that there is not. */
export async function setOpenAs(
  actor: Actor,
  openAs: unknown,
): Promise<boolean> {
  if (!(OPEN_AS as readonly unknown[]).includes(openAs)) return false;
  await withActingAccount(actor, (client) =>
    client.query(
      `INSERT INTO account_open_as (account_id, open_as) VALUES ($1, $2)
       ON CONFLICT (account_id) DO UPDATE SET open_as = excluded.open_as`,
      [actor.accountId, openAs],
    ),
  );
  return true;
}

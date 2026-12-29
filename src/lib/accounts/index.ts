import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";

export type Account = { id: string; name: string; email: string };

/** The acting account itself; null if it no longer exists. */
export function getAccount(actor: Actor): Promise<Account | null> {
  return withActingAccount(actor, async (client) => {
    const result = await client.query<Account>(
      // An agent of a workspace has no address.
      "SELECT id, name, CASE WHEN is_agent THEN '' ELSE email END AS email FROM auth_user WHERE id = $1",
      [actor.accountId],
    );
    return result.rows[0] ?? null;
  });
}

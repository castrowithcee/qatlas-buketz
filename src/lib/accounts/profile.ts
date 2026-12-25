import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";

export const ACCOUNT_NAME_MAX_LENGTH = 200;

/** Renames the acting account. False for a name that is empty, too long or holds control characters. */
export async function renameAccount(
  actor: Actor,
  entered: string,
): Promise<boolean> {
  const name = entered.trim();
  if (!name || name.length > ACCOUNT_NAME_MAX_LENGTH || /\p{Cc}/u.test(name)) {
    return false;
  }
  await withActingAccount(actor, (client) =>
    client.query(
      "UPDATE auth_user SET name = $2, updated_at = now() WHERE id = $1",
      [actor.accountId, name],
    ),
  );
  return true;
}

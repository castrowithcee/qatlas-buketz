import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { isPhoneBar } from "./phone-bar-rules";

/** False for a value that cannot be kept. `known` are the areas that there are. */
export async function setPhoneBar(
  actor: Actor,
  areas: unknown,
  known: readonly string[],
): Promise<boolean> {
  if (!isPhoneBar(areas, known)) return false;
  await withActingAccount(actor, (client) =>
    client.query(
      `INSERT INTO account_phone_bar (account_id, areas) VALUES ($1, $2)
       ON CONFLICT (account_id) DO UPDATE SET areas = excluded.areas`,
      [actor.accountId, areas],
    ),
  );
  return true;
}

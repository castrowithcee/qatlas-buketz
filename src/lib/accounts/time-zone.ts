import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { DEFAULT_TIME_ZONE } from "./time-zone-rules";

/** Whether this is a zone the app can show. The database checks on its own whether it knows it. */
function isZoneName(name: string): boolean {
  if (!/^[A-Za-z0-9_+/-]{1,64}$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export function getTimeZone(actor: Actor): Promise<string> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ timeZone: string }>(
      `SELECT time_zone AS "timeZone" FROM account_time_zone WHERE account_id = $1`,
      [actor.accountId],
    );
    return rows[0]?.timeZone ?? DEFAULT_TIME_ZONE;
  });
}

/**
 * chosen: the person picked it, otherwise the browser tells it, which does not replace a choice.
 * False for a name that app or database do not know.
 */
export async function setTimeZone(
  actor: Actor,
  timeZone: string,
  chosen: boolean,
): Promise<boolean> {
  if (!isZoneName(timeZone)) return false;
  return withActingAccount(actor, async (client) => {
    const known = await client.query(
      "SELECT 1 FROM pg_timezone_names WHERE name = $1",
      [timeZone],
    );
    if (!known.rowCount) return false;
    await client.query(
      `INSERT INTO account_time_zone AS z (account_id, time_zone, chosen) VALUES ($1, $2, $3)
       ON CONFLICT (account_id) DO UPDATE SET time_zone = excluded.time_zone, chosen = excluded.chosen
       WHERE excluded.chosen OR NOT z.chosen`,
      [actor.accountId, timeZone, chosen],
    );
    return true;
  });
}

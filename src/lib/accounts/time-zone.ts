import type { Actor } from "@/lib/auth/actor";
import type { PoolClient } from "pg";
import { withActingAccount } from "@/lib/db";
import { DEFAULT_TIME_ZONE } from "./time-zone-rules";

/** Whether this is a zone the app can show. */
function isZoneName(name: string): boolean {
  if (!/^[A-Za-z0-9_+/-]{1,64}$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** Whether app and database both know the zone. */
export const isTimeZone = async (
  client: PoolClient,
  name: string,
): Promise<boolean> =>
  isZoneName(name) &&
  (
    await client.query("SELECT 1 FROM pg_timezone_names WHERE name = $1", [
      name,
    ])
  ).rowCount === 1;

/** Within a transaction of the account. */
export async function readTimeZone(
  client: PoolClient,
  accountId: string,
): Promise<string> {
  const { rows } = await client.query<{ timeZone: string }>(
    `SELECT time_zone AS "timeZone" FROM account_time_zone WHERE account_id = $1`,
    [accountId],
  );
  return rows[0]?.timeZone ?? DEFAULT_TIME_ZONE;
}

export const getTimeZone = (actor: Actor): Promise<string> =>
  withActingAccount(actor, (client) => readTimeZone(client, actor.accountId));

/**
 * chosen: the person picked it, otherwise the browser tells it, which does not replace a choice.
 * False for a name that app or database do not know.
 */
export async function setTimeZone(
  actor: Actor,
  timeZone: string,
  chosen: boolean,
): Promise<boolean> {
  return withActingAccount(actor, async (client) => {
    if (!(await isTimeZone(client, timeZone))) return false;
    await client.query(
      `INSERT INTO account_time_zone AS z (account_id, time_zone, chosen) VALUES ($1, $2, $3)
       ON CONFLICT (account_id) DO UPDATE SET time_zone = excluded.time_zone, chosen = excluded.chosen
       WHERE excluded.chosen OR NOT z.chosen`,
      [actor.accountId, timeZone, chosen],
    );
    return true;
  });
}

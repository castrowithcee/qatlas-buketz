import type { PoolClient } from "pg";
import { readTimeZone } from "@/lib/accounts/time-zone";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { DEFAULT_QUIET_HOURS, type QuietHours } from "./quiet-hours-rules";

export * from "./quiet-hours-rules";

/** The time zone is that of the account and only told along. */
export type OwnQuietHours = QuietHours & { timeZone: string };

async function select(
  client: PoolClient,
  accountId: string,
): Promise<OwnQuietHours> {
  const { rows } = await client.query<QuietHours>(
    `SELECT enabled, days, to_char(starts_at, 'HH24:MI') AS "from", to_char(ends_at, 'HH24:MI') AS until
       FROM notification_quiet_hours WHERE account_id = $1`,
    [accountId],
  );
  return {
    ...(rows[0] ?? DEFAULT_QUIET_HOURS),
    timeZone: await readTimeZone(client, accountId),
  };
}

/** When no phone of the account is told anything. */
export const getQuietHours = (actor: Actor): Promise<OwnQuietHours> =>
  withActingAccount(actor, (client) => select(client, actor.accountId));

/** Replaces them. What waits for the end of the earlier ones still goes out then. */
export function setQuietHours(
  actor: Actor,
  { enabled, days, from, until }: QuietHours,
): Promise<OwnQuietHours> {
  return withActingAccount(actor, async (client) => {
    await client.query(
      `INSERT INTO notification_quiet_hours (account_id, enabled, days, starts_at, ends_at)
       VALUES ($1, $2, $3::smallint[], $4, $5)
       ON CONFLICT (account_id) DO UPDATE SET
         enabled = excluded.enabled, days = excluded.days, starts_at = excluded.starts_at, ends_at = excluded.ends_at`,
      [
        actor.accountId,
        enabled,
        [...new Set(days)].sort((a, b) => a - b),
        from,
        until,
      ],
    );
    return select(client, actor.accountId);
  });
}

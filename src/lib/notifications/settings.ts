import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  NOTIFICATION_EVENTS,
  type NotificationEvent,
  type NotificationSetting,
  type ToldEvent,
} from "./rules";

/**
 * What an account wants to hear of in the app and on its phone. Personal. Only what differs from the
 * default is stored, and app.route_notification reads it when something happens.
 */

/** For every event, or for some, in the order of NOTIFICATION_EVENTS. */
export function getNotificationSettings<
  Event extends ToldEvent = NotificationEvent,
>(
  actor: Actor,
  events: readonly Event[] = NOTIFICATION_EVENTS as readonly ToldEvent[] as readonly Event[],
): Promise<NotificationSetting<Event>[]> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<NotificationSetting<Event>>(
      `SELECT e.event, c.in_app AS "inApp", c.on_phone AS "onPhone"
         FROM unnest($2::text[]) WITH ORDINALITY AS e (event, place)
        CROSS JOIN LATERAL app.notification_channels($1::uuid, e.event) c
        ORDER BY e.place`,
      [actor.accountId, events],
    );
    return rows;
  });
}

/** Changes one switch or both and returns what counts now. */
export function setNotificationSetting(
  actor: Actor,
  event: NotificationEvent,
  change: { inApp?: boolean; onPhone?: boolean },
): Promise<NotificationSetting> {
  return withActingAccount(actor, async (client) => {
    await client.query(
      `INSERT INTO notification_setting AS s (account_id, event, in_app, on_phone)
       SELECT $1::uuid, $2::text, NULLIF($3::boolean, d.in_app), NULLIF($4::boolean, d.on_phone)
         FROM app.notification_default($2::text) d
       ON CONFLICT (account_id, event) DO UPDATE SET
         in_app = CASE WHEN $3::boolean IS NULL THEN s.in_app ELSE excluded.in_app END,
         on_phone = CASE WHEN $4::boolean IS NULL THEN s.on_phone ELSE excluded.on_phone END`,
      [actor.accountId, event, change.inApp ?? null, change.onPhone ?? null],
    );
    await client.query(
      `DELETE FROM notification_setting
        WHERE account_id = $1 AND event = $2 AND in_app IS NULL AND on_phone IS NULL`,
      [actor.accountId, event],
    );
    const { rows } = await client.query<NotificationSetting>(
      `SELECT $2::text AS event, c.in_app AS "inApp", c.on_phone AS "onPhone"
         FROM app.notification_channels($1::uuid, $2::text) c`,
      [actor.accountId, event],
    );
    return rows[0]!;
  });
}

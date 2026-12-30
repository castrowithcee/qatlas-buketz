import type { PoolClient } from "pg";
import { readTimeZone } from "@/lib/accounts/time-zone";
import type { Actor } from "@/lib/auth/actor";
import { COLORS, type Color } from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import { consumeRateLimit } from "@/lib/rate-limit";
import { cleanText } from "@/lib/reader/protocol";
import { addMonths, dayNumber, monthOf } from "@/lib/tasks/calendar-days";
import { instant } from "@/lib/tasks/sql";
import {
  hashCalendarAddress,
  normalizeCalendarAddress,
  sealCalendarAddress,
  unsealCalendarAddress,
} from "./other-address";
import { enqueueCalendarMonths, enqueueCalendarSync } from "./other-jobs";
import {
  MAX_ASKED_MONTHS,
  MAX_SHOWN_DATES,
  MAX_SHOWN_DAYS,
  OTHER_CALENDAR_NAME_MAX,
  OTHER_CALENDAR_RATE_LIMIT,
  usualMonths,
  type OtherCalendarError,
} from "./other-rules";

/**
 * Calendars of others that a person shows beside its tasks. Only the person itself has anything to do with them, in
 * person and never with a token. Nothing here fetches or works out anything: that is up to the worker.
 *
 * Several people can have the same calendar without learning of each other. So everything told here is what the entry of
 * the person has been through: a new one always waits for a fetch of its own, and a month that nobody but somebody else
 * has looked at counts as not worked out yet.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OtherCalendar = {
  id: string;
  name: string;
  color: Color;
  shown: boolean;
  /** All that is told of the address. Null when it can no longer be opened. */
  host: string | null;
  /** The person waits for a comparison: it has just entered the calendar or asked for one. */
  syncing: boolean;
  /** When it last worked. Null until the first time, and until then there are no dates. */
  syncedAt: string | null;
  /** Why the last comparison failed. The dates of the one before stay. */
  error: OtherCalendarError | null;
  /** It failed for so long that only asking for a comparison starts it again. */
  paused: boolean;
};

/** Only the person itself, with a session. */
function inPerson(actor: Actor): void {
  if (actor.tokenId !== undefined) {
    throw new Error("Calendars of others are only for the person itself");
  }
}

async function select(
  client: PoolClient,
  accountId: string,
  id: string | null = null,
): Promise<OtherCalendar[]> {
  const { rows } = await client.query<
    Omit<OtherCalendar, "host"> & { hash: string; sealed: Buffer }
  >(
    `SELECT o.id, o.name, o.color, o.shown, o.requested_at IS NOT NULL AS syncing,
            ${instant("o.synced_at")} AS "syncedAt", o.error, o.next_sync_at IS NULL AS paused,
            s.address_hash AS hash, s.address_sealed AS sealed
       FROM other_calendar o JOIN calendar_source s ON s.id = o.source_id
      WHERE o.account_id = $1 AND ($2::uuid IS NULL OR o.id = $2::uuid)
      ORDER BY lower(o.name), o.id`,
    [accountId, id],
  );
  return rows.map(({ hash, sealed, ...calendar }) => {
    const address = unsealCalendarAddress(sealed, hash);
    return { ...calendar, host: address && new URL(address).host };
  });
}

/** By name. */
export function listOtherCalendars(actor: Actor): Promise<OtherCalendar[]> {
  inPerson(actor);
  return withActingAccount(actor, (client) => select(client, actor.accountId));
}

type Limited = { status: "limited"; retryAfter: number };
type Invalid = { status: "invalid"; field: "name" | "address" | "color" };

/** Within the transaction, so that a refused request does not count. */
async function countFetch(
  client: PoolClient,
  actor: Actor,
): Promise<Limited | null> {
  const { allowed, retryAfter } = await consumeRateLimit(
    `${actor.accountId}|/calendars`,
    OTHER_CALENDAR_RATE_LIMIT,
    Date.now(),
    1,
    client,
  );
  return allowed ? null : { status: "limited", retryAfter };
}

const nameOf = (input: string) => cleanText(input).trim();
const isName = (name: string) =>
  name !== "" && [...name].length <= OTHER_CALENDAR_NAME_MAX;
const isColor = (color: string) =>
  (COLORS as readonly string[]).includes(color);

export type AddOtherCalendarResult =
  | { status: "added"; calendar: OtherCalendar }
  | Invalid
  /** The person has this calendar already. */
  | { status: "exists" }
  /** It has MAX_OTHER_CALENDARS. */
  | { status: "limit_reached" }
  | Limited;

/** Enters a calendar. Its dates come with the first fetch, which starts at once. */
export function addOtherCalendar(
  actor: Actor,
  input: { name: string; address: string; color: string },
): Promise<AddOtherCalendarResult> {
  inPerson(actor);
  const name = nameOf(input.name);
  const address = normalizeCalendarAddress(input.address);
  const field = !isName(name)
    ? "name"
    : address === null
      ? "address"
      : !isColor(input.color)
        ? "color"
        : null;
  if (field) return Promise.resolve({ status: "invalid", field });
  const hash = hashCalendarAddress(address!);
  return withActingAccount(actor, async (client) => {
    const limited = await countFetch(client, actor);
    if (limited) return limited;
    const { rows } = await client.query<{
      calendar: string | null;
      refusal: "exists" | "limit_reached" | null;
    }>("SELECT calendar, refusal FROM app.add_other_calendar($1, $2, $3, $4)", [
      hash,
      sealCalendarAddress(address!, hash),
      name,
      input.color,
    ]);
    const { calendar: id, refusal } = rows[0]!;
    if (refusal) return { status: refusal };
    await startSync(client, id!);
    const [calendar] = await select(client, actor.accountId, id);
    return { status: "added", calendar: calendar! };
  });
}

async function startSync(client: PoolClient, id: string): Promise<void> {
  const { rows } = await client.query<{ sourceId: string }>(
    `SELECT source_id AS "sourceId" FROM other_calendar WHERE id = $1`,
    [id],
  );
  await enqueueCalendarSync(client, rows[0]!.sourceId);
}

export type ChangeOtherCalendarResult =
  | { status: "changed"; calendar: OtherCalendar }
  | Invalid
  | { status: "not_found" };

/** Name, color and whether its dates are shown. */
export function changeOtherCalendar(
  actor: Actor,
  id: string,
  change: { name?: string; color?: string; shown?: boolean },
): Promise<ChangeOtherCalendarResult> {
  inPerson(actor);
  const name = change.name === undefined ? null : nameOf(change.name);
  if (name !== null && !isName(name)) {
    return Promise.resolve({ status: "invalid", field: "name" });
  }
  if (change.color !== undefined && !isColor(change.color)) {
    return Promise.resolve({ status: "invalid", field: "color" });
  }
  if (!UUID.test(id)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    await client.query(
      `UPDATE other_calendar
          SET name = COALESCE($3, name), color = COALESCE($4, color), shown = COALESCE($5::boolean, shown)
        WHERE id = $1 AND account_id = $2`,
      [id, actor.accountId, name, change.color ?? null, change.shown ?? null],
    );
    const [calendar] = await select(client, actor.accountId, id);
    return calendar ? { status: "changed", calendar } : { status: "not_found" };
  });
}

/** False when the person has no such calendar. */
export function removeOtherCalendar(
  actor: Actor,
  id: string,
): Promise<boolean> {
  inPerson(actor);
  if (!UUID.test(id)) return Promise.resolve(false);
  return withActingAccount(actor, async (client) => {
    const removed = await client.query(
      "DELETE FROM other_calendar WHERE id = $1 AND account_id = $2",
      [id, actor.accountId],
    );
    return removed.rowCount === 1;
  });
}

export type SyncOtherCalendarResult =
  | { status: "started"; calendar: OtherCalendar }
  | { status: "not_found" }
  | Limited;

/** Asks for a comparison now, which also starts a paused one again. */
export function syncOtherCalendar(
  actor: Actor,
  id: string,
): Promise<SyncOtherCalendarResult> {
  inPerson(actor);
  if (!UUID.test(id)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const [found] = await select(client, actor.accountId, id);
    if (!found) return { status: "not_found" };
    const limited = await countFetch(client, actor);
    if (limited) return limited;
    await client.query(
      `UPDATE other_calendar
          SET requested_at = now(), next_sync_at = now(),
              failures = CASE WHEN next_sync_at IS NULL THEN 0 ELSE failures END,
              failing_since = CASE WHEN next_sync_at IS NULL AND error IS NOT NULL THEN now() ELSE failing_since END
        WHERE id = $1 AND account_id = $2`,
      [id, actor.accountId],
    );
    await startSync(client, id);
    const [calendar] = await select(client, actor.accountId, id);
    return { status: "started", calendar: calendar! };
  });
}

export type OtherCalendarDate = {
  calendarId: string;
  /** Unique within the calendar. */
  key: string;
  /** All three are plain text of others. url is null or starts with https://. */
  title: string | null;
  location: string | null;
  url: string | null;
  /** The first and the last day (YYYY-MM-DD) in the time zone of the account. */
  day: string;
  lastDay: string;
  /** Both null for whole days. */
  startAt: string | null;
  endAt: string | null;
};

export type ShownOtherCalendar = Pick<
  OtherCalendar,
  "id" | "name" | "color"
> & {
  /**
   * waiting: the first fetch is not over yet. failed: it failed, so there are no dates. calculating: dates of some of the
   * days are still being worked out, and asking again a little later gives them. ready: all there are.
   */
  state: "waiting" | "failed" | "calculating" | "ready";
  /** There are more dates than are shown, or some could not be read. */
  incomplete: boolean;
};

export type OtherCalendarDates = {
  timeZone: string;
  /** Those that are switched on, by name. */
  calendars: ShownOtherCalendar[];
  /** By day, whole days first. */
  dates: OtherCalendarDate[];
};

/** The months from one to the other, both included. */
function monthsBetween(from: string, to: string): string[] {
  const months = [monthOf(from)];
  while (months.at(-1)! < monthOf(to)) {
    months.push(addMonths(months.at(-1)!, 1));
  }
  return months;
}
const firstOf = (month: string) => `${month}-01`;

/**
 * The dates that touch these days, first and last included, at most MAX_SHOWN_DAYS. Only what has been worked out: what
 * is missing is asked for and comes later.
 */
export function readOtherCalendarDates(
  actor: Actor,
  { from, to }: { from: string; to: string },
): Promise<OtherCalendarDates> {
  inPerson(actor);
  const days = dayNumber(to) - dayNumber(from) + 1;
  if (!(days >= 1 && days <= MAX_SHOWN_DAYS)) {
    throw new RangeError("Not a period of a calendar");
  }
  const months = monthsBetween(from, to).map(firstOf);
  const usual = usualMonths().map(firstOf);
  return withActingAccount(actor, async (client) => {
    const timeZone = await readTimeZone(client, actor.accountId);
    const calendars = await client.query<{
      id: string;
      sourceId: string;
      name: string;
      color: Color;
      synced: boolean;
      failed: boolean;
      /** Of these months. */
      open: string[];
      incomplete: boolean;
    }>(
      `SELECT o.id, o.source_id AS "sourceId", o.name, o.color, o.synced_at IS NOT NULL AS synced,
              o.error IS NOT NULL AS failed, m.open, m.incomplete
         FROM other_calendar o
        CROSS JOIN LATERAL (
          SELECT COALESCE(array_agg(w.month::text) FILTER (WHERE NOT w.done), '{}') AS open,
                 COALESCE(bool_or(w.incomplete) FILTER (WHERE w.done), false) AS incomplete
            FROM (SELECT u.month, s.incomplete,
                         s.month IS NOT NULL AND (u.month = ANY ($3::date[]) OR COALESCE(a.ready, false)) AS done
                    FROM unnest($2::date[]) AS u (month)
                    LEFT JOIN calendar_source_month s ON s.source_id = o.source_id AND s.month = u.month
                    LEFT JOIN other_calendar_month a ON a.calendar_id = o.id AND a.month = u.month) w
        ) m
        WHERE o.account_id = $1 AND o.shown
        ORDER BY lower(o.name), o.id`,
      [actor.accountId, months, usual],
    );
    for (const { id, sourceId, synced, open } of calendars.rows) {
      if (synced && open.length > 0) {
        await askForMonths(client, id, sourceId, open);
      }
    }
    const { rows } = await client.query<OtherCalendarDate>(
      `SELECT o.id AS "calendarId", d.key, d.title, d.location, d.url, d.day::text AS day, d.last_day::text AS "lastDay",
              ${instant("d.start_at")} AS "startAt", ${instant("d.end_at")} AS "endAt"
         FROM other_calendar o
        CROSS JOIN LATERAL (
          SELECT * FROM (
            SELECT DISTINCT ON (x.key) x.key, x.title, x.location, x.url, t.start_at, t.end_at, k.day, k.last_day
              FROM calendar_source_month m
              LEFT JOIN other_calendar_month a ON a.calendar_id = o.id AND a.month = m.month
             CROSS JOIN LATERAL jsonb_to_recordset(m.dates)
                   AS x (key text, title text, location text, url text, start text, "end" text)
             -- A time without a zone is that of the clock of the account.
             CROSS JOIN LATERAL (SELECT
                   CASE WHEN length(x.start) = 10 THEN NULL
                        WHEN x.start LIKE '%Z' THEN x.start::timestamptz
                        ELSE x.start::timestamp AT TIME ZONE $4::text END AS start_at,
                   CASE WHEN length(x.start) = 10 THEN NULL
                        WHEN x."end" LIKE '%Z' THEN x."end"::timestamptz
                        ELSE x."end"::timestamp AT TIME ZONE $4::text END AS end_at) t
             CROSS JOIN LATERAL (SELECT
                   COALESCE((t.start_at AT TIME ZONE $4::text)::date, left(x.start, 10)::date) AS day,
                   -- What ends at midnight is not on the day that begins then.
                   COALESCE((GREATEST(t.end_at - interval '1 microsecond', t.start_at) AT TIME ZONE $4::text)::date,
                            GREATEST(left(x."end", 10)::date - 1, left(x.start, 10)::date)) AS last_day) k
             WHERE m.source_id = o.source_id AND m.month = ANY ($2::date[])
               AND (m.month = ANY ($3::date[]) OR a.ready)
               AND k.day <= $6::date AND k.last_day >= $5::date) f
           ORDER BY f.day, f.start_at NULLS FIRST, f.key
           LIMIT $7) d
        WHERE o.account_id = $1 AND o.shown AND o.synced_at IS NOT NULL
        ORDER BY d.day, d.start_at NULLS FIRST, lower(d.title), o.id, d.key`,
      [actor.accountId, months, usual, timeZone, from, to, MAX_SHOWN_DATES + 1],
    );
    const counts = new Map<string, number>();
    const dates = rows.filter(({ calendarId }) => {
      const count = (counts.get(calendarId) ?? 0) + 1;
      counts.set(calendarId, count);
      return count <= MAX_SHOWN_DATES;
    });
    return {
      timeZone,
      calendars: calendars.rows.map((calendar) => {
        const { id, name, color, synced, failed, open } = calendar;
        return {
          id,
          name,
          color,
          state: synced
            ? open.length > 0
              ? "calculating"
              : "ready"
            : failed
              ? "failed"
              : "waiting",
          incomplete:
            calendar.incomplete || (counts.get(id) ?? 0) > MAX_SHOWN_DATES,
        };
      }),
      dates,
    };
  });
}

async function askForMonths(
  client: PoolClient,
  calendarId: string,
  sourceId: string,
  months: string[],
): Promise<void> {
  await client.query(
    `INSERT INTO other_calendar_month (calendar_id, month) SELECT $1, unnest($2::date[])
     ON CONFLICT (calendar_id, month) DO UPDATE SET ready = false, asked_at = now()`,
    [calendarId, months],
  );
  await client.query(
    `DELETE FROM other_calendar_month
      WHERE calendar_id = $1 AND month NOT IN (
        SELECT a.month FROM other_calendar_month a
         WHERE a.calendar_id = $1 ORDER BY a.asked_at DESC, a.month LIMIT $2)`,
    [calendarId, MAX_ASKED_MONTHS],
  );
  await enqueueCalendarMonths(client, calendarId, sourceId);
}

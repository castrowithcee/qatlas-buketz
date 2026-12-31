import type { PoolClient } from "pg";
import { query, withTransaction } from "@/lib/db";
import { requestCalendar } from "@/lib/link-previews/fetcher-client";
import type { CalendarFetchReason } from "@/lib/link-previews/protocol";
import type { CalendarMonth } from "@/lib/reader/calendar";
import { readCalendar, ReaderUnavailableError } from "@/lib/reader/client";
import type { UnreadableReason } from "@/lib/reader/protocol";
import { unsealCalendarAddress } from "./other-address";
import { CALENDAR_JOB_ATTEMPTS, CALENDAR_SYNC_JOB } from "./other-jobs";
import {
  MAX_ASKED_MONTHS,
  roundsAfterFailures,
  syncRound,
  usualMonths,
  type OtherCalendarError,
} from "./other-rules";

/**
 * What the worker does for calendars of others. It acts for no account. A calendar is fetched once for all whose entry
 * is due, and only they learn how it went.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A transaction that reaches this one calendar, see the policies of app.calendar_source. */
function withSource<T>(id: string, fn: (client: PoolClient) => Promise<T>) {
  return withTransaction(async (client) => {
    await client.query(
      "SELECT set_config('buketz.calendar_source', $1, true)",
      [id],
    );
    return fn(client);
  });
}

/** Adds a job for every calendar that is due and has none. */
export async function queueDueCalendars(): Promise<void> {
  await query(
    `INSERT INTO job (type, key, payload, max_attempts)
     SELECT $1, d.id::text, jsonb_build_object('sourceId', d.id), $2 FROM app.due_calendar_sources() AS d (id)
      WHERE NOT EXISTS (SELECT 1 FROM job j WHERE j.type = $1 AND j.key = d.id::text AND j.status = 'running')
     ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL DO NOTHING`,
    [CALENDAR_SYNC_JOB, CALENDAR_JOB_ATTEMPTS],
  );
}

type Due = {
  startedAt: string;
  hash: string;
  sealed: Buffer;
  /** The entries that are due. Whoever comes while the calendar is fetched waits for a fetch of its own. */
  entries: string[];
  asked: string[];
};

const findDue = (sourceId: string) =>
  withSource(sourceId, async (client) => {
    const { rows } = await client.query<Due>(
      `SELECT now()::text AS "startedAt", s.address_hash AS hash, s.address_sealed AS sealed, d.entries,
              ARRAY(SELECT to_char(a.month, 'YYYY-MM') FROM other_calendar_month a
                     WHERE a.asked_at > now() - interval '7 days'
                     GROUP BY a.month ORDER BY max(a.asked_at) DESC LIMIT $2) AS asked
         FROM calendar_source s
        CROSS JOIN LATERAL (
          SELECT array_agg(o.id) AS entries FROM other_calendar o JOIN auth_user u ON u.id = o.account_id
           WHERE o.source_id = s.id AND o.next_sync_at <= now()
             AND u.locked_at IS NULL AND u.deleted_at IS NULL) d
        WHERE s.id = $1 AND d.entries IS NOT NULL`,
      [sourceId, MAX_ASKED_MONTHS],
    );
    return rows[0];
  });

type Read = { content: string; months: CalendarMonth[] };

const FETCH_ERRORS: Record<CalendarFetchReason, OtherCalendarError> = {
  unreachable: "unreachable",
  insecure: "insecure",
  timeout: "timeout",
  "too-many-redirects": "too-many-redirects",
  "http-error": "http-error",
  "too-large": "too-large",
  "bad-response": "http-error",
};
const NO_CALENDAR = "not-calendar";
const READ_ERRORS: Record<UnreadableReason, OtherCalendarError> = {
  damaged: NO_CALENDAR,
  unsupported: NO_CALENDAR,
  password: NO_CALENDAR,
  "too-large": "too-large",
  timeout: "too-complex",
  // Out of memory, as nothing else ends it.
  crashed: "too-complex",
};

/** "retry" when a service of Qatlas One does not answer right now. */
async function load({
  hash,
  sealed,
  asked,
}: Due): Promise<Read | OtherCalendarError | "retry"> {
  const address = unsealCalendarAddress(sealed, hash);
  if (address === null) return "address-unreadable";
  const fetched = await requestCalendar(address);
  if (fetched.kind === "retry") return "retry";
  // The service is older than this worker, as in the middle of an update.
  if (fetched.kind === "unsupported") return "service-unavailable";
  if (fetched.kind === "unavailable") return FETCH_ERRORS[fetched.reason];
  try {
    const read = await readCalendar(fetched.data, [
      ...new Set([...usualMonths(), ...asked]),
    ]);
    return read.status === "calendar" ? read : READ_ERRORS[read.reason];
  } catch (error) {
    if (!(error instanceof ReaderUnavailableError)) throw error;
    return error.status === 404 ? "service-unavailable" : "retry";
  }
}

const toRows = (months: CalendarMonth[]) =>
  JSON.stringify(
    months.map(({ month, ...rest }) => ({ month: `${month}-01`, ...rest })),
  );

/** Leaves alone what is the same already. */
const saveMonths = (
  client: PoolClient,
  sourceId: string,
  months: CalendarMonth[],
) =>
  client.query(
    `INSERT INTO calendar_source_month AS m (source_id, month, dates, incomplete)
     SELECT $1, n.month, n.dates, n.incomplete
       FROM jsonb_to_recordset($2::jsonb) AS n (month date, dates jsonb, incomplete boolean)
     ON CONFLICT (source_id, month) DO UPDATE SET dates = excluded.dates, incomplete = excluded.incomplete
      WHERE (m.dates, m.incomplete) IS DISTINCT FROM (excluded.dates, excluded.incomplete)`,
    [sourceId, toRows(months)],
  );

// Somebody who removes its entry locks that first and then the calendar.
const lockEntries = (client: PoolClient, entries: string[]) =>
  client.query(
    "SELECT 1 FROM other_calendar WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE",
    [entries],
  );

const succeed = (sourceId: string, due: Due, { content, months }: Read) =>
  withSource(sourceId, async (client) => {
    await lockEntries(client, due.entries);
    const found = await client.query(
      "SELECT 1 FROM calendar_source WHERE id = $1 FOR UPDATE",
      [sourceId],
    );
    // Everybody has removed it meanwhile.
    if (found.rowCount !== 1) return;
    await client.query(
      `UPDATE calendar_source SET content = $2, revision = revision + 1
        WHERE id = $1 AND content IS DISTINCT FROM $2`,
      [sourceId, content],
    );
    await saveMonths(client, sourceId, months);
    const done = months.map(({ month }) => `${month}-01`);
    await client.query(
      "DELETE FROM calendar_source_month WHERE source_id = $1 AND month <> ALL ($2::date[])",
      [sourceId, done],
    );
    // A month that was asked for meanwhile has a job of its own.
    await client.query(
      `DELETE FROM other_calendar_month
        WHERE asked_at <= now() - interval '7 days' OR (ready AND month <> ALL ($1::date[]))`,
      [done],
    );
    await client.query(
      "UPDATE other_calendar_month SET ready = true WHERE NOT ready AND month = ANY ($1::date[])",
      [done],
    );
    // Whoever asked again meanwhile stays due.
    await client.query(
      `UPDATE other_calendar
          SET synced_at = $2::timestamptz, error = NULL, failing_since = NULL, failures = 0,
              requested_at = CASE WHEN requested_at > $2::timestamptz THEN requested_at END,
              next_sync_at = CASE WHEN next_sync_at > $2::timestamptz THEN next_sync_at ELSE $3::timestamptz END
        WHERE id = ANY ($1::uuid[])`,
      [
        due.entries,
        due.startedAt,
        syncRound(due.hash, Date.now(), 1).toISOString(),
      ],
    );
  });

/** What was there before stays. After 30 days without success the entry rests until its person asks again. */
const giveUp = (sourceId: string, due: Due, error: OtherCalendarError) =>
  withSource(sourceId, async (client) => {
    await lockEntries(client, due.entries);
    await client.query(
      `UPDATE other_calendar
          SET error = $3, failing_since = COALESCE(failing_since, $2::timestamptz), failures = failures + 1,
              requested_at = CASE WHEN requested_at > $2::timestamptz THEN requested_at END,
              next_sync_at = CASE
                WHEN next_sync_at > $2::timestamptz THEN next_sync_at
                WHEN failing_since <= $2::timestamptz - interval '30 days' THEN NULL
                ELSE ($4::timestamptz[])[LEAST(failures + 1, cardinality($4::timestamptz[]))] END
        WHERE id = ANY ($1::uuid[])`,
      [
        due.entries,
        due.startedAt,
        error,
        roundsAfterFailures(due.hash, Date.now()).map((at) => at.toISOString()),
      ],
    );
  });

/** The job CALENDAR_SYNC_JOB. */
export async function syncCalendar(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const { sourceId } = (payload ?? {}) as { sourceId?: unknown };
  if (typeof sourceId !== "string" || !UUID.test(sourceId)) return;
  const due = await findDue(sourceId);
  if (!due) return;
  try {
    const result = await load(due);
    if (result === "retry") {
      if (!lastAttempt) throw new Error("A service for calendars is missing");
      await giveUp(sourceId, due, "service-unavailable");
    } else if (typeof result === "string") {
      await giveUp(sourceId, due, result);
    } else await succeed(sourceId, due, result);
  } catch (error) {
    // Otherwise the calendar stays due, and the next round adds the same job again.
    if (lastAttempt) await giveUp(sourceId, due, "service-unavailable");
    throw error;
  }
}

/** The job CALENDAR_MONTHS_JOB: months that somebody looks at, out of what the last fetch has left. */
export async function workOutMonths(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const { calendarId, sourceId } = (payload ?? {}) as Record<string, unknown>;
  if (typeof sourceId !== "string" || !UUID.test(sourceId)) return;
  if (typeof calendarId !== "string" || !UUID.test(calendarId)) return;
  const open = await withSource(sourceId, async (client) => {
    const { rows } = await client.query<{
      content: string;
      revision: number;
      months: string[];
    }>(
      `SELECT s.content, s.revision,
              ARRAY(SELECT to_char(a.month, 'YYYY-MM') FROM other_calendar_month a
                     WHERE a.calendar_id = $2 AND NOT a.ready ORDER BY a.month) AS months
         FROM calendar_source s WHERE s.id = $1 AND s.content IS NOT NULL`,
      [sourceId, calendarId],
    );
    return rows[0];
  });
  if (!open || open.months.length === 0) return;
  let months: CalendarMonth[];
  try {
    const read = await readCalendar(Buffer.from(open.content), open.months);
    months =
      read.status === "calendar"
        ? read.months
        : open.months.map((month) => ({ month, dates: [], incomplete: true }));
  } catch (error) {
    // The next one who looks at these months asks again.
    if (lastAttempt && error instanceof ReaderUnavailableError) return;
    throw error;
  }
  await withSource(sourceId, async (client) => {
    const found = await client.query(
      "SELECT 1 FROM calendar_source WHERE id = $1 AND revision = $2 FOR UPDATE",
      [sourceId, open.revision],
    );
    // Fetched anew meanwhile, and what was asked for with it.
    if (found.rowCount !== 1) return;
    await saveMonths(client, sourceId, months);
    await client.query(
      `UPDATE other_calendar_month SET ready = true WHERE calendar_id = $1 AND month = ANY ($2::date[])`,
      [calendarId, months.map(({ month }) => `${month}-01`)],
    );
  });
}

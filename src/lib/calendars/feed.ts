import { createHash, randomBytes } from "node:crypto";
import { readTimeZone } from "@/lib/accounts/time-zone";
import { sealer } from "@/lib/api/seal";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { calendarFeedPath, taskPath } from "@/lib/auth/routes";
import { query, withActingAccount, withPublicPool } from "@/lib/db";
import { consumeLimits, secondsUntil } from "@/lib/rate-limit/counting";
import { addDays, todayIn } from "@/lib/tasks/calendar-days";
import { instant } from "@/lib/tasks/sql";
import { buildCalendar, type FeedEntry } from "./ics";

/**
 * The calendar that an account subscribes to under a secret address. The address is a secret: never log it, never put
 * it into an error, and only its hash and its sealed form reach the database.
 */

export const FEED_PAST_DAYS = 30;
export const FEED_FUTURE_DAYS = 730;
export const FEED_MAX_EVENTS = 5000;
export const FEED_REQUESTS_PER_HOUR = 60;

const FILE = /^([A-Za-z0-9_-]{43})\.ics$/;
const addressSealer = sealer("calendar feed");

export const hashFeedToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

const feedAddress = (token: string) =>
  new URL(calendarFeedPath(token), readAuthEnv().publicUrl).href;

export type CalendarFeed = {
  /** Null while it is off. */
  feed: {
    /** Null if the secret of the server has changed since: only a new address helps then. */
    address: string | null;
    includeWatched: boolean;
  } | null;
  /** Of the account, by name. */
  workspaces: { id: string; name: string; included: boolean }[];
};

/** Only the person itself, with a session. */
function inPerson(actor: Actor): void {
  if (actor.tokenId !== undefined) {
    throw new Error("A calendar address is only managed in person");
  }
}

export function getCalendarFeed(actor: Actor): Promise<CalendarFeed> {
  inPerson(actor);
  return withActingAccount(actor, async (client) => {
    const found = await client.query<{
      sealed: Buffer;
      excluded: string[];
      includeWatched: boolean;
    }>(
      `SELECT token_sealed AS sealed, excluded_workspace_ids AS excluded, include_watched AS "includeWatched"
         FROM calendar_feed WHERE account_id = $1`,
      [actor.accountId],
    );
    const stored = found.rows[0];
    const workspaces = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM workspace WHERE app.is_workspace_member(id) ORDER BY lower(name), id",
    );
    const token =
      stored && addressSealer.unseal(stored.sealed, actor.accountId);
    return {
      feed: stored
        ? {
            address: token ? feedAddress(token) : null,
            includeWatched: stored.includeWatched,
          }
        : null,
      workspaces: workspaces.rows.map((workspace) => ({
        ...workspace,
        included: !stored?.excluded.includes(workspace.id),
      })),
    };
  });
}

/** A new address, which ends the one before. With `onlyIfOff` one that is on stays as it is. */
function storeAddress(actor: Actor, onlyIfOff: boolean): Promise<void> {
  inPerson(actor);
  const token = randomBytes(32).toString("base64url");
  return withActingAccount(actor, async (client) => {
    await client.query(
      `INSERT INTO calendar_feed (account_id, token_hash, token_sealed) VALUES ($1, $2, $3)
       ON CONFLICT (account_id) ${
         onlyIfOff
           ? "DO NOTHING"
           : "DO UPDATE SET token_hash = excluded.token_hash, token_sealed = excluded.token_sealed"
       }`,
      [
        actor.accountId,
        hashFeedToken(token),
        addressSealer.seal(token, actor.accountId),
      ],
    );
  });
}

export const enableCalendarFeed = (actor: Actor) => storeAddress(actor, true);
export const renewCalendarFeed = (actor: Actor) => storeAddress(actor, false);

export function disableCalendarFeed(actor: Actor): Promise<void> {
  inPerson(actor);
  return withActingAccount(actor, async (client) => {
    await client.query("DELETE FROM calendar_feed WHERE account_id = $1", [
      actor.accountId,
    ]);
  });
}

/** Of the workspaces of the account, those in `workspaceIds` are in the calendar. */
export function saveCalendarFeedSelection(
  actor: Actor,
  input: { workspaceIds: string[]; includeWatched: boolean },
): Promise<void> {
  inPerson(actor);
  return withActingAccount(actor, async (client) => {
    // What is left out of a workspace that the account is not in at the moment stays left out.
    await client.query(
      `UPDATE calendar_feed f
          SET include_watched = $3,
              excluded_workspace_ids = ARRAY(
                SELECT e FROM unnest(f.excluded_workspace_ids) e WHERE NOT app.is_workspace_member(e)
                 UNION
                SELECT w.id FROM workspace w
                 WHERE app.is_workspace_member(w.id) AND w.id::text <> ALL ($2::text[]))
        WHERE f.account_id = $1`,
      [actor.accountId, input.workspaceIds, input.includeWatched],
    );
  });
}

type Row = {
  taskId: string;
  kind: FeedEntry["kind"];
  workspaceId: string;
  projectId: string;
  projectName: string;
  title: string;
  titled: boolean;
  day: string | null;
  at: string | null;
  updatedAt: string;
};

/** What the account sees now, read with its own rights under row level security. */
function readEntries(
  accountId: string,
  excluded: string[],
  includeWatched: boolean,
): Promise<FeedEntry[]> {
  return withActingAccount({ accountId }, async (client) => {
    const timeZone = await readTimeZone(client, accountId);
    const today = todayIn(timeZone);
    const { rows } = await client.query<Row>(
      `SELECT t.id AS "taskId", k.kind, t.workspace_id AS "workspaceId", p.id AS "projectId",
              p.name AS "projectName", t.title, s.calendar_titles AS titled,
              to_char(k.day, 'YYYY-MM-DD') AS day, ${instant("k.at")} AS at,
              ${instant("t.updated_at")} AS "updatedAt"
         FROM task t
         JOIN task_status c ON c.id = t.status_id AND c.category = 'open'
         JOIN workspace_setting s ON s.workspace_id = t.workspace_id
         JOIN LATERAL (
           SELECT g.id, g.name FROM task_project tp JOIN project g ON g.id = tp.project_id
            WHERE tp.task_id = t.id AND g.archived_at IS NULL
              AND g.id IN (SELECT app.places_with_permission('project.view'))
            ORDER BY lower(g.name), g.id LIMIT 1
         ) p ON true
        CROSS JOIN LATERAL (VALUES
          ('planned', t.planned_date, t.planned_at),
          ('deadline', t.deadline_date, t.deadline_at)
        ) k (kind, day, at)
        WHERE t.id IN (
                SELECT a.id FROM task a WHERE a.assignee_id = $1
                 UNION
                SELECT w.task_id FROM watch w
                 WHERE $2 AND w.account_id = $1 AND w.state = 'watching' AND w.task_id IS NOT NULL)
          AND t.deleted_at IS NULL
          AND app.is_workspace_member(t.workspace_id)
          AND t.workspace_id <> ALL ($3::uuid[])
          AND COALESCE(k.day, (k.at AT TIME ZONE $4::text)::date) BETWEEN $5::date AND $6::date
        ORDER BY COALESCE(k.day, (k.at AT TIME ZONE $4::text)::date), t.id, k.kind
        LIMIT $7`,
      [
        accountId,
        includeWatched,
        excluded,
        timeZone,
        addDays(today, -FEED_PAST_DAYS),
        addDays(today, FEED_FUTURE_DAYS),
        FEED_MAX_EVENTS,
      ],
    );
    const origin = readAuthEnv().publicUrl;
    return rows.map((row) => ({
      taskId: row.taskId,
      kind: row.kind,
      title: row.titled ? row.title : null,
      projectName: row.titled ? row.projectName : null,
      url: new URL(taskPath(row.workspaceId, row.projectId, row.taskId), origin)
        .href,
      day: row.day,
      at: row.at,
      updatedAt: row.updatedAt,
    }));
  });
}

export type CalendarFeedAnswer =
  /** The same for an address that is wrong, renewed or off, and for a locked account. */
  | { status: "not_found" }
  | { status: "limited"; retryAfter: number }
  | { status: "ok"; body: string };

/** The answer to the last part of an address, for a request without a session. */
export async function readCalendarFeed(
  file: string,
): Promise<CalendarFeedAnswer> {
  const token = FILE.exec(file)?.[1];
  if (!token) return { status: "not_found" };
  const hash = hashFeedToken(token);
  return withPublicPool(async () => {
    const { rows } = await query<{
      accountId: string;
      excluded: string[];
      includeWatched: boolean;
    }>(
      `SELECT account_id AS "accountId", excluded_workspace_ids AS excluded, include_watched AS "includeWatched"
         FROM app.calendar_feed_owner($1)`,
      [hash],
    );
    const owner = rows[0];
    if (!owner) return { status: "not_found" as const };
    const counter = {
      key: `calendar-feed:${hash}`,
      capacity: FEED_REQUESTS_PER_HOUR,
      windowSeconds: 3600,
      cost: 1,
    };
    const { allowed, available } = await consumeLimits([counter]);
    if (!allowed) {
      const retryAfter = Math.ceil(secondsUntil(counter, available[0]!, 1));
      return { status: "limited" as const, retryAfter };
    }
    const entries = await readEntries(
      owner.accountId,
      owner.excluded,
      owner.includeWatched,
    );
    return { status: "ok" as const, body: buildCalendar(entries) };
  });
}

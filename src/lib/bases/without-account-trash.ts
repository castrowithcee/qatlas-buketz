import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { trashEntries } from "./entry-trash";
import { seesTable } from "./fields";
import { changingBase, UUID, type Refused } from "./shared";

/** Counts the entries that were added without an account, and puts them into the trash together. */

/** Which of them. Without anything all of the table. */
export type WithoutAccountQuery = {
  /** Only those that this app took. */
  appId?: string;
  /** ISO 8601: only those from this time on. */
  since?: string;
};
/** The rows u that are meant, with the table as $1. */
const MEANT = `u.table_id = $1 AND ($2::uuid IS NULL OR u.app_id = $2)
  AND u.created_at >= COALESCE($3::timestamptz, '-infinity') AND u.created_at <= COALESCE($4::timestamptz, now())`;
const named = ({ appId, since }: WithoutAccountQuery) =>
  (appId === undefined || UUID.test(appId)) &&
  (since === undefined || !Number.isNaN(Date.parse(since)));

export type CountWithoutAccountResult =
  | {
      status: "ok";
      count: number;
      /** By the app that took them, null for all whose app is deleted. The one with the most first. */
      apps: { app: { id: string; name: string } | null; count: number }[];
      /** ISO 8601 in UTC: when they were counted. Deleting takes it, so that what came later stays. */
      until: string;
    }
  | { status: "not_found" };

/** How many there are outside of the trash. For everybody who sees the base. */
export function countEntriesWithoutAccount(
  actor: Actor,
  baseId: string,
  tableId: string,
  query: WithoutAccountQuery = {},
): Promise<CountWithoutAccountResult> {
  if (!named(query)) return Promise.resolve({ status: "not_found" });
  return withActingAccount<CountWithoutAccountResult>(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    const { rows } = await client.query<
      Omit<Extract<CountWithoutAccountResult, { status: "ok" }>, "status">
    >(
      `SELECT COALESCE(sum(g.count), 0)::integer AS count, 
              to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS until,
              COALESCE(json_agg(json_build_object('app', g.app, 'count', g.count)
                                ORDER BY g.count DESC, g.app ->> 'name', g.app ->> 'id'), '[]') AS apps
         FROM (SELECT CASE WHEN a.id IS NOT NULL THEN jsonb_build_object('id', a.id, 'name', a.name) END AS app,
                      count(*)::integer AS count
                 FROM base_entry_without_account u
                 JOIN base_entry e ON e.id = u.entry_id
                 LEFT JOIN published_base_app a ON a.id = u.app_id
                WHERE ${MEANT} GROUP BY 1) g`,
      [tableId, query.appId ?? null, query.since ?? null, null],
    );
    return { status: "ok", ...rows[0]! };
  });
}

/** Entries in one transaction. Others wait for its locks. */
const PART = 500;

export type DeleteWithoutAccountResult =
  | {
      status: "deleted";
      /** How many this part put into the trash. */
      count: number;
      /** There are others, so call it once more. */
      more: boolean;
    }
  | Refused;

/**
 * Puts the next part of them into the trash, from where they come back like every entry. Needs project.edit in the base.
 * until is that of countEntriesWithoutAccount.
 */
export function deleteEntriesWithoutAccount(
  actor: Actor,
  baseId: string,
  tableId: string,
  { until, ...query }: WithoutAccountQuery & { until: string },
): Promise<DeleteWithoutAccountResult> {
  if (!named(query) || Number.isNaN(Date.parse(until))) {
    return Promise.resolve({ status: "not_found" });
  }
  return changingBase<DeleteWithoutAccountResult>(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    const { rows } = await client.query<{ id: string; version: number }>(
      `SELECT e.id, e.version FROM base_entry_without_account u JOIN base_entry e ON e.id = u.entry_id
        WHERE ${MEANT} ORDER BY u.created_at, u.entry_id LIMIT $5`,
      [tableId, query.appId ?? null, query.since ?? null, until, PART + 1],
    );
    const part = rows.slice(0, PART);
    const written = await trashEntries(client, baseId, tableId, part);
    if (written.status !== "written") return written;
    const count = written.results.filter(
      ({ status }) => status === "deleted",
    ).length;
    // Whatever somebody changed at the same moment is still there and comes with the next part.
    return { status: "deleted", count, more: count < rows.length };
  });
}

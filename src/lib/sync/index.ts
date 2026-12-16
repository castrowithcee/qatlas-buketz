import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, runAtEnd, withActingAccount } from "@/lib/db";

/**
 * The changes of a workspace in a gapless sequence. Every domain operation that writes calls
 * recordChange in its transaction; memberships are recorded by triggers.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RecordedChange = {
  workspaceId: string;
  /** The project whose members see the entry; null shows it to every member of the workspace. */
  projectId: string | null;
  objectType: string;
  objectId: string;
  kind: "upsert" | "delete";
  /** The version after the change; null for an object without versions. */
  version: number | null;
};

/**
 * Records a change in the transaction that makes it. Call it last: it locks the sequence of the
 * workspace until commit, and waiting for another lock after that can end in a deadlock. Where
 * several operations share a transaction, the entries are written after all of them. The actor
 * must still be a member of the workspace.
 */
export async function recordChange(
  client: Pick<PoolClient, "query">,
  change: RecordedChange,
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_change($1, $2, $3, $4, $5, $6)", [
      change.workspaceId,
      change.projectId,
      change.objectType,
      change.objectId,
      change.kind,
      change.version,
    ]);
  });
}

export type Change = {
  type: string;
  id: string;
  projectId: string | null;
  kind: "upsert" | "delete" | "access_lost" | "access_gained";
  version: number | null;
};

export type ListChangesResult =
  | {
      status: "ok";
      items: Change[];
      /** Everything up to here is delivered or not visible to the actor. */
      seq: number;
      hasMore: boolean;
    }
  | { status: "not_found" | "expired" };

/**
 * The changes after a position that the actor may see, or only the current position without one.
 * An account that lost the workspace still gets its access_lost entries, after them the workspace
 * does not exist for it.
 */
export function listChanges(
  actor: Actor,
  workspaceId: string,
  input: { after: number | null; limit: number },
): Promise<ListChangesResult> {
  if (!UUID.test(workspaceId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    // One statement and thereby one snapshot: the position, the cleanup mark and the entries
    // must belong together. One extra entry tells whether more follow.
    const result = await client.query<{
      member: boolean;
      last: string;
      removed: string;
      entries: (Change & { seq: number })[];
    }>(
      `SELECT app.is_workspace_member($1) AS member,
              COALESCE((SELECT last_seq FROM change_head WHERE workspace_id = $1), 0)::text AS last,
              COALESCE((SELECT removed_through FROM change_head WHERE workspace_id = $1), 0)::text AS removed,
              (SELECT COALESCE(json_agg(row_to_json(e) ORDER BY e.seq), '[]'::json)
                 FROM (SELECT seq, object_type AS type, object_id AS id,
                              project_id AS "projectId", kind, version
                         FROM change
                        WHERE workspace_id = $1 AND seq > $2::bigint
                        ORDER BY seq
                        LIMIT $3) e) AS entries`,
      [
        workspaceId,
        input.after ?? 0,
        input.after === null ? 0 : input.limit + 1,
      ],
    );
    const { member, entries, ...head } = result.rows[0]!;
    const last = Number(head.last);
    if (!member && entries.length === 0) {
      return { status: "not_found" as const };
    }
    // Ahead of the sequence happens after restoring a backup.
    if (
      member &&
      input.after !== null &&
      (input.after < Number(head.removed) || input.after > last)
    ) {
      return { status: "expired" as const };
    }
    const page = entries.slice(0, input.limit);
    const hasMore = entries.length > input.limit;
    return {
      status: "ok" as const,
      items: page.map(({ type, id, projectId, kind, version }) => ({
        type,
        id,
        projectId,
        kind,
        version,
      })),
      seq: member && !hasMore ? last : page.at(-1)!.seq,
      hasMore,
    };
  });
}

/** Removes entries older than 30 days. A cursor from before them is answered as expired. */
export async function deleteExpiredChanges(): Promise<void> {
  await query("SELECT app.delete_expired_changes()");
}

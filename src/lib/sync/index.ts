import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, runAtEnd, withActingAccount } from "@/lib/db";

/**
 * The changes of a workspace in a gapless sequence. A domain operation that writes calls
 * recordChange in its transaction, unless nobody else is to notice. Memberships are recorded by
 * triggers. Messages of the chat are no changes, each channel has a sequence of its own, see
 * src/lib/chat/messages.ts.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RecordedChange = {
  workspaceId: string;
  /**
   * The place whose members see the entry, a project, a teamspace, a base or a personal area;
   * null shows it to every member of the workspace.
   */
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

/** The same for many objects of one type at one place, which get their numbers at once. */
export async function recordChanges(
  client: Pick<PoolClient, "query">,
  change: Omit<RecordedChange, "objectId" | "version">,
  objects: { id: string; version: number }[],
): Promise<void> {
  if (objects.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query(
      "SELECT app.record_changes($1, $2, $3, $4, $5::uuid[], $6::integer[])",
      [
        change.workspaceId,
        change.projectId,
        change.objectType,
        change.kind,
        objects.map(({ id }) => id),
        objects.map(({ version }) => version),
      ],
    );
  });
}

/**
 * The same for a saved view. onlyFor names the author of a personal view: nobody else gets the
 * entry. Null is for a shared view, and for the deletion others see when the sharing ends.
 */
export async function recordViewChange(
  client: Pick<PoolClient, "query">,
  change: {
    workspaceId: string;
    projectId: string;
    viewId: string;
    kind: "upsert" | "delete";
    version: number | null;
    onlyFor: string | null;
  },
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query(
      "SELECT app.record_view_change($1, $2, $3, $4, $5, $6)",
      [
        change.workspaceId,
        change.projectId,
        change.viewId,
        change.kind,
        change.version,
        change.onlyFor,
      ],
    );
  });
}

/** The same for a saved view of a table of a base. */
export async function recordBaseViewChange(
  client: Pick<PoolClient, "query">,
  change: {
    baseId: string;
    viewId: string;
    kind: "upsert" | "delete";
    version: number | null;
    onlyFor: string | null;
  },
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query(
      "SELECT app.record_base_view_change($1, $2, $3, $4, $5)",
      [
        change.baseId,
        change.viewId,
        change.kind,
        change.version,
        change.onlyFor,
      ],
    );
  });
}

/** The same for a saved view of a workspace. Only the acting account gets the entry. */
export async function recordWorkspaceViewChange(
  client: Pick<PoolClient, "query">,
  change: {
    workspaceId: string;
    viewId: string;
    kind: "upsert" | "delete";
    version: number;
  },
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query(
      "SELECT app.record_workspace_view_change($1, $2, $3, $4)",
      [change.workspaceId, change.viewId, change.kind, change.version],
    );
  });
}

/** The same for a saved view of the project overview, with onlyFor as in recordViewChange. */
export async function recordProjectViewChange(
  client: Pick<PoolClient, "query">,
  change: {
    workspaceId: string;
    viewId: string;
    kind: "upsert" | "delete";
    version: number | null;
    onlyFor: string | null;
  },
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query(
      "SELECT app.record_project_list_view_change($1, $2, $3, $4, $5)",
      [
        change.workspaceId,
        change.viewId,
        change.kind,
        change.version,
        change.onlyFor,
      ],
    );
  });
}

/**
 * The same for a version of a file, or with attachmentId for an attachment of the file. While the
 * virus scan has not released it, only the actor gets the entry. The release writes those for the
 * others itself.
 */
export async function recordFileChange(
  client: Pick<PoolClient, "query">,
  change: { fileId: string } & (
    { version: number } | { attachmentId: string; kind: "upsert" | "delete" }
  ),
): Promise<void> {
  const [version, attachmentId, kind] =
    "version" in change
      ? [change.version, null, "upsert"]
      : [null, change.attachmentId, change.kind];
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_file_change($1, $2, $3, $4)", [
      change.fileId,
      version,
      attachmentId,
      kind,
    ]);
  });
}

export type Change = {
  type: string;
  id: string;
  projectId: string | null;
  /** Only on entries that belong to a teamspace. */
  teamspaceId?: string;
  /** Only on entries that belong to a base. */
  baseId?: string;
  /** Only on entries that belong to a personal area. */
  personalId?: string;
  kind: "upsert" | "delete" | "access_lost" | "access_gained";
  version: number | null;
};

export type ListChangesResult =
  | {
      status: "ok";
      items: (Change & { seq: number })[];
      /** Everything up to here is delivered or not visible to the actor. */
      seq: number;
      hasMore: boolean;
    }
  | { status: "not_found" }
  | { status: "expired" };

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
    // must belong together. One extra entry tells whether more follow. A place the actor lost is
    // not visible any more, but its entry names the kind.
    const result = await client.query<{
      member: boolean;
      last: string;
      removed: string;
      entries: (Omit<Change, "teamspaceId" | "baseId" | "personalId"> & {
        seq: number;
        teamspaceId: string | null;
        baseId: string | null;
        personalId: string | null;
      })[];
    }>(
      `SELECT app.is_workspace_member($1) AS member,
              COALESCE((SELECT last_seq FROM change_head WHERE workspace_id = $1), 0)::text AS last,
              COALESCE((SELECT removed_through FROM change_head WHERE workspace_id = $1), 0)::text AS removed,
              (SELECT COALESCE(json_agg(row_to_json(e) ORDER BY e.seq), '[]'::json)
                 FROM (SELECT c.seq, c.object_type AS type, c.object_id AS id,
                              CASE WHEN k.place = 'project' THEN c.project_id END AS "projectId",
                              CASE WHEN k.place = 'teamspace' THEN c.project_id END AS "teamspaceId",
                              CASE WHEN k.place = 'base' THEN c.project_id END AS "baseId",
                              CASE WHEN k.place = 'personal' THEN c.project_id END AS "personalId",
                              c.kind, c.version
                         FROM (SELECT * FROM change
                                WHERE workspace_id = $1 AND seq > $2::bigint
                                ORDER BY seq
                                LIMIT $3) c
                        CROSS JOIN LATERAL (
                          SELECT CASE WHEN c.object_type IN ('teamspace', 'base', 'personal') THEN c.object_type
                                      ELSE COALESCE((SELECT p.kind FROM place p WHERE p.id = c.project_id),
                                                    'project') END AS place) k
                      ) e) AS entries`,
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
      items: page.map(({ teamspaceId, baseId, personalId, ...change }) => ({
        ...change,
        ...(teamspaceId !== null && { teamspaceId }),
        ...(baseId !== null && { baseId }),
        ...(personalId !== null && { personalId }),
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

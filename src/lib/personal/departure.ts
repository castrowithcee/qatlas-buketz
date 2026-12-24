import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { instant, personSql } from "@/lib/tasks/sql";
import { isDepartureDays, type DepartureDays } from "./departure-rules";

/**
 * What becomes of a personal area after its owner has left the workspace. The database closes it in the
 * transaction that ends the membership, and gives it back to a member who returns in time
 * (app.leave_area, app.end_departure). Then the worker deletes it, see purgePlaces. Only an owner in
 * person with a confirmed TOTP decides about the time, and learns no more of an area than its member
 * and its dates.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Denied = { status: AdministrationDenied };

/**
 * When the area of a member would be deleted if the actor removed the member now, ISO 8601 in UTC. Null
 * when there is none, and also for a member that the actor may not remove. Nothing else tells whoever
 * manages members of an area.
 */
export function getDeletionAfterRemoval(
  actor: Actor,
  workspaceId: string,
  memberId: string,
): Promise<{ status: "ok"; deletesAt: string | null } | Denied> {
  return withActingAccount(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "members.manage",
    );
    if (denied) return { status: denied };
    if (!UUID.test(memberId)) return { status: "ok" as const, deletesAt: null };
    const { rows } = await client.query<{ deletesAt: string | null }>(
      `SELECT ${instant("app.deletion_after_removal($1, $2)")} AS "deletesAt"`,
      [workspaceId, memberId],
    );
    return { status: "ok" as const, deletesAt: rows[0]!.deletesAt };
  });
}

export type FormerArea = {
  areaId: string;
  /** The name of a deleted account is "Gelöschtes Konto". */
  member: { id: string; name: string };
  /** ISO 8601 in UTC, like deletesAt. */
  leftAt: string;
  deletesAt: string;
  /** Has begun, so nothing extends it any more. */
  isDeleting: boolean;
};

async function ownerDenied(
  client: Parameters<typeof clientWorkspaceAdministrationDenied>[0],
  actor: Actor,
  workspaceId: string,
): Promise<AdministrationDenied | null> {
  const denied = await clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "places.manage",
  );
  return denied ?? (actor.tokenId === undefined ? null : "forbidden");
}

/** The areas of members who have left the workspace, the next one to be deleted first. */
export function listFormerAreas(
  actor: Actor,
  workspaceId: string,
): Promise<{ status: "ok"; areas: FormerArea[] } | Denied> {
  return withActingAccount(actor, async (client) => {
    const denied = await ownerDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<FormerArea>(
      `SELECT d.area_id AS "areaId",
              COALESCE(${personSql("d.member_id")}, json_build_object('id', d.member_id, 'name', 'Gelöschtes Konto')) AS member,
              ${instant("d.left_at")} AS "leftAt", ${instant("d.delete_at")} AS "deletesAt",
              d.purge_started_at IS NOT NULL AS "isDeleting"
         FROM personal_departure d WHERE d.workspace_id = $1 ORDER BY d.delete_at, d.area_id`,
      [workspaceId],
    );
    return { status: "ok" as const, areas: rows };
  });
}

export type ExtendFormerAreaResult =
  | { status: "extended"; deletesAt: string }
  /** No such area in the workspace, or its owner is back. */
  | { status: "not_found" }
  | { status: "deleting" | "invalid" }
  | Denied;

/** Gives one area so many days more, counted from the time when it would have been deleted. */
export function extendFormerArea(
  actor: Actor,
  workspaceId: string,
  areaId: string,
  days: DepartureDays,
): Promise<ExtendFormerAreaResult> {
  if (!isDepartureDays(days)) return Promise.resolve({ status: "invalid" });
  return withActingAccount<ExtendFormerAreaResult>(actor, async (client) => {
    const denied = await ownerDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    if (!UUID.test(areaId)) return { status: "not_found" };
    const found = await client.query(
      "SELECT 1 FROM personal_departure WHERE area_id = $1 AND workspace_id = $2",
      [areaId, workspaceId],
    );
    if (found.rowCount === 0) return { status: "not_found" };
    const { rows } = await client.query<{
      result: { status: "extended" | "deleting" | "not_found" | "invalid" };
      deletesAt: string | null;
    }>(
      `SELECT x.result, ${instant("(x.result ->> 'deletesAt')::timestamptz")} AS "deletesAt"
         FROM (SELECT app.extend_departure($1, $2) AS result OFFSET 0) x`,
      [areaId, days],
    );
    const { result, deletesAt } = rows[0]!;
    return result.status === "extended"
      ? { status: "extended", deletesAt: deletesAt! }
      : { status: result.status };
  });
}

/** For every member, like the other rules for personal areas. Null without a membership and for a token. */
export function getDepartureDays(
  actor: Actor,
  workspaceId: string,
): Promise<DepartureDays | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ days: DepartureDays }>(
      `SELECT app.inspection_rule($1, 'departure_days')::integer AS days
        WHERE $1 IN (SELECT app.workspaces_in_person())`,
      [workspaceId],
    );
    return rows[0]?.days ?? null;
  });
}

/**
 * Counts at once. For an area whose owner has left already the longer time counts: a shorter one leaves
 * it as it is.
 */
export function changeDepartureDays(
  actor: Actor,
  workspaceId: string,
  days: DepartureDays,
): Promise<{ status: "changed" | "invalid" } | Denied> {
  if (!isDepartureDays(days)) return Promise.resolve({ status: "invalid" });
  return withActingAccount(actor, async (client) => {
    const denied = await ownerDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{ outcome: string }>(
      "SELECT app.change_inspection_rule($1, 'departure_days', $2) AS outcome",
      [workspaceId, String(days)],
    );
    // The right was lost after the check.
    return {
      status:
        rows[0]!.outcome === "forbidden"
          ? ("forbidden" as const)
          : ("changed" as const),
    };
  });
}

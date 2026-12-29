import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  checkNewResponsibleGroup,
  type NewResponsibleGroup,
  type NewResponsibleGroupRefusal,
} from "@/lib/groups";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { EXTERNAL_SQL, strongestRoleSql } from "@/lib/places";
import {
  checkManagers,
  HANDOVER_MAX_PLACES,
  type ManagerRefusal,
} from "./handover-rules";
import type { PlaceReader } from "./target";

/**
 * What handing over projects and bases of a personal area to the team have in common: who may do it,
 * who can take them over and who sees them then. The database checks all of it once more.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HandoverKind = "project" | "base";
/** Without it the actor has to name somebody who has it, and cannot be a manager themselves. */
export const CREATION_RIGHTS = {
  project: "projects.create",
  base: "bases.create",
} as const;

export type HandoverChoice = {
  /** Accounts, who get the role of a manager in each of the places. */
  managerIds: string[];
  /** One of the actor's own groups, as for a new place. */
  responsibleGroup?: NewResponsibleGroup | null;
};

export type RefusedPlace =
  | {
      id: string;
      reason:
        /** Not in the workspace, or hidden from the actor. */
        | "not_found"
        /** In no personal area of the actor, or the actor may not use one now. */
        | "forbidden";
    }
  | { id: string; reason: "version_conflict"; currentVersion: number };

export type HandoverRefusal =
  | {
      status:
        /** The actor is no member of the workspace. */
        | "not_found"
        /** For a token. */
        | "forbidden"
        /** None, or more than HANDOVER_MAX_PLACES. */
        | "wrong_number";
    }
  /** Which of them cannot be handed over. Nothing was changed. */
  | { status: "refused"; items: RefusedPlace[] }
  | ManagerRefusal
  | { status: NewResponsibleGroupRefusal };

export type HandoverPlan = {
  status: "ok";
  placeIds: string[];
  managerIds: string[];
  group: NewResponsibleGroup | null;
};

const unique = (ids: string[]) => [
  ...new Set(ids.map((id) => id.toLowerCase())),
];

/** The last parameters of the functions app.handover_* and app.hand_over_*, with the values of choiceValues. */
export const CHOICE_SQL = "$1::uuid[], $2::uuid, $3::uuid";
export const choiceValues = ({ managerIds, group }: HandoverPlan) => [
  managerIds,
  group?.id ?? null,
  group?.roleId ?? null,
];

/** What the functions that take the locks need: whatever can be an id. */
export const lockValues = (
  places: { id: string }[],
  { managerIds, responsibleGroup }: HandoverChoice,
) => {
  const groupId = responsibleGroup?.id;
  return [
    places.map(({ id }) => id).filter((id) => UUID.test(id)),
    managerIds.filter((id) => UUID.test(id)),
    groupId !== undefined && UUID.test(groupId) ? groupId : null,
  ];
};

/** What would be handed over to whom, or why it may not be. */
export async function selectHandoverPlan(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  kind: HandoverKind,
  places: { id: string; version?: number }[],
  { managerIds, responsibleGroup = null }: HandoverChoice,
): Promise<HandoverPlan | HandoverRefusal> {
  const { rows: membership } = await client.query<{ member: boolean }>(
    "SELECT app.is_workspace_member($1) AS member",
    [workspaceId],
  );
  if (!membership[0]!.member) return { status: "not_found" };
  if (actor.tokenId !== undefined) return { status: "forbidden" };
  if (places.length === 0 || places.length > HANDOVER_MAX_PLACES) {
    return { status: "wrong_number" };
  }
  const versions = new Map(
    places.map(({ id, version }) => [id.toLowerCase(), version]),
  );
  const { rows } = await client.query<{
    id: string;
    version: number;
    allowed: boolean;
  }>(
    `SELECT p.id, p.version, app.may_hand_over(p.id) AS allowed
       FROM ${kind} p WHERE p.id = ANY ($1::uuid[]) AND p.workspace_id = $2`,
    [[...versions.keys()].filter((id) => UUID.test(id)), workspaceId],
  );
  const items: RefusedPlace[] = [];
  for (const [id, version] of versions) {
    const found = rows.find((row) => row.id === id);
    if (!found) items.push({ id, reason: "not_found" });
    else if (!found.allowed) items.push({ id, reason: "forbidden" });
    else if (version !== undefined && version !== found.version) {
      items.push({
        id,
        reason: "version_conflict",
        currentVersion: found.version,
      });
    }
  }
  if (items.length > 0) return { status: "refused", items };

  const managers = unique(managerIds);
  const members = await client.query<{ id: string; mayCreate: boolean }>(
    `SELECT u.id, app.role_has_permission(wm.role_id, $3) AS "mayCreate"
       FROM workspace_member wm JOIN auth_user u ON u.id = wm.user_id
      WHERE wm.workspace_id = $1 AND u.id = ANY ($2::uuid[])
        AND u.locked_at IS NULL AND u.deleted_at IS NULL AND NOT u.is_agent`,
    [
      workspaceId,
      managers.filter((id) => UUID.test(id)),
      CREATION_RIGHTS[kind],
    ],
  );
  const managerRefusal = checkManagers(
    managers.map((id) => members.rows.find((member) => member.id === id)),
    {
      id: actor.accountId,
      mayCreate: await clientHasWorkspacePermission(
        client,
        workspaceId,
        CREATION_RIGHTS[kind],
      ),
    },
  );
  if (managerRefusal) return managerRefusal;
  const groupRefusal =
    responsibleGroup &&
    (await checkNewResponsibleGroup(client, workspaceId, responsibleGroup));
  if (groupRefusal) return { status: groupRefusal };
  return {
    status: "ok",
    placeIds: [...versions.keys()],
    managerIds: managers,
    group: responsibleGroup,
  };
}

export const READER_ORDER = "lower(u.name), lower(u.email), u.id";
/** Each account once, although it may be in several places. */
export const toReaders = (rows: PlaceReader[]): PlaceReader[] => [
  ...new Map(
    rows.map(({ id, name, roleName, external }) => [
      id,
      { id, name, roleName, external },
    ]),
  ).values(),
];

export type HandoverReaders = {
  /** Who sees one of the places for the first time then, owners of the workspace among them. */
  newReaders: PlaceReader[];
  /** Who sees one of them no more. */
  losingReaders: PlaceReader[];
  /** Who sees the history and earlier versions there for the first time. Empty when nobody does. */
  newHistoryReaders: PlaceReader[];
};

export async function selectHandoverReaders(
  client: PoolClient,
  plan: HandoverPlan,
): Promise<HandoverReaders> {
  const { rows } = await client.query<
    PlaceReader & Record<"gains" | "loses" | "gainsHistory", boolean>
  >(
    `SELECT u.id, u.name, ${EXTERNAL_SQL} AS external,
            COALESCE(CASE WHEN x.sees THEN r.name ELSE s.name END, wr.name, 'Eigene Rolle') AS "roleName",
            x.sees AND NOT x.saw AS gains, x.saw AND NOT x.sees AS loses,
            x.reads_history AND NOT x.read_history AS "gainsHistory"
       FROM place p
      CROSS JOIN LATERAL app.handover_people(p.id, ${CHOICE_SQL}) x
       JOIN auth_user u ON u.id = x.account_id
       JOIN workspace_member wm ON wm.workspace_id = p.workspace_id AND wm.user_id = u.id
       LEFT JOIN role wr ON wr.id = wm.role_id
       LEFT JOIN role r ON r.id = x.role_id
       LEFT JOIN LATERAL (${strongestRoleSql("p.id", "u.id")}) s ON true
      WHERE p.id = ANY ($4::uuid[])
      ORDER BY ${READER_ORDER}, p.id`,
    [...choiceValues(plan), plan.placeIds],
  );
  return {
    newReaders: toReaders(rows.filter(({ gains }) => gains)),
    losingReaders: toReaders(rows.filter(({ loses }) => loses)),
    newHistoryReaders: toReaders(
      rows.filter(({ gainsHistory }) => gainsHistory),
    ),
  };
}

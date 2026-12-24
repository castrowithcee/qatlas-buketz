import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { strongestRoleSql } from "@/lib/places";

export * from "./departure";
export * from "./departure-rules";
export * from "./members";

/**
 * Personal areas: the pages and files of one member of a workspace, at most one per member and
 * workspace. Nobody else sees one without an invitation, not even an owner of the workspace. Row
 * level security alone decides that, through the rights in the place: the owner of an area manages
 * it. While they may not have one (personal.use, a guest for example), it can only be read.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Personal = {
  id: string;
  workspaceId: string;
  /** Not stored: "Persönlicher Bereich", for everybody but its owner with the name of the owner. */
  name: string;
  /** Whether it is the one of the actor. */
  own: boolean;
  owner: { id: string; name: string } | null;
  roleName: string;
  canEdit: boolean;
  /** Read-only although the role of the actor may edit: the owner may not have an area now. */
  ownerLost: boolean;
  /** Whether the actor may invite others. */
  canManage: boolean;
};

const COLUMNS = `pe.id, pe.workspace_id AS "workspaceId", app.personal_name(pe.id) AS name,
       (pe.owner_id = app.acting_account()) IS TRUE AS own,
       (SELECT json_build_object('id', u.id, 'name', u.name) FROM auth_user u WHERE u.id = pe.owner_id) AS owner,
       (SELECT s.name FROM (${strongestRoleSql("pe.id", "app.acting_account()")}) s) AS "roleName",
       pe.id IN (SELECT app.places_with_permission('project.edit')) AS "canEdit",
       pe.id IN (SELECT app.places_with_permission('project.manage')) AS "canManage",
       pe.id NOT IN (SELECT app.places_with_permission('project.edit'))
         AND app.role_has_permission(
               (SELECT s.id FROM (${strongestRoleSql("pe.id", "app.acting_account()")}) s),
               'project.edit') AS "ownerLost"`;

async function selectPersonal(
  client: PoolClient,
  id: string,
): Promise<Personal | null> {
  const { rows } = await client.query<Personal>(
    `SELECT ${COLUMNS} FROM personal pe WHERE pe.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** One personal area; null when it does not exist for the actor. */
export function getPersonal(
  actor: Actor,
  personalId: string,
): Promise<Personal | null> {
  if (!UUID.test(personalId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectPersonal(client, personalId),
  );
}

async function isMember(
  client: PoolClient,
  workspaceId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ member: boolean }>(
    "SELECT app.is_workspace_member($1) AS member",
    [workspaceId],
  );
  return rows[0]!.member;
}

export type WorkspacePersonal = {
  /** The own one, once it was opened, then those the actor is invited to, by name. */
  areas: Personal[];
  /** Whether the actor may have one of its own, also when there is none yet. */
  canOpen: boolean;
};

/** Null when the workspace does not exist for the actor. */
export function listPersonal(
  actor: Actor,
  workspaceId: string,
): Promise<WorkspacePersonal | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return null;
    const { rows } = await client.query<Personal>(
      `SELECT ${COLUMNS} FROM personal pe WHERE pe.workspace_id = $1
        ORDER BY (pe.owner_id = app.acting_account()) IS TRUE DESC, lower(app.personal_name(pe.id)), pe.id`,
      [workspaceId],
    );
    const leavesOut = await client.query(
      "SELECT 1 FROM api_token WHERE id = $1 AND excludes_personal",
      [actor.tokenId ?? null],
    );
    return {
      areas: rows,
      canOpen:
        leavesOut.rowCount === 0 &&
        (await clientHasWorkspacePermission(
          client,
          workspaceId,
          "personal.use",
        )),
    };
  });
}

export type OpenPersonalResult =
  | { status: "open"; personal: Personal }
  | { status: "not_found" }
  | { status: "forbidden" };

/**
 * The personal area of the actor in the workspace, which arises the first time. Any number of calls
 * at once find the same one. Forbidden for whoever has none and may not have one.
 */
export function openPersonal(
  actor: Actor,
  workspaceId: string,
): Promise<OpenPersonalResult> {
  if (!UUID.test(workspaceId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<{ id: string | null }>(
      "SELECT app.open_personal($1) AS id",
      [workspaceId],
    );
    const personal = rows[0]!.id && (await selectPersonal(client, rows[0]!.id));
    return personal
      ? { status: "open" as const, personal }
      : { status: "forbidden" as const };
  });
}

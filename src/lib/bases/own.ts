import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  isMember,
  recordBase,
  selectBase,
  WORKSPACE_BASE_COLUMNS,
  type Base,
  type WorkspaceBase,
} from "./index";
import { normalizeBaseDescription, normalizeBaseName } from "./rules";
import { UUID } from "./shared";

/**
 * Own bases lie in the personal area of a member and can do whatever a base can. Nobody else sees one
 * without an invitation into it, not even an owner of the workspace. The owner of the area manages it
 * without a membership. While they may not have an area, it can only be read.
 */

export type CreateOwnBaseResult =
  | { status: "created"; base: Base }
  /** not_found: no member of the workspace. */
  | {
      status:
        "not_found" | "forbidden" | "invalid_name" | "invalid_description";
    };

/**
 * Creates a base without tables in the personal area of the actor, and the area with it when there is
 * none. Needs personal.use and not bases.create. Forbidden for a token that leaves personal areas out.
 */
export async function createOwnBase(
  actor: Actor,
  workspaceId: string,
  input: { name: string; description?: string },
): Promise<CreateOwnBaseResult> {
  const name = normalizeBaseName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description = normalizeBaseDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  if (!UUID.test(workspaceId)) return { status: "not_found" };
  const id = randomUUID();
  return withActingAccount<CreateOwnBaseResult>(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return { status: "not_found" };
    const { rows } = await client.query<{ done: boolean }>(
      "SELECT app.create_own_base($1, $2, $3, $4) AS done",
      [workspaceId, id, name, description],
    );
    if (!rows[0]!.done) return { status: "forbidden" };
    const base = (await selectBase(client, id))!;
    await recordBase(client, base);
    return { status: "created", base };
  });
}

export type OwnBase = Omit<WorkspaceBase, "groups"> & {
  personalAreaId: string;
  /** Whose base it is. Null when the account is gone. */
  owner: { id: string; name: string } | null;
};
export type OwnBases = {
  /** In the area of the actor. */
  own: OwnBase[];
  /** Those the actor is invited to, of whoever owns them. */
  shared: OwnBase[];
  /** Whether the actor may create one, also without an area yet. */
  canCreate: boolean;
};

/**
 * The bases in personal areas that the actor sees, by name, archived ones last. Entries are counted on
 * request only. Null for whoever is no member.
 */
export function listOwnBases(
  actor: Actor,
  workspaceId: string,
  { counts }: { counts: boolean },
): Promise<OwnBases | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return null;
    const access = await client.query<{ canCreate: boolean }>(
      `SELECT app.has_workspace_permission($1, 'personal.use')
                AND NOT EXISTS (SELECT 1 FROM api_token t
                                 WHERE t.id = $2 AND (t.excludes_personal OR t.read_only)) AS "canCreate"`,
      [workspaceId, actor.tokenId ?? null],
    );
    const { rows } = await client.query<OwnBase>(
      `SELECT ${WORKSPACE_BASE_COLUMNS}, pl.area_id AS "personalAreaId",
              (SELECT json_build_object('id', u.id, 'name', u.name)
                 FROM auth_user u WHERE u.id = app.area_owner(b.id)) AS owner
         FROM base b JOIN place pl ON pl.id = b.id
        WHERE b.workspace_id = $2 AND pl.area_id IS NOT NULL
        ORDER BY (b.archived_at IS NOT NULL), lower(b.name), b.id`,
      [counts, workspaceId],
    );
    const isOwn = ({ owner }: OwnBase) => owner?.id === actor.accountId;
    return {
      own: rows.filter(isOwn),
      shared: rows.filter((base) => !isOwn(base)),
      canCreate: access.rows[0]!.canCreate,
    };
  });
}

import type { Actor } from "@/lib/auth/actor";
import { normalizeEmail } from "@/lib/auth/email";
import type { PoolClient } from "pg";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission, type PlaceKind } from "@/lib/permissions";
import { groupNamesSql, matchSql, NO_MATCH } from "@/lib/people/match";
import { searchWords } from "@/lib/people/rules";
import { isLastManagerError } from "./last-manager";
import {
  EXTERNAL_SQL,
  OFFERED_ROLE_COLUMNS,
  OFFERED_ROLE_ORDER,
  strongestRoleSql,
} from "./roles";

/**
 * Membership of a place, for every kind of place. Listing needs project.view, every change needs
 * project.manage; both are checked inside the transaction, where row level security enforces them
 * again. Only accounts that are members of the workspace of the place can be added (the database
 * enforces it with a composite foreign key). Changes serialize per place; the database keeps the
 * last manager of a place, under the same lock.
 *
 * An agent of the workspace (src/lib/agents) gets a role like everybody else, by the account it acts as, but never
 * through a token and never in a personal area.
 *
 * The lists also name who has a role only through a group (src/lib/groups). Every change here
 * concerns the membership of its own alone.
 *
 * The kind comes first, so that the module of a kind binds it: an id of another kind does not exist
 * for it.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PlaceRole = {
  id: string;
  name: string;
  /** Missing for a role that the actor cannot give. */
  permissions?: string[];
};
/** A group that gives its members a role in the place. */
export type PlaceMemberGroup = {
  id: string;
  name: string;
  roleId: string;
  roleName: string;
  /** Leads the group, which is responsible for the place, and so manages it. */
  leads: boolean;
};
export type PlaceMember = {
  userId: string;
  name: string;
  /** Null unless a signed-in person who is no guest manages the place: addresses are not shown to every member. An agent has none. */
  email: string | null;
  /** The strongest role, own or through a group: the one that counts. */
  roleId: string;
  roleName: string;
  /**
   * The role of the membership of its own, null for one who is here only through groups and for the
   * owner of a personal area, in its projects too.
   */
  ownRoleId: string | null;
  /** The groups through which the account has a role here, by name. */
  groups: PlaceMemberGroup[];
  /** Guest of the workspace. Display only, no permission depends on it. */
  external: boolean;
  /** No person, but an agent of the workspace. */
  agent: boolean;
};

/**
 * Which roles a member can get: nobody but its owner manages a personal area and its projects, and no
 * own role of the workspace, whose permissions others can change, applies there. Of the role "r" and the place "pl".
 */
export const ASSIGNABLE_SQL = `r.level = 'project' AND (r.workspace_id IS NULL OR r.workspace_id = pl.workspace_id)
          AND ((pl.kind <> 'personal' AND pl.area_id IS NULL)
            OR (r.workspace_id IS NULL AND NOT app.role_has_permission(r.id, 'project.manage')))`;

const ROLES_SQL = `SELECT ${OFFERED_ROLE_COLUMNS}
     FROM role r JOIN place pl ON pl.id = $1
    WHERE ${ASSIGNABLE_SQL}
    ORDER BY ${OFFERED_ROLE_ORDER}`;

const MEMBER_COLUMNS = `u.id AS "userId", u.name, s.id AS "roleId", s.name AS "roleName",
              pm.role_id AS "ownRoleId", ${EXTERNAL_SQL} AS external, u.is_agent AS agent,
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', g.id, 'name', g.name, 'roleId', r.id, 'roleName', r.name,
                        'leads', gm.lead AND pg.responsible)
                        ORDER BY lower(g.name), g.id), '[]'::json)
                 FROM place_group pg
                 JOIN account_group_member gm ON gm.group_id = pg.group_id
                 JOIN account_group g ON g.id = pg.group_id
                 JOIN role r ON r.id = pg.role_id
                WHERE pg.place_id = $1 AND gm.user_id = u.id) AS groups`;

/** What is searched besides the name; $2 tells whether the address is shown. */
const MEMBER_BESIDE = `concat_ws(' ', ${groupNamesSql("u.id", "pl.workspace_id")}, CASE WHEN $2::boolean AND NOT u.is_agent THEN u.email END)`;

const MEMBERS_SQL = `FROM place pl
         JOIN workspace_member wm ON wm.workspace_id = pl.workspace_id
         JOIN auth_user u ON u.id = wm.user_id
         LEFT JOIN place_member pm ON pm.place_id = pl.id AND pm.user_id = u.id
        CROSS JOIN LATERAL (${strongestRoleSql("$1", "u.id")}) s
        WHERE pl.id = $1
          AND u.id IN (SELECT user_id FROM place_member WHERE place_id = $1
                       UNION ALL
                       SELECT gm.user_id FROM place_group pg
                         JOIN account_group_member gm ON gm.group_id = pg.group_id
                        WHERE pg.place_id = $1
                       UNION ALL
                       SELECT app.area_owner($1))`;

/** A guest learns no addresses, also where it manages the place. Nor does a token. */
async function seesEmails(
  client: PoolClient,
  actor: Actor,
  placeId: string,
): Promise<boolean> {
  if (actor.tokenId !== undefined) return false;
  const { rows } = await client.query<{ full: boolean }>(
    "SELECT app.is_full_member(workspace_id, $2) AS full FROM place WHERE id = $1",
    [placeId, actor.accountId],
  );
  return rows[0]?.full ?? false;
}

const foundSql = (words: string) =>
  `(${words}::text[] = '{}' OR (SELECT m.rank FROM ${matchSql(words, "u.name", MEMBER_BESIDE)} m) < ${NO_MATCH})`;

/** Sort key of the last entry of a page: lower-cased name, then account. */
export type PlaceMemberCursor = { name: string; id: string };

export type PlaceMemberPage = {
  items: PlaceMember[];
  /** Where the next page starts; null on the last page. */
  next: PlaceMemberCursor | null;
  /** Assignable roles, the one with the fewest permissions first. */
  roles: PlaceRole[];
};

/** One page of the members, sorted by lower(name), account. Null when the actor does not see the place. */
export function listPlaceMembersPage(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  input: {
    limit: number;
    after: PlaceMemberCursor | null;
    /** What somebody typed. Every word has to be in the name, in that of a group or in an address that is shown. */
    search?: string;
  },
): Promise<PlaceMemberPage | null> {
  if (!UUID.test(placeId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(client, kind, placeId, "project.view"))
    ) {
      return null;
    }
    const showsEmail =
      (await clientHasPlacePermission(
        client,
        kind,
        placeId,
        "project.manage",
      )) && (await seesEmails(client, actor, placeId));
    // One extra row tells whether another page follows.
    const { rows } = await client.query<PlaceMember & { sortName: string }>(
      `SELECT ${MEMBER_COLUMNS}, lower(u.name) AS "sortName",
              CASE WHEN $2::boolean AND NOT u.is_agent THEN u.email END AS email
         ${MEMBERS_SQL}
          AND ${foundSql("$6")}
          AND ($3::text IS NULL OR (lower(u.name), u.id) > ($3::text, $4::uuid))
        ORDER BY lower(u.name), u.id
        LIMIT $5`,
      [
        placeId,
        showsEmail,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit + 1,
        searchWords(input.search ?? ""),
      ],
    );
    const roles = await client.query<PlaceRole>(ROLES_SQL, [placeId]);
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => {
        const item: PlaceMember & { sortName?: string } = { ...row };
        delete item.sortName;
        return item;
      }),
      next:
        rows.length > input.limit && last
          ? { name: last.sortName, id: last.userId }
          : null,
      roles: roles.rows,
    };
  });
}

export type PlaceMemberSummary = {
  /** How many match on all pages. */
  total: number;
  /** Names of those who lead the group that is responsible for the place. */
  leads: string[];
  canManage: boolean;
};

/** What a list of the members says besides its page. Null when the actor does not see the place. */
export function getPlaceMemberSummary(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  search = "",
): Promise<PlaceMemberSummary | null> {
  if (!UUID.test(placeId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.manage") =>
      clientHasPlacePermission(client, kind, placeId, permission);
    if (!(await may("project.view"))) return null;
    const canManage = await may("project.manage");
    const { rows } = await client.query<
      Pick<PlaceMemberSummary, "total" | "leads">
    >(
      `SELECT (SELECT count(*)::integer ${MEMBERS_SQL} AND ${foundSql("$3")}) AS total,
              ARRAY(SELECT u.name FROM place_group pg
                      JOIN account_group_member gm ON gm.group_id = pg.group_id AND gm.lead
                      JOIN auth_user u ON u.id = gm.user_id
                     WHERE pg.place_id = $1 AND pg.responsible
                     ORDER BY lower(u.name), u.id) AS leads`,
      [
        placeId,
        canManage && (await seesEmails(client, actor, placeId)),
        searchWords(search),
      ],
    );
    return { ...rows[0]!, canManage };
  });
}

/** The role of the own membership of an account, null without one or when the actor does not see the place. */
export function getOwnPlaceRole(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  userId: string,
): Promise<string | null> {
  if (!UUID.test(placeId) || !UUID.test(userId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(client, kind, placeId, "project.view"))
    ) {
      return null;
    }
    const { rows } = await client.query<{ roleId: string }>(
      `SELECT role_id AS "roleId" FROM place_member WHERE place_id = $1 AND user_id = $2`,
      [placeId, userId],
    );
    return rows[0]?.roleId ?? null;
  });
}

export type AddCandidate = {
  userId: string;
  name: string;
  /** Null for one who was not named by it. */
  email: string | null;
  external: boolean;
  /** Suggested role: commenter for guests, editor for other members. */
  defaultRoleId: string;
};

export type FindCandidateResult =
  | { status: "ok"; candidate: AddCandidate; roles: PlaceRole[] }
  | {
      status:
        | "forbidden"
        | "invalid_email"
        | "not_workspace_member"
        | "already_member";
    };

// Default roles of a new member by workspace role kind. A suggestion shown before the
// confirmation, not a check: the role chosen there is what is stored.
const DEFAULT_ROLE_GUEST = "project_commenter";
const DEFAULT_ROLE_MEMBER = "project_editor";

/**
 * Looks up an address, or an account that was found by a search, among the workspace's members for the
 * confirmation step: who would get access, whether they are external, and the suggested role. Writes nothing.
 * Needs project.manage. An id from outside is checked first, see checkPeople.
 */
export function findAddCandidate(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  who: string | { accountId: string },
): Promise<FindCandidateResult> {
  const accountId = typeof who === "string" ? null : who.accountId;
  const email = typeof who === "string" ? normalizeEmail(who) : null;
  if (!UUID.test(placeId)) return Promise.resolve({ status: "forbidden" });
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(client, kind, placeId, "project.manage"))
    ) {
      return { status: "forbidden" as const };
    }
    if (!email && !accountId) return { status: "invalid_email" as const };
    if (accountId && !UUID.test(accountId)) {
      return { status: "not_workspace_member" as const };
    }
    const place = await client.query<{ workspaceId: string }>(
      `SELECT workspace_id AS "workspaceId" FROM place WHERE id = $1`,
      [placeId],
    );
    const workspaceId = place.rows[0]!.workspaceId;
    const found = await client.query<
      Omit<AddCandidate, "defaultRoleId"> & { already: boolean }
    >(
      `SELECT u.id AS "userId", u.name, $3::text AS email, ${EXTERNAL_SQL} AS external,
              EXISTS (SELECT 1 FROM place_member pm
                       WHERE pm.place_id = $1 AND pm.user_id = u.id)
                OR (app.area_owner($1) = u.id) IS TRUE AS already
         FROM workspace_member wm
         JOIN auth_user u ON u.id = wm.user_id
        WHERE wm.workspace_id = $2 AND (u.email = $3 OR u.id = $4::uuid)`,
      [placeId, workspaceId, email, accountId],
    );
    const row = found.rows[0];
    if (!row) return { status: "not_workspace_member" as const };
    if (row.already) return { status: "already_member" as const };
    const roles = await client.query<PlaceRole>(ROLES_SQL, [placeId]);
    const defaults = await client.query<{ id: string }>(
      `SELECT id FROM role WHERE workspace_id IS NULL AND level = 'project' AND key = $1`,
      [row.external ? DEFAULT_ROLE_GUEST : DEFAULT_ROLE_MEMBER],
    );
    return {
      status: "ok" as const,
      candidate: {
        userId: row.userId,
        name: row.name,
        email: row.email,
        external: row.external,
        defaultRoleId: defaults.rows[0]?.id ?? roles.rows[0]!.id,
      },
      roles: roles.rows,
    };
  });
}

/**
 * Makes the actor the first manager of a place that this transaction created. The database allows
 * it once, and only with the right to create places of the kind in the workspace.
 */
export async function addFirstManager(
  client: PoolClient,
  kind: PlaceKind,
  place: { id: string; workspaceId: string },
  actor: Actor,
): Promise<void> {
  await client.query(
    `INSERT INTO place_member (place_id, workspace_id, user_id, role_id, kind)
     VALUES ($1, $2, $3, app.manager_role(), $4)`,
    [place.id, place.workspaceId, actor.accountId, kind],
  );
}

export type AddPlaceMemberResult =
  | { status: "added" }
  | {
      status:
        | "forbidden"
        | "invalid_role"
        | "not_workspace_member"
        | "already_member";
    };

export function addPlaceMember(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  input: { userId: string; roleId: string },
): Promise<AddPlaceMemberResult> {
  if (!UUID.test(placeId)) return Promise.resolve({ status: "forbidden" });
  return withActingAccount(actor, async (client) => {
    await lockPlace(client, placeId);
    if (
      !(await clientHasPlacePermission(client, kind, placeId, "project.manage"))
    ) {
      return { status: "forbidden" as const };
    }
    if (!UUID.test(input.roleId)) return { status: "invalid_role" as const };
    if (!UUID.test(input.userId))
      return { status: "not_workspace_member" as const };
    const place = await client.query<{ workspaceId: string }>(
      `SELECT workspace_id AS "workspaceId" FROM place WHERE id = $1`,
      [placeId],
    );
    const workspaceId = place.rows[0]!.workspaceId;
    const role = await client.query(
      `SELECT 1 FROM role r JOIN place pl ON pl.id = $2 WHERE r.id = $1 AND ${ASSIGNABLE_SQL}`,
      [input.roleId, placeId],
    );
    if (role.rowCount === 0) return { status: "invalid_role" as const };
    const member = await client.query<{ agent: boolean; private: boolean }>(
      `SELECT app.is_agent_account(wm.user_id) AS agent, pl.kind = 'personal' OR pl.area_id IS NOT NULL AS private
         FROM workspace_member wm JOIN place pl ON pl.id = $3
        WHERE wm.workspace_id = $1 AND wm.user_id = $2`,
      [workspaceId, input.userId, placeId],
    );
    if (!member.rows[0]) return { status: "not_workspace_member" as const };
    if (member.rows[0].agent) {
      if (member.rows[0].private) {
        return { status: "not_workspace_member" as const };
      }
      if (actor.tokenId !== undefined) return { status: "forbidden" as const };
    }
    const owner = await client.query(
      "SELECT 1 WHERE app.area_owner($1) = $2::uuid",
      [placeId, input.userId],
    );
    if (owner.rowCount) return { status: "already_member" as const };
    const inserted = await client.query(
      `INSERT INTO place_member (place_id, workspace_id, user_id, role_id, kind)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (place_id, user_id) DO NOTHING`,
      [placeId, workspaceId, input.userId, input.roleId, kind],
    );
    if (inserted.rowCount === 0) return { status: "already_member" as const };
    return { status: "added" as const };
  });
}

export type ChangePlaceMemberResult =
  | { status: "changed" | "removed" }
  | {
      status: "forbidden" | "invalid_role" | "unknown_member" | "last_manager";
    };

/**
 * Serializes membership changes per place (advisory lock, as for workspace members). Whoever also
 * takes the lock of a group takes that one first.
 */
export async function lockPlace(
  client: { query: (text: string, values: unknown[]) => Promise<unknown> },
  placeId: string,
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    // Lower case, as the database builds the same key from the uuid.
    `project-members:${placeId.toLowerCase()}`,
  ]);
}

export function changePlaceMemberRole(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  userId: string,
  roleId: string,
): Promise<ChangePlaceMemberResult> {
  return changeMember(kind, actor, placeId, userId, roleId);
}

export function removePlaceMember(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  userId: string,
): Promise<ChangePlaceMemberResult> {
  return changeMember(kind, actor, placeId, userId, null);
}

// roleId null removes the member.
async function changeMember(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  userId: string,
  roleId: string | null,
): Promise<ChangePlaceMemberResult> {
  if (!UUID.test(placeId)) return { status: "forbidden" };
  return withActingAccount<ChangePlaceMemberResult>(actor, async (client) => {
    await lockPlace(client, placeId);
    // After the lock: a revocation that committed meanwhile is seen here.
    if (
      !(await clientHasPlacePermission(client, kind, placeId, "project.manage"))
    ) {
      return { status: "forbidden" as const };
    }
    if (!UUID.test(userId)) return { status: "unknown_member" as const };
    if (roleId !== null) {
      if (!UUID.test(roleId)) return { status: "invalid_role" as const };
      const role = await client.query(
        `SELECT 1 FROM role r JOIN place pl ON pl.id = $2
          WHERE r.id = $1 AND ${ASSIGNABLE_SQL}`,
        [roleId, placeId],
      );
      if (role.rowCount === 0) {
        return { status: "invalid_role" as const };
      }
    }
    const member = await client.query<{ agent: boolean }>(
      "SELECT app.is_agent_account(user_id) AS agent FROM place_member WHERE place_id = $1 AND user_id = $2",
      [placeId, userId],
    );
    if (!member.rows[0]) return { status: "unknown_member" as const };
    if (member.rows[0].agent && actor.tokenId !== undefined) {
      return { status: "forbidden" as const };
    }
    if (roleId === null) {
      await client.query(
        "DELETE FROM place_member WHERE place_id = $1 AND user_id = $2",
        [placeId, userId],
      );
      return { status: "removed" as const };
    }
    await client.query(
      "UPDATE place_member SET role_id = $3 WHERE place_id = $1 AND user_id = $2",
      [placeId, userId, roleId],
    );
    return { status: "changed" as const };
  }).catch((error: unknown) => {
    if (isLastManagerError(error)) return { status: "last_manager" as const };
    throw error;
  });
}

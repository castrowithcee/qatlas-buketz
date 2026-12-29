import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { AdministrationDenied } from "@/lib/permissions";
import { matchSql, NO_MATCH } from "@/lib/people/match";
import { searchWords } from "@/lib/people/rules";
import { EXTERNAL_SQL, isLastManagerError } from "@/lib/places";
import {
  groupAdministrationDenied,
  lockGroup,
  pageOf,
  selectGroup,
  UUID,
  type GroupCursor,
} from "./shared";

/**
 * Members of a group: members of its workspace, and no longer than that. The changes, also those
 * that come with the end of a workspace membership, are recorded by triggers.
 */

export type GroupMember = {
  userId: string;
  name: string;
  /** Null unless a signed-in person manages the groups. */
  email: string | null;
  /** Guest of the workspace. Display only, no permission depends on it. */
  external: boolean;
  /** Manages every place the group is responsible for. */
  lead: boolean;
};

export type GroupMemberPage = {
  items: GroupMember[];
  /** Where the next page starts; null on the last page. */
  next: GroupCursor | null;
};

/**
 * The members of a group, sorted by lower(name), account: a page of them, or all without a limit.
 * Null when the group does not exist for the actor.
 */
export function listGroupMembers(
  actor: Actor,
  workspaceId: string,
  groupId: string,
  input: {
    limit: number | null;
    after: GroupCursor | null;
    /** What somebody typed. Every word has to be in the name or in an address that is shown. */
    search?: string;
  } = { limit: null, after: null },
): Promise<GroupMemberPage | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await selectGroup(client, workspaceId, groupId))) return null;
    const denied = await groupAdministrationDenied(client, actor, workspaceId);
    // One extra row tells whether another page follows.
    const { rows } = await client.query<
      GroupMember & { id: string; sortName: string }
    >(
      `SELECT u.id, u.id AS "userId", u.name, lower(u.name) AS "sortName",
              CASE WHEN $2::boolean THEN u.email END AS email, ${EXTERNAL_SQL} AS external, gm.lead
         FROM account_group_member gm
         JOIN workspace_member wm ON wm.workspace_id = gm.workspace_id AND wm.user_id = gm.user_id
         JOIN auth_user u ON u.id = gm.user_id
        CROSS JOIN ${matchSql("$6", "u.name", "CASE WHEN $2::boolean THEN u.email END")} m
        WHERE gm.group_id = $1 AND m.rank IS DISTINCT FROM ${NO_MATCH}
          AND ($3::text IS NULL OR (lower(u.name), u.id) > ($3::text, $4::uuid))
        ORDER BY lower(u.name), u.id
        LIMIT $5`,
      [
        groupId,
        denied === null,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit === null ? null : input.limit + 1,
        searchWords(input.search ?? ""),
      ],
    );
    const { items, next } = pageOf(rows, input.limit);
    return {
      items: items.map(({ userId, name, email, external, lead }) => ({
        userId,
        name,
        email,
        external,
        lead,
      })),
      next,
    };
  });
}

export type GroupMemberCandidate = {
  userId: string;
  name: string;
  email: string;
};

/**
 * The members of the workspace that are not in the group yet, by email. Null unless the actor may
 * change the group: managing groups alone does not open the member list.
 */
export function listGroupMemberCandidates(
  actor: Actor,
  workspaceId: string,
  groupId: string,
): Promise<GroupMemberCandidate[] | null> {
  return withActingAccount(actor, async (client) => {
    if (await groupAdministrationDenied(client, actor, workspaceId))
      return null;
    if (!(await selectGroup(client, workspaceId, groupId))) return null;
    const { rows } = await client.query<GroupMemberCandidate>(
      `SELECT u.id AS "userId", u.name, u.email
         FROM workspace_member wm
         JOIN auth_user u ON u.id = wm.user_id
        WHERE wm.workspace_id = $1
          AND NOT EXISTS (SELECT 1 FROM account_group_member gm
                           WHERE gm.group_id = $2 AND gm.user_id = u.id)
        ORDER BY lower(u.email), u.id`,
      [workspaceId, groupId],
    );
    return rows;
  });
}

export type AddGroupMemberResult =
  | { status: "added" }
  | {
      status:
        | AdministrationDenied
        /**
         * The group gives rights that the actor may not give. Nothing may tell where: not the
         * places, not their names or number. An owner can help.
         */
        | "group_not_assignable"
        | "not_workspace_member"
        | "already_member";
    };

/**
 * Adds a member of the workspace, also the actor itself. It takes the rights of every role of the
 * group in the place of that role, and managing the base of every app that the group has access to
 * and the place of every page that is shared with it or names it as an editor (app.may_fill_group):
 * managing groups alone opens no content.
 */
export function addGroupMember(
  actor: Actor,
  workspaceId: string,
  groupId: string,
  userId: string,
): Promise<AddGroupMemberResult> {
  if (!UUID.test(groupId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount<AddGroupMemberResult>(actor, async (client) => {
    await lockGroup(client, groupId);
    // After the lock: a role that was given or a revocation that committed meanwhile is seen here.
    const denied = await groupAdministrationDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    if (!(await selectGroup(client, workspaceId, groupId))) {
      return { status: "not_found" };
    }
    const fill = await client.query<{ allowed: boolean }>(
      "SELECT app.may_fill_group($1) AS allowed",
      [groupId],
    );
    if (!fill.rows[0]!.allowed) return { status: "group_not_assignable" };
    if (!UUID.test(userId)) return { status: "not_workspace_member" };
    const member = await client.query(
      "SELECT 1 FROM workspace_member WHERE workspace_id = $1 AND user_id = $2",
      [workspaceId, userId],
    );
    if (member.rowCount === 0) return { status: "not_workspace_member" };
    const inserted = await client.query(
      `INSERT INTO account_group_member (group_id, workspace_id, user_id)
       VALUES ($1, $2, $3) ON CONFLICT (group_id, user_id) DO NOTHING`,
      [groupId, workspaceId, userId],
    );
    return { status: inserted.rowCount === 0 ? "already_member" : "added" };
  });
}

export type RemoveGroupMemberResult =
  | { status: "removed" }
  | {
      status:
        | AdministrationDenied
        | "unknown_member"
        /** Somewhere nobody else would manage the place. */
        | "last_manager";
    };

/** Removes a member, who loses what they had through the group alone. */
export function removeGroupMember(
  actor: Actor,
  workspaceId: string,
  groupId: string,
  userId: string,
): Promise<RemoveGroupMemberResult> {
  if (!UUID.test(groupId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount<RemoveGroupMemberResult>(actor, async (client) => {
    await lockGroup(client, groupId);
    const denied = await groupAdministrationDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    if (!(await selectGroup(client, workspaceId, groupId))) {
      return { status: "not_found" };
    }
    if (!UUID.test(userId)) return { status: "unknown_member" };
    const removed = await client.query(
      "DELETE FROM account_group_member WHERE group_id = $1 AND user_id = $2",
      [groupId, userId],
    );
    return { status: removed.rowCount === 0 ? "unknown_member" : "removed" };
  }).catch((error: unknown) => {
    if (isLastManagerError(error)) return { status: "last_manager" as const };
    throw error;
  });
}

export type ChangeGroupLeadResult =
  | { status: "changed" }
  | {
      status:
        | AdministrationDenied
        /**
         * The group is responsible for places that the actor may not manage. Nothing may tell where.
         * An owner can help.
         */
        | "group_not_assignable"
        | "unknown_member"
        /** Somewhere nobody else would manage the place. */
        | "last_manager";
    };

/**
 * Makes a member a lead of the group, also the actor itself, or no longer. A lead manages every
 * place the group is responsible for, so the first takes that right there (app.may_lead_group).
 */
export function changeGroupLead(
  actor: Actor,
  workspaceId: string,
  groupId: string,
  userId: string,
  lead: boolean,
): Promise<ChangeGroupLeadResult> {
  if (!UUID.test(groupId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount<ChangeGroupLeadResult>(actor, async (client) => {
    await lockGroup(client, groupId);
    const denied = await groupAdministrationDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    if (!(await selectGroup(client, workspaceId, groupId))) {
      return { status: "not_found" };
    }
    if (!UUID.test(userId)) return { status: "unknown_member" };
    const { rows } = await client.query<{ lead: boolean; allowed: boolean }>(
      `SELECT gm.lead, app.may_lead_group(gm.group_id) AS allowed
         FROM account_group_member gm WHERE gm.group_id = $1 AND gm.user_id = $2`,
      [groupId, userId],
    );
    if (!rows[0]) return { status: "unknown_member" };
    if (rows[0].lead === lead) return { status: "changed" };
    if (lead && !rows[0].allowed) return { status: "group_not_assignable" };
    await client.query(
      "UPDATE account_group_member SET lead = $3 WHERE group_id = $1 AND user_id = $2",
      [groupId, userId, lead],
    );
    return { status: "changed" };
  }).catch((error: unknown) => {
    if (isLastManagerError(error)) return { status: "last_manager" as const };
    throw error;
  });
}

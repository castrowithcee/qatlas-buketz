import type { PoolClient } from "pg";
import { checkWorkspacePermission } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { sendMail, type Mail } from "@/lib/mail";
import { addMember, type AddMemberResult } from "./members";

/**
 * Bringing somebody into a workspace as a guest, because a page or an app is shared with their address. What is shared
 * waits for the invitation, see app.accept_open_workspace_invitations.
 */

export type PendingInvitation = {
  id: string;
  /** Issued for shares and access to apps alone, so it ends with the last of them. */
  only_shares: boolean;
  open: boolean;
};

export type BringGuestResult =
  | { status: "member"; accountId: string }
  /** previous: what was there before, a new invitation was only mailed when that was not open. */
  | { status: "invited"; previous: PendingInvitation | null }
  | Exclude<AddMemberResult, { status: "added" | "invited" | "forbidden" }>
  /** The address is not in the workspace, and the actor may not bring anybody there. */
  | { status: "may_not_invite" }
  | { status: "not_workspace_member" };

/**
 * On the way that adds members: an existing account becomes a member at once, an unknown address gets an invitation.
 * That needs members.manage and a confirmed TOTP. Not for a member, see selectMember, and never in a transaction.
 */
export async function bringGuest(
  headers: Headers,
  actor: Actor,
  workspaceId: string,
  { email, name, placeId }: { email: string; name?: string; placeId: string },
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<BringGuestResult> {
  const check = await checkWorkspacePermission(
    headers,
    workspaceId,
    "members.manage",
  );
  if (!check.ok) {
    return check.reason === "forbidden"
      ? { status: "may_not_invite" }
      : { status: check.reason };
  }
  const previous = await withActingAccount(actor, (client) =>
    selectPending(client, workspaceId, email),
  );
  if (previous?.open) return { status: "invited", previous };
  const roleId = await withActingAccount(actor, selectGuestRole);
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<{ private: boolean }>(
      `SELECT kind = 'personal' OR area_id IS NOT NULL AS private FROM place WHERE id = $1`,
      [placeId],
    ),
  );
  const added = await addMember(
    headers,
    workspaceId,
    { email, name, roleId },
    deliver,
    rows[0]!.private,
  );
  if (added.status === "invited") return { status: "invited", previous };
  if (added.status === "added" || added.status === "already_member") {
    const accountId = await withActingAccount(actor, (client) =>
      selectMember(client, workspaceId, email),
    );
    return accountId
      ? { status: "member", accountId }
      : { status: "not_workspace_member" };
  }
  return added.status === "forbidden" ? { status: "may_not_invite" } : added;
}

/** Has a new invitation end with what it was issued for. One that somebody has issued for the workspace stays. */
export async function bindInvitation(
  client: PoolClient,
  invitationId: string,
  previous: PendingInvitation | null,
): Promise<void> {
  if (previous && (previous.open || !previous.only_shares)) return;
  await client.query("UPDATE invitation SET only_shares = true WHERE id = $1", [
    invitationId,
  ]);
}

export async function selectMember(
  client: PoolClient,
  workspaceId: string,
  email: string,
): Promise<string | undefined> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT u.id FROM workspace_member wm JOIN auth_user u ON u.id = wm.user_id
      WHERE wm.workspace_id = $1 AND u.email = $2`,
    [workspaceId, email],
  );
  return rows[0]?.id;
}

/**
 * The invitation of the address that is not accepted yet, also an expired one. app.invitation has no
 * row level security: the caller has confirmed members.manage in the workspace.
 */
export async function selectPending(
  client: PoolClient,
  workspaceId: string,
  email: string,
): Promise<PendingInvitation | null> {
  const { rows } = await client.query<PendingInvitation>(
    `SELECT id, only_shares, expires_at > now() AS open FROM invitation
      WHERE workspace_id = $1 AND email = $2 AND accepted_at IS NULL`,
    [workspaceId, email],
  );
  return rows[0] ?? null;
}

async function selectGuestRole(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM role WHERE workspace_id IS NULL AND level = 'workspace' AND key = 'guest'",
  );
  return rows[0]!.id;
}

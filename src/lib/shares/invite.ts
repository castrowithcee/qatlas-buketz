import type { PoolClient } from "pg";
import { checkWorkspacePermission, getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { normalizeEmail } from "@/lib/auth/email";
import { withActingAccount } from "@/lib/db";
import { sendMail, type Mail } from "@/lib/mail";
import { addMember, type AddMemberResult } from "@/lib/workspaces/members";
import {
  insertShare,
  sharePageWithAccount,
  type ShareInput,
  type SharePageResult,
} from "./manage";
import {
  isShareRole,
  lockManagedPage,
  selectManagedPage,
  selectShares,
  type PageShare,
} from "./shared";

export type InvitePersonResult =
  | SharePageResult
  /** The share waits for the invitation. `mailed` is false where one was open already. */
  | { status: "invited"; share: PageShare; mailed: boolean }
  | Exclude<AddMemberResult, { status: "added" | "invited" | "forbidden" }>
  /** The address is not in the workspace, and the actor may not bring anybody there. */
  | { status: "may_not_invite" };

type Pending = { id: string; only_shares: boolean; open: boolean };

/**
 * Shares the page with an address. A member of the workspace gets the share at once. Everybody else
 * comes as a guest first, on the way that adds members: an existing account at once, an unknown
 * address by an invitation, and the share arises when it is accepted. That needs members.manage and a
 * confirmed TOTP as well. The mail and the list of the invitations of the workspace name no page.
 */
export async function invitePerson(
  headers: Headers,
  pageId: string,
  input: ShareInput & { email: string; name?: string },
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<InvitePersonResult | { status: "unauthenticated" }> {
  const session = await getSessionFor(headers);
  if (!session) return { status: "unauthenticated" };
  const actor = accountActor(session.user.id);
  const email = normalizeEmail(input.email);
  const { roleId, subpages } = input;

  const page = await withActingAccount(actor, async (client) => {
    const found = await selectManagedPage(client, actor, pageId);
    if (found.status !== "ok") return found;
    if (!email) return { status: "invalid_email" as const };
    if (!(await isShareRole(client, roleId))) {
      return { status: "invalid_role" as const };
    }
    const member = await selectMember(client, found.workspaceId, email);
    return { ...found, email, member };
  });
  if (page.status !== "ok") return page;
  const { workspaceId } = page;
  const share = (accountId: string) =>
    sharePageWithAccount(actor, pageId, accountId, { roleId, subpages });
  if (page.member) return share(page.member);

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
    selectPending(client, workspaceId, page.email),
  );
  if (!previous?.open) {
    const guest = await withActingAccount(actor, selectGuestRole);
    const added = await addMember(
      headers,
      workspaceId,
      { email: page.email, name: input.name, roleId: guest },
      deliver,
    );
    if (added.status === "added" || added.status === "already_member") {
      const member = await withActingAccount(actor, (client) =>
        selectMember(client, workspaceId, page.email),
      );
      return member ? share(member) : { status: "not_workspace_member" };
    }
    if (added.status === "forbidden") return { status: "may_not_invite" };
    if (added.status !== "invited") return added;
  }
  return withActingAccount(actor, (client) =>
    awaitInvitation(client, actor, pageId, page.email, previous, {
      roleId,
      subpages,
    }),
  );
}

/** Adds the share that waits for the open invitation, or renews it with a new invitation. */
async function awaitInvitation(
  client: PoolClient,
  actor: Actor,
  pageId: string,
  email: string,
  previous: Pending | null,
  input: ShareInput,
): Promise<InvitePersonResult> {
  const page = await lockManagedPage(client, actor, pageId);
  if (page.status !== "ok") return page;
  const invitation = await selectPending(client, page.workspaceId, email);
  // Accepted or withdrawn in the meantime.
  if (!invitation) return { status: "not_workspace_member" };
  const mailed = !previous?.open;
  const holder = { column: "invitation_id" as const, id: invitation.id };
  let share = await insertShare(client, actor, page, holder, input);
  if (!share) {
    if (!mailed) return { status: "already_shared" };
    await client.query(
      `UPDATE page_share SET role_id = $3, subpages = $4
        WHERE page_id = $1 AND invitation_id = $2`,
      [page.id, invitation.id, input.roleId, input.subpages],
    );
    share = (
      await selectShares(client, "s.page_id = $1 AND s.invitation_id = $2", [
        page.id,
        invitation.id,
      ])
    )[0]!;
  }
  // One that somebody has issued for the workspace stays when the shares end.
  if (mailed && (!previous || previous.only_shares)) {
    await client.query(
      "UPDATE invitation SET only_shares = true WHERE id = $1",
      [invitation.id],
    );
  }
  return { status: "invited", share: share!, mailed };
}

async function selectMember(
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
async function selectPending(
  client: PoolClient,
  workspaceId: string,
  email: string,
): Promise<Pending | null> {
  const { rows } = await client.query<Pending>(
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

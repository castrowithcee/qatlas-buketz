import type { PoolClient } from "pg";
import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { normalizeEmail } from "@/lib/auth/email";
import { withActingAccount } from "@/lib/db";
import { sendMail, type Mail } from "@/lib/mail";
import {
  bindInvitation,
  bringGuest,
  selectMember,
  selectPending,
  type BringGuestResult,
  type PendingInvitation,
} from "@/lib/workspaces/guests";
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
  | Exclude<BringGuestResult, { status: "member" | "invited" }>;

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

  const guest = await bringGuest(
    headers,
    actor,
    workspaceId,
    { email: page.email, name: input.name, placeId: page.placeId },
    deliver,
  );
  if (guest.status === "member") return share(guest.accountId);
  if (guest.status !== "invited") return guest;
  return withActingAccount(actor, (client) =>
    awaitInvitation(client, actor, pageId, page.email, guest.previous, {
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
  previous: PendingInvitation | null,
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
  await bindInvitation(client, invitation.id, previous);
  return { status: "invited", share: share!, mailed };
}

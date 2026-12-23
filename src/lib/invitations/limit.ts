import {
  HOUR,
  takeAttempt,
  type AttemptLimit,
} from "@/lib/rate-limit/attempts";

export const INVITATION_MAILS = 200;

export type InvitationLimited = { status: "limited"; retryAfter: number };

/** workspaceId null: accounts that instance admins invite without a workspace. */
export const invitationLimit = (workspaceId: string | null): AttemptLimit => ({
  kind: "invitation-mails",
  who: workspaceId?.toLowerCase() ?? "instance",
  capacity: INVITATION_MAILS,
  windowSeconds: HOUR,
});

/**
 * Runs what mails somebody that they are invited, unless the workspace has sent too many. Call it
 * after the check of the permission, and never in a transaction. Without a mail nothing counts.
 */
export async function withInvitationMail<T>(
  workspaceId: string | null,
  invite: () => Promise<T>,
  isMailed: (result: T) => boolean,
): Promise<T | InvitationLimited> {
  const mail = await takeAttempt([invitationLimit(workspaceId)]);
  if (mail.refusedFor > 0) {
    return { status: "limited", retryAfter: mail.refusedFor };
  }
  let mailed = false;
  try {
    const result = await invite();
    mailed = isMailed(result);
    return result;
  } finally {
    if (!mailed) await mail.giveBack();
  }
}

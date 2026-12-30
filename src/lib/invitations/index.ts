import { checkInstanceAdmin, type InstanceAdminCheck } from "@/lib/auth/access";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  readAuthEnv,
} from "@/lib/auth/config";
import { normalizeEmail } from "@/lib/auth/email";
import { INVITATION_PREFIX } from "@/lib/auth/routes";
import { getAuth } from "@/lib/auth/server";
import { accountActor } from "@/lib/auth/actor";
import { query, withActingAccount, withTransaction } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { sendMail, type Mail } from "@/lib/mail";
import { withInvitationMail, type InvitationLimited } from "./limit";
import {
  createInvitationToken,
  hashInvitationToken,
  isInvitationTokenFormat,
} from "./token";

/** Long enough for someone who reads mail only now and then; the link works once. */
export const INVITATION_EXPIRES_IN = 60 * 60 * 24 * 7;
export const INVITATION_DAYS = INVITATION_EXPIRES_IN / (60 * 60 * 24);
const NAME_MAX_LENGTH = 200;

export function invitationMailText(
  url: string,
  workspaceName?: string,
): Omit<Mail, "to"> {
  return {
    subject: "Qatlas One: Einladung",
    text:
      (workspaceName
        ? `Du bist zum Workspace „${workspaceName}“ in Qatlas One eingeladen.`
        : "Du bist zu Qatlas One eingeladen.") +
      " Über diesen Link legst du dein Passwort fest und aktivierst dein Konto:\n\n" +
      `${url}\n\n` +
      `Der Link gilt ${INVITATION_DAYS} Tage und nur einmal. Erwartest du keine Einladung, ignoriere diese Mail.`,
  };
}

export type IssueInvitationResult =
  | { status: "sent"; email: string; replaced: boolean }
  | { status: "invalid_email" | "account_exists" | "mail_failed" };

export type CreateInvitationResult =
  | IssueInvitationResult
  | InvitationLimited
  | { status: Exclude<InstanceAdminCheck, { ok: true }>["reason"] };

// An account counts as existing once it can sign in; one without a password is completed instead.
const HAS_PASSWORD = `EXISTS (SELECT 1 FROM auth_user u JOIN auth_account a ON a.user_id = u.id
                               WHERE u.email = invitation.email AND a.provider_id = 'credential'
                                 AND a.password IS NOT NULL)`;

const IS_LOCKED = `EXISTS (SELECT 1 FROM auth_user u
                            WHERE u.email = invitation.email AND u.locked_at IS NOT NULL)`;

/**
 * Invites an address on behalf of an instance admin and sends the link. Gated here, not only
 * in the calling action, so that every future caller goes through the same check.
 */
export async function createInvitation(
  headers: Headers,
  input: { email: string; name?: string },
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<CreateInvitationResult> {
  const check = await checkInstanceAdmin(headers);
  if (!check.ok) return { status: check.reason };
  const invitedBy = check.session.user.id;
  const result = await withInvitationMail<IssueInvitationResult>(
    null,
    () => issueInvitation({ ...input, invitedBy }, deliver),
    ({ status }) => status === "sent",
  );
  if (result.status === "sent") {
    await withActingAccount(accountActor(invitedBy), (client) =>
      client.query("SELECT app.record_account_invited($1)", [result.email]),
    );
  }
  return result;
}

/**
 * Stores and sends an invitation. Does NOT check who may invite: the caller has to have checked
 * the right to do so (instance admin for an account, members.manage for the workspace), and to count
 * the mail with withInvitationMail. With
 * `workspace` the invitation carries workspace and role, and accepting it creates the membership.
 * There is one open invitation per address and workspace, and one for an invitation without
 * workspace; a new one replaces the older of the same kind, so the older link stops working. The
 * database checks the role of a workspace invitation against the rights of `invitedBy`.
 */
export async function issueInvitation(
  input: {
    email: string;
    name?: string;
    invitedBy: string;
    workspace?: {
      id: string;
      name: string;
      roleId: string;
      /** For something in a personal area, see addMember. */
      fromPrivate?: boolean;
    };
  },
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<IssueInvitationResult> {
  const email = normalizeEmail(input.email);
  if (!email) return { status: "invalid_email" };
  const name = (input.name ?? "").trim().slice(0, NAME_MAX_LENGTH) || null;
  const workspace = input.workspace;

  // The caller may learn that the account exists; nobody else sees this answer.
  const exists = await query<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM auth_user u JOIN auth_account a ON a.user_id = u.id
                     WHERE u.email = $1 AND a.provider_id = 'credential'
                       AND a.password IS NOT NULL) AS exists`,
    [email],
  );
  if (exists.rows[0]!.exists) return { status: "account_exists" };

  const { token, hash } = createInvitationToken();
  const scope = workspace
    ? "workspace_id = $6"
    : "workspace_id IS NULL AND $6::uuid IS NULL";
  const run: typeof query = (text, values) =>
    workspace
      ? withActingAccount(accountActor(input.invitedBy), (client) =>
          client.query(text, values),
        )
      : query(text, values);
  const created = await run<{ id: string; replaced: boolean }>(
    `WITH previous AS (SELECT 1 FROM invitation
                        WHERE email = $1 AND accepted_at IS NULL AND ${scope})
     INSERT INTO invitation
       (email, name, token_hash, expires_at, invited_by, workspace_id, role_id, from_private)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4), $5, $6, $7, $8)
     ON CONFLICT ${
       workspace
         ? "(email, workspace_id) WHERE accepted_at IS NULL AND workspace_id IS NOT NULL"
         : "(email) WHERE accepted_at IS NULL AND workspace_id IS NULL"
     } DO UPDATE
       SET name = EXCLUDED.name, token_hash = EXCLUDED.token_hash,
           expires_at = EXCLUDED.expires_at, invited_by = EXCLUDED.invited_by,
           role_id = EXCLUDED.role_id, only_shares = false, created_at = now(),
           from_private = EXCLUDED.from_private
     RETURNING id, EXISTS (SELECT 1 FROM previous) AS replaced`,
    [
      email,
      name,
      hash,
      INVITATION_EXPIRES_IN,
      input.invitedBy,
      workspace?.id ?? null,
      workspace?.roleId ?? null,
      workspace?.fromPrivate ?? false,
    ],
  );
  const { id, replaced } = created.rows[0]!;

  const url = new URL(INVITATION_PREFIX + token, readAuthEnv().publicUrl).href;
  try {
    await deliver({ to: email, ...invitationMailText(url, workspace?.name) });
  } catch (error) {
    log("error", "invitation mail failed", {
      invitation: id,
      ...errorFields(error),
    });
    // A link nobody received must not stay usable or listed as open.
    await run("DELETE FROM invitation WHERE id = $1 AND token_hash = $2", [
      id,
      hash,
    ]);
    return { status: "mail_failed" };
  }
  return { status: "sent", email, replaced };
}

export type OpenInvitation = {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
  expiresAt: Date;
  expired: boolean;
};

/**
 * Open invitations without workspace (the instance admin's), newest first; never the token or
 * its hash. Invitations into a workspace belong to that workspace's member management.
 */
export async function listOpenInvitations(
  headers: Headers,
): Promise<OpenInvitation[]> {
  const check = await checkInstanceAdmin(headers);
  if (!check.ok) throw new Error(`Not allowed: ${check.reason}`);
  const result = await query<OpenInvitation>(
    `SELECT id, email, name, created_at AS "createdAt", expires_at AS "expiresAt",
            expires_at <= now() AS expired
       FROM invitation
      WHERE accepted_at IS NULL AND workspace_id IS NULL
      ORDER BY created_at DESC
      LIMIT 200`,
  );
  return result.rows;
}

/**
 * The address of a usable invitation, or null. Unknown, expired, used, already completed, locked
 * accounts and a deleted workspace all give the same null, so the answer tells nothing beyond "this
 * link works".
 */
export async function verifyInvitation(
  token: string,
): Promise<{ email: string } | null> {
  if (!isInvitationTokenFormat(token)) return null;
  const result = await query<{ email: string }>(
    `SELECT email FROM invitation
      WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now()
        AND NOT app.is_workspace_deleted(workspace_id)
        AND NOT ${HAS_PASSWORD} AND NOT ${IS_LOCKED}`,
    [hashInvitationToken(token)],
  );
  return result.rows[0] ?? null;
}

export type AcceptInvitationResult =
  | {
      status: "accepted";
      /** The address of the app that the invitation was for and nothing else. */
      app: string | null;
    }
  | { status: "invalid" | "weak_password" };

/**
 * Creates the account (or completes one without a password, such as a bootstrap admin who
 * never set it) with the given password and uses up the invitation, all in one transaction.
 */
export async function acceptInvitation(
  token: string,
  password: string,
): Promise<AcceptInvitationResult> {
  if (
    password.length < PASSWORD_MIN_LENGTH ||
    password.length > PASSWORD_MAX_LENGTH
  ) {
    return { status: "weak_password" };
  }
  // Checked before hashing so that invalid links cost no hashing work.
  const usable = await verifyInvitation(token);
  if (!usable) return { status: "invalid" };
  const passwordHash = await (await getAuth().$context).password.hash(password);

  return withTransaction<AcceptInvitationResult>(async (client) => {
    // One acceptance per address at a time: each locks its own invitation, the account and then the
    // other invitations of the address, so two of them would deadlock.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('invitation:' || $1, 0))",
      [usable.email],
    );
    const found = await client.query<{
      id: string;
      email: string;
      name: string | null;
    }>(
      `SELECT id, email, name FROM invitation
        WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now()
          AND NOT app.is_workspace_deleted(workspace_id)
          FOR UPDATE`,
      [hashInvitationToken(token)],
    );
    const invitation = found.rows[0];
    if (!invitation) return { status: "invalid" };

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO auth_user (name, email, email_verified)
       VALUES ($1, $2, true)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
      [invitation.name ?? invitation.email.split("@")[0], invitation.email],
    );
    let userId = inserted.rows[0]?.id;
    if (!userId) {
      const existing = await client.query<{
        id: string;
        has_password: boolean;
        locked: boolean;
      }>(
        `SELECT u.id, u.locked_at IS NOT NULL AS locked,
                EXISTS (SELECT 1 FROM auth_account a
                               WHERE a.user_id = u.id AND a.provider_id = 'credential'
                                 AND a.password IS NOT NULL) AS has_password
           FROM auth_user u WHERE u.email = $1 FOR UPDATE`,
        [invitation.email],
      );
      const row = existing.rows[0]!;
      // An invitation never overwrites a password; that is what the reset is for.
      if (row.has_password || row.locked) return { status: "invalid" };
      userId = row.id;
    }

    const updated = await client.query(
      `UPDATE auth_account SET password = $2, updated_at = now()
        WHERE user_id = $1 AND provider_id = 'credential'`,
      [userId, passwordHash],
    );
    if (updated.rowCount === 0) {
      // Same shape as Better Auth's own sign-up: account_id is the user id.
      await client.query(
        `INSERT INTO auth_account (account_id, provider_id, user_id, password, updated_at)
         VALUES ($1, 'credential', $2, $3, now())`,
        [userId, userId, passwordHash],
      );
    }
    // The mailbox is proven by the link.
    await client.query(
      "UPDATE auth_user SET email_verified = true, updated_at = now() WHERE id = $1",
      [userId],
    );
    await client.query("DELETE FROM auth_session WHERE user_id = $1", [userId]);
    await client.query(
      "UPDATE invitation SET accepted_at = now() WHERE id = $1",
      [invitation.id],
    );
    // Asked first, because below the access goes over to the account.
    const { rows } = await client.query<{ app: string | null }>(
      "SELECT app.invited_app($1) AS app",
      [invitation.id],
    );
    // The address is an account now: this and its other open workspace invitations become
    // memberships, all in one call because it locks the workspaces in a fixed order. No session
    // here, so the policies would refuse a plain insert. The function acts only for an invitation
    // accepted in this very transaction and never changes an existing membership.
    await client.query("SELECT app.accept_open_workspace_invitations($1, $2)", [
      invitation.id,
      userId,
    ]);
    return { status: "accepted", app: rows[0]!.app };
  });
}

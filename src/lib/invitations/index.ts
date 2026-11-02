import { checkInstanceAdmin, type InstanceAdminCheck } from "@/lib/auth/access";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  readAuthEnv,
} from "@/lib/auth/config";
import { normalizeEmail } from "@/lib/auth/email";
import { INVITATION_PREFIX } from "@/lib/auth/routes";
import { getAuth } from "@/lib/auth/server";
import { query, withTransaction } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { sendMail, type Mail } from "@/lib/mail";
import {
  createInvitationToken,
  hashInvitationToken,
  isInvitationTokenFormat,
} from "./token";

/** Long enough for someone who reads mail only now and then; the link works once. */
export const INVITATION_EXPIRES_IN = 60 * 60 * 24 * 7;
export const INVITATION_DAYS = INVITATION_EXPIRES_IN / (60 * 60 * 24);
const NAME_MAX_LENGTH = 200;

export function invitationMailText(url: string): Omit<Mail, "to"> {
  return {
    subject: "Buketz: Einladung",
    text:
      "Du bist zu Buketz eingeladen. Über diesen Link legst du dein Passwort fest und aktivierst dein Konto:\n\n" +
      `${url}\n\n` +
      `Der Link gilt ${INVITATION_DAYS} Tage und nur einmal. Erwartest du keine Einladung, ignoriere diese Mail.`,
  };
}

export type CreateInvitationResult =
  | { status: "sent"; email: string; replaced: boolean }
  | {
      status: Exclude<InstanceAdminCheck, { ok: true }>["reason"];
    }
  | { status: "invalid_email" | "account_exists" | "mail_failed" };

// An account counts as existing once it can sign in; one without a password is completed instead.
const HAS_PASSWORD = `EXISTS (SELECT 1 FROM auth_user u JOIN auth_account a ON a.user_id = u.id
                               WHERE u.email = invitation.email AND a.provider_id = 'credential'
                                 AND a.password IS NOT NULL)`;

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
  const email = normalizeEmail(input.email);
  if (!email) return { status: "invalid_email" };
  const name = (input.name ?? "").trim().slice(0, NAME_MAX_LENGTH) || null;

  // The admin may learn that the account exists; nobody else sees this answer.
  const exists = await query<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM auth_user u JOIN auth_account a ON a.user_id = u.id
                     WHERE u.email = $1 AND a.provider_id = 'credential'
                       AND a.password IS NOT NULL) AS exists`,
    [email],
  );
  if (exists.rows[0]!.exists) return { status: "account_exists" };

  const { token, hash } = createInvitationToken();
  const created = await query<{ id: string; replaced: boolean }>(
    `WITH previous AS (SELECT 1 FROM invitation WHERE email = $1 AND accepted_at IS NULL)
     INSERT INTO invitation (email, name, token_hash, expires_at, invited_by)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4), $5)
     ON CONFLICT (email) WHERE accepted_at IS NULL DO UPDATE
       SET name = EXCLUDED.name, token_hash = EXCLUDED.token_hash,
           expires_at = EXCLUDED.expires_at, invited_by = EXCLUDED.invited_by,
           created_at = now()
     RETURNING id, EXISTS (SELECT 1 FROM previous) AS replaced`,
    [email, name, hash, INVITATION_EXPIRES_IN, check.session.user.id],
  );
  const { id, replaced } = created.rows[0]!;

  const url = new URL(INVITATION_PREFIX + token, readAuthEnv().publicUrl).href;
  try {
    await deliver({ to: email, ...invitationMailText(url) });
  } catch (error) {
    log("error", "invitation mail failed", {
      invitation: id,
      ...errorFields(error),
    });
    // A link nobody received must not stay usable or listed as open.
    await query("DELETE FROM invitation WHERE id = $1 AND token_hash = $2", [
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

/** Invitations not accepted yet, newest first; never the token or its hash. */
export async function listOpenInvitations(
  headers: Headers,
): Promise<OpenInvitation[]> {
  const check = await checkInstanceAdmin(headers);
  if (!check.ok) throw new Error(`Not allowed: ${check.reason}`);
  const result = await query<OpenInvitation>(
    `SELECT id, email, name, created_at AS "createdAt", expires_at AS "expiresAt",
            expires_at <= now() AS expired
       FROM invitation
      WHERE accepted_at IS NULL
      ORDER BY created_at DESC
      LIMIT 200`,
  );
  return result.rows;
}

/**
 * The address of a usable invitation, or null. Unknown, expired, used and already completed
 * accounts all give the same null, so the answer tells nothing beyond "this link works".
 */
export async function verifyInvitation(
  token: string,
): Promise<{ email: string } | null> {
  if (!isInvitationTokenFormat(token)) return null;
  const result = await query<{ email: string }>(
    `SELECT email FROM invitation
      WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now()
        AND NOT ${HAS_PASSWORD}`,
    [hashInvitationToken(token)],
  );
  return result.rows[0] ?? null;
}

export type AcceptInvitationResult = "accepted" | "invalid" | "weak_password";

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
    return "weak_password";
  }
  // Checked before hashing so that invalid links cost no hashing work.
  if (!(await verifyInvitation(token))) return "invalid";
  const passwordHash = await (await getAuth().$context).password.hash(password);

  return withTransaction(async (client) => {
    const found = await client.query<{
      id: string;
      email: string;
      name: string | null;
    }>(
      `SELECT id, email, name FROM invitation
        WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now()
          FOR UPDATE`,
      [hashInvitationToken(token)],
    );
    const invitation = found.rows[0];
    if (!invitation) return "invalid";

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
      }>(
        `SELECT u.id, EXISTS (SELECT 1 FROM auth_account a
                               WHERE a.user_id = u.id AND a.provider_id = 'credential'
                                 AND a.password IS NOT NULL) AS has_password
           FROM auth_user u WHERE u.email = $1 FOR UPDATE`,
        [invitation.email],
      );
      const row = existing.rows[0]!;
      // An invitation never overwrites a password; that is what the reset is for.
      if (row.has_password) return "invalid";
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
    return "accepted";
  });
}

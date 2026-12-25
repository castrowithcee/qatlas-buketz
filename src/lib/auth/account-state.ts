import { setTimeZone } from "@/lib/accounts/time-zone";
import { query } from "@/lib/db";
import { errorFields, log } from "@/lib/log";

/**
 * Whether the account is neither locked nor deleted. The database already ends every session of a
 * locked account and refuses a new one, this is the check of everybody who relies on a session.
 */
export async function isAccountOpen(accountId: string): Promise<boolean> {
  const result = await query<{ open: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM auth_user WHERE id = $1 AND locked_at IS NULL) AS open",
    [accountId],
  );
  return result.rows[0]!.open;
}

/** The hash of the password, null without one or if the session given has ended. */
export async function readPassword(
  accountId: string,
  sessionId?: string,
): Promise<string | null> {
  const { rows } = await query<{ password: string | null }>(
    `SELECT password FROM auth_account
      WHERE user_id = $1 AND provider_id = 'credential'
        AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM auth_session WHERE id = $2 AND user_id = $1))`,
    [accountId, sessionId ?? null],
  );
  return rows[0]?.password ?? null;
}

/** Waits for a change of the password that is under way. */
export async function holdsPassword(
  accountId: string,
  password: string | null,
): Promise<boolean> {
  const { rowCount } = await query(
    `SELECT 1 FROM auth_account
      WHERE user_id = $1 AND provider_id = 'credential' AND password = $2
        FOR SHARE`,
    [accountId, password],
  );
  return rowCount === 1;
}

/**
 * pending: the password was right, but the account still owes its second factor. timeZone is what the
 * browser says, taken over while the person has not chosen one.
 */
export async function recordSignIn(
  accountId: string,
  pending: boolean,
  timeZone?: string | null,
): Promise<void> {
  const signedIn = await query(
    `UPDATE auth_user SET last_sign_in_at = now()
      WHERE id = $1 AND NOT ($2 AND COALESCE(two_factor_enabled, false))`,
    [accountId, pending],
  );
  if (!timeZone || !signedIn.rowCount) return;
  try {
    await setTimeZone({ accountId }, timeZone, false);
  } catch (error) {
    // Never a reason to fail a sign-in.
    log("error", "time zone not stored", errorFields(error));
  }
}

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

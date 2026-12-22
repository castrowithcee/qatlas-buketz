import { query } from "@/lib/db";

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

/** pending: the password was right, but the account still owes its second factor. */
export async function recordSignIn(
  accountId: string,
  pending: boolean,
): Promise<void> {
  await query(
    `UPDATE auth_user SET last_sign_in_at = now()
      WHERE id = $1 AND NOT ($2 AND COALESCE(two_factor_enabled, false))`,
    [accountId, pending],
  );
}

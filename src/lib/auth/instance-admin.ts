import type { PoolClient } from "pg";
import { query } from "@/lib/db";

export type InstanceAdminStatus = {
  admin: boolean;
  /** TOTP is set up and was confirmed with a code. */
  totp: boolean;
};

export async function getInstanceAdminStatus(
  userId: string,
): Promise<InstanceAdminStatus> {
  const result = await query<InstanceAdminStatus>(
    `SELECT EXISTS (SELECT 1 FROM instance_admin WHERE user_id = $1) AS admin,
            EXISTS (SELECT 1 FROM auth_user u
                      JOIN auth_two_factor t ON t.user_id = u.id
                     WHERE u.id = $1 AND u.two_factor_enabled AND t.verified) AS totp`,
    [userId],
  );
  return result.rows[0]!;
}

export async function isInstanceAdmin(userId: string): Promise<boolean> {
  return (await getInstanceAdminStatus(userId)).admin;
}

/**
 * TOTP is set up and was confirmed with a code; the condition for every administration. Inside a
 * transaction pass its client.
 */
export async function hasConfirmedTotp(
  userId: string,
  client = { query } as Pick<PoolClient, "query">,
): Promise<boolean> {
  const result = await client.query<{ totp: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM auth_user u
                      JOIN auth_two_factor t ON t.user_id = u.id
                     WHERE u.id = $1 AND u.two_factor_enabled AND t.verified) AS totp`,
    [userId],
  );
  return result.rows[0]!.totp;
}

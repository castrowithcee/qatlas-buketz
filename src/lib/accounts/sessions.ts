import type { Session } from "@/lib/auth/access";
import { query } from "@/lib/db";

export type OwnSession = {
  id: string;
  userAgent: string | null;
  createdAt: Date;
  /** Written once a day while the session is in use. */
  usedAt: Date;
  /** The one that asks. */
  current: boolean;
};

/** The sessions the account is signed in with, the current one first. Never their cookie values. */
export async function listOwnSessions({
  session,
}: Session): Promise<OwnSession[]> {
  const { rows } = await query<OwnSession>(
    `SELECT id, user_agent AS "userAgent", created_at AS "createdAt", updated_at AS "usedAt",
            id = $2 AS current
       FROM auth_session
      WHERE user_id = $1 AND expires_at > now()
      ORDER BY id = $2 DESC, updated_at DESC, id`,
    [session.userId, session.id],
  );
  return rows;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ends another session of the account, or all others without an id. The current one ends by signing
 * out, which also takes care of what lies on the device.
 */
export async function endOtherSessions(
  { session }: Session,
  sessionId?: string,
): Promise<void> {
  if (sessionId !== undefined && !UUID.test(sessionId)) return;
  await query(
    `DELETE FROM auth_session
      WHERE user_id = $1 AND id <> $2 AND ($3::uuid IS NULL OR id = $3)`,
    [session.userId, session.id, sessionId ?? null],
  );
}

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { checkInstanceAdmin, getSessionFor, type Session } from "./access";
import { SIGN_IN_PATH, TOTP_SETUP_PATH } from "./routes";

/** Page-side guards for server components; the proxy check alone is not relied upon. */

/** Null without a session, for what also stands before the sign-in. */
export const optionalSession = cache(async () =>
  getSessionFor(await headers()),
);

export async function requireSession(): Promise<Session> {
  const session = await optionalSession();
  if (!session) redirect(SIGN_IN_PATH);
  return session;
}

export async function requireInstanceAdmin(): Promise<Session> {
  const check = await checkInstanceAdmin(await headers());
  if (check.ok) return check.session;
  if (check.reason === "unauthenticated") redirect(SIGN_IN_PATH);
  if (check.reason === "totp_required") redirect(TOTP_SETUP_PATH);
  // Not an admin: the administration does not exist for this account.
  notFound();
}

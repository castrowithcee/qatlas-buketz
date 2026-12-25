import { isAccountOpen } from "./account-state";
import { accountActor } from "./actor";
import {
  hasWorkspacePermission,
  type WorkspacePermission,
} from "@/lib/permissions";
import { getInstanceAdminStatus, hasConfirmedTotp } from "./instance-admin";
import { isBrowserPrefetch } from "./prefetch";
import { getAuth } from "./server";

export type Session = NonNullable<
  Awaited<ReturnType<ReturnType<typeof getAuth>["api"]["getSession"]>>
>;

/** Validates the session cookie against the database; null without a valid session of an open account. */
export async function getSessionFor(headers: Headers): Promise<Session | null> {
  // The proxy refuses these too, but some paths of the API go past it.
  if (isBrowserPrefetch(headers)) return null;
  // Refreshing the expiry is left to the proxy, which can pass the new cookie on.
  const session = await getAuth().api.getSession({
    headers,
    query: { disableRefresh: true },
  });
  return session && (await isAccountOpen(session.user.id)) ? session : null;
}

export type InstanceAdminCheck =
  | { ok: true; session: Session }
  | { ok: false; reason: "unauthenticated" | "forbidden" | "totp_required" };

/**
 * The gate for every instance administration operation: a valid session of an instance
 * admin whose TOTP is set up and confirmed. Since enabling TOTP ends all older sessions,
 * every session that passes was opened with the second factor or while enabling it.
 */
export async function checkInstanceAdmin(
  headers: Headers,
): Promise<InstanceAdminCheck> {
  const session = await getSessionFor(headers);
  if (!session) return { ok: false, reason: "unauthenticated" };
  const status = await getInstanceAdminStatus(session.user.id);
  if (!status.admin) return { ok: false, reason: "forbidden" };
  if (!status.totp) return { ok: false, reason: "totp_required" };
  return { ok: true, session };
}

export type WorkspacePermissionCheck =
  | { ok: true; session: Session }
  | { ok: false; reason: "unauthenticated" | "forbidden" | "totp_required" };

/**
 * The gate for every administration operation of a workspace: a valid session whose account holds
 * the permission in that workspace and has a confirmed TOTP. The permission comes first, so an
 * account without it learns nothing about its TOTP state. Like checkInstanceAdmin, but through the
 * permission catalog and without any instance admin condition.
 */
export async function checkWorkspacePermission(
  headers: Headers,
  workspaceId: string,
  permission: WorkspacePermission,
): Promise<WorkspacePermissionCheck> {
  const session = await getSessionFor(headers);
  if (!session) return { ok: false, reason: "unauthenticated" };
  if (
    !(await hasWorkspacePermission(
      accountActor(session.user.id),
      workspaceId,
      permission,
    ))
  ) {
    return { ok: false, reason: "forbidden" };
  }
  if (!(await hasConfirmedTotp(session.user.id))) {
    return { ok: false, reason: "totp_required" };
  }
  return { ok: true, session };
}

/** The actor of a valid session (the account), or null; for pages and server actions. */
export async function getSessionActor(
  headers: Headers,
): Promise<ReturnType<typeof accountActor> | null> {
  const session = await getSessionFor(headers);
  return session ? accountActor(session.user.id) : null;
}

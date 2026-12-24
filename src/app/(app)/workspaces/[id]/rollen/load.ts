import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { listRoles } from "@/lib/roles";

/**
 * The access check of the role pages: without roles.manage they do not exist. As on the members
 * page, one who may manage is sent to set up TOTP first.
 */
export async function requireRoles(workspaceId: string) {
  await requireSession();
  const actor = await getSessionActor(await headers());
  const page = actor && (await listRoles(actor, workspaceId));
  if (!page) notFound();
  if (page.denied === "totp_required") redirect(TOTP_SETUP_PATH);
  if (page.denied) notFound();
  return page;
}

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { listGroups } from "@/lib/groups";

/**
 * The access check of the group pages. As on the members page, one who may manage is sent to set
 * up TOTP first. `limit` bounds the groups read, null reads all.
 */
export async function requireGroups(
  workspaceId: string,
  limit: number | null = null,
) {
  const session = await requireSession();
  const actor = await getSessionActor(await headers());
  const page =
    actor && (await listGroups(actor, workspaceId, { limit, after: null }));
  if (!actor || !page) notFound();
  if (page.denied === "totp_required") redirect(TOTP_SETUP_PATH);
  return { session, actor, page, canManage: page.denied === null };
}

export const memberCount = (count: number) =>
  count === 1 ? "1 Mitglied" : `${count} Mitglieder`;

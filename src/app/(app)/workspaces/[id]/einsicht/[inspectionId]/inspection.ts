import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { loadMembersToInspect } from "@/app/_ui/inspection/data";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { requireSession } from "@/lib/auth/page";
import {
  personalAreasPath,
  TOTP_SETUP_PATH,
  workspaceMembersPath,
} from "@/lib/auth/routes";
import { inspectionDenied, listInspections } from "@/lib/inspection";
import { currentActor, ownWorkspace } from "../../../../own-workspaces";

/**
 * Shared by the layout and the page of one request, and reads no object of the area. 404 without the
 * right to look into any. inspection: null for one that is over, of somebody else and made up, all of
 * them alike.
 */
export const requireInspection = cache(
  async (workspaceId: string, inspectionId: string) => {
    await requireSession();
    const actor = await currentActor();
    const denied = actor && (await inspectionDenied(actor, workspaceId));
    if (denied === "totp_required") redirect(TOTP_SETUP_PATH);
    if (!actor || denied) notFound();
    const [all, workspace, timeZone] = await Promise.all([
      listInspections(actor, workspaceId),
      ownWorkspace(workspaceId),
      getTimeZone(actor),
    ]);
    const { former } = await loadMembersToInspect(actor, workspaceId, timeZone);
    const found =
      all.find(
        ({ id, own, state }) => id === inspectionId && own && state === "open",
      ) ?? null;
    const name = found?.member && former.get(found.member.id);
    return {
      actor,
      inspection:
        found && name
          ? { ...found, member: { ...found.member!, name } }
          : found,
      /** Where areas are opened. The list of members lacks those who have left. */
      home:
        workspace?.canManageMembers && former.size === 0
          ? {
              href: workspaceMembersPath(workspaceId),
              label: "Mitglieder",
              back: "Zu den Mitgliedern",
            }
          : {
              href: personalAreasPath(workspaceId),
              label: "Persönliche Bereiche",
              back: "Zu den persönlichen Bereichen",
            },
    };
  },
);

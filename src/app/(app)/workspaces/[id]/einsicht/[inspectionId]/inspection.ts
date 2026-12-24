import { notFound, redirect } from "next/navigation";
import { cache } from "react";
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
    const [all, workspace] = await Promise.all([
      listInspections(actor, workspaceId),
      ownWorkspace(workspaceId),
    ]);
    return {
      actor,
      inspection:
        all.find(
          ({ id, own, state }) =>
            id === inspectionId && own && state === "open",
        ) ?? null,
      /** Where areas are opened. */
      home: workspace?.canManageMembers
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

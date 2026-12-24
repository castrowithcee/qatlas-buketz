import { ownWorkspace } from "@/app/(app)/own-workspaces";
import { getTimeZone } from "@/lib/accounts/time-zone";
import type { Actor } from "@/lib/auth/actor";
import { ownInspectionsPath } from "@/lib/auth/routes";
import { getInspectionSettings } from "@/lib/inspection";
import { getDepartureDays } from "@/lib/personal";
import { ruleSentences } from "@/lib/inspection/text";

export type AreaRulesText = {
  sentences: string[];
  /** What the workspace itself says about it. */
  notice: string;
  /** Who looked into it, only for the owner of the area. */
  logHref: string | null;
};

/** What "Was gilt hier?" says. ownerName: null for the owner of the area. Null without a membership. */
export async function loadAreaRules(
  actor: Actor,
  workspaceId: string,
  ownerName: string | null,
): Promise<AreaRulesText | null> {
  const [settings, workspace, timeZone, days] = await Promise.all([
    getInspectionSettings(actor, workspaceId),
    ownWorkspace(workspaceId),
    getTimeZone(actor),
    getDepartureDays(actor, workspaceId),
  ]);
  if (!settings || !workspace) return null;
  const workspaceName = workspace.name;
  return {
    sentences: [
      ...ruleSentences(settings, { workspaceName, ownerName, timeZone }),
      ...(days
        ? [
            `Nach dem Ausscheiden aus dem Workspace bleibt der Bereich ${days} Tage erhalten und wird dann gelöscht.`,
          ]
        : []),
    ],
    notice: settings.rules.notice,
    logHref: ownerName === null ? ownInspectionsPath(workspaceId) : null,
  };
}

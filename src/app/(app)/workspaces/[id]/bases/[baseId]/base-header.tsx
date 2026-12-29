"use client";

import { Button } from "@/app/_ui/button";
import { HistoryLink } from "@/app/_ui/history/history-link";
import { personalHead, type PersonalPlace } from "@/app/_ui/personal-head";
import { PlaceHeader } from "@/app/_ui/place-header";
import { baseHistoryPath, workspaceBasesPath } from "@/lib/auth/routes";
import { useSelectedLayoutSegments } from "next/navigation";
import type { ReactNode } from "react";
import { useMainAction } from "./main-action";

/** What the account can create in the base: entries, fields and rules, and links between tables. */
type Creates = { entries: boolean; structure: boolean; links: boolean };

/** The label of the main action that the shown page is going to offer. */
function expectedAction(
  [area, id, below]: string[],
  { entries, structure, links }: Creates,
): string | null {
  if (area === "tabellen" && id !== undefined) {
    if (below === undefined) return entries ? "Eintrag" : null;
    return below === "felder" && structure ? "Feld" : null;
  }
  if (area === "beziehungen") return links ? "Verknüpfung" : null;
  return area === "regeln" && structure ? "Regel" : null;
}

export function BaseHeader({
  workspaceId,
  base,
  canManage,
  seesHistory = false,
  creates,
  lock,
  personal,
}: {
  workspaceId: string;
  base: { id: string; name: string; version: number; archived: boolean };
  canManage: boolean;
  seesHistory?: boolean;
  creates?: Creates;
  lock?: ReactNode;
  /** Of a base in a personal area. */
  personal?: PersonalPlace;
}) {
  const action = useMainAction();
  const segments = useSelectedLayoutSegments();
  const [area] = segments;
  const expected = creates && expectedAction(segments, creates);
  const all = workspaceBasesPath(workspaceId);
  return (
    <PlaceHeader
      kind="base"
      workspaceId={workspaceId}
      place={base}
      canManage={canManage}
      back={{ href: all, label: "Zurück zu den Bases" }}
      crumb={{ href: all, label: "Bases" }}
      {...(personal && personalHead(personal))}
      canAddPages={false}
      action={
        <div className="flex items-center gap-1 max-md:gap-0">
          {lock}
          {seesHistory && area !== "verlauf" && (
            <HistoryLink href={baseHistoryPath(workspaceId, base.id)} />
          )}
          {/* The page below offers its action only with a script. Without its room, what stands beside it
              would move under the mouse then. */}
          {!action && expected && (
            <Button look="primary" icon="plus" compact className="invisible">
              {expected}
            </Button>
          )}
          {action && (
            <Button
              look="primary"
              icon="plus"
              compact
              data-tip={`${action.label} anlegen`}
              aria-description={`${action.label} anlegen`}
              onClick={action.run}
            >
              {action.label}
            </Button>
          )}
        </div>
      }
    />
  );
}

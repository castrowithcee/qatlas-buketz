"use client";

import { Button } from "@/app/_ui/button";
import { HistoryLink } from "@/app/_ui/history/history-link";
import { personalHead, type PersonalPlace } from "@/app/_ui/personal-head";
import { PlaceHeader } from "@/app/_ui/place-header";
import { baseHistoryPath, workspaceBasesPath } from "@/lib/auth/routes";
import { useSelectedLayoutSegments } from "next/navigation";
import type { ReactNode } from "react";
import { useMainAction } from "./main-action";

export function BaseHeader({
  workspaceId,
  base,
  canManage,
  seesHistory = false,
  lock,
  personal,
}: {
  workspaceId: string;
  base: { id: string; name: string; version: number; archived: boolean };
  canManage: boolean;
  seesHistory?: boolean;
  lock?: ReactNode;
  /** Of a base in a personal area. */
  personal?: PersonalPlace;
}) {
  const action = useMainAction();
  const [area] = useSelectedLayoutSegments();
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
          {action && (
            <Button
              look="primary"
              icon="plus"
              compact
              title={`${action.label} anlegen`}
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

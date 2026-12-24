"use client";

import { Button } from "@/app/_ui/button";
import { PlaceHeader } from "@/app/_ui/place-header";
import { workspaceBasesPath } from "@/lib/auth/routes";
import { useMainAction } from "./main-action";

export function BaseHeader({
  workspaceId,
  base,
  canManage,
}: {
  workspaceId: string;
  base: { id: string; name: string; version: number; archived: boolean };
  canManage: boolean;
}) {
  const action = useMainAction();
  const all = workspaceBasesPath(workspaceId);
  return (
    <PlaceHeader
      kind="base"
      workspaceId={workspaceId}
      place={base}
      canManage={canManage}
      back={{ href: all, label: "Zurück zu den Bases" }}
      crumb={{ href: all, label: "Bases" }}
      canAddPages={false}
      action={
        action && (
          <Button
            look="primary"
            icon="plus"
            compact
            title={`${action.label} anlegen`}
            onClick={action.run}
          >
            {action.label}
          </Button>
        )
      }
    />
  );
}

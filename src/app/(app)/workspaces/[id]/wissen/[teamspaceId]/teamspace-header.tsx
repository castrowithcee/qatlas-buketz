"use client";

import { PlaceHeader } from "@/app/_ui/place-header";
import { workspaceTeamspacesPath } from "@/lib/auth/routes";

export function TeamspaceHeader({
  workspaceId,
  teamspace,
  canManage,
  canEdit,
}: {
  workspaceId: string;
  teamspace: { id: string; name: string; version: number; archived: boolean };
  canManage: boolean;
  canEdit: boolean;
}) {
  const all = workspaceTeamspacesPath(workspaceId);
  return (
    <PlaceHeader
      kind="teamspace"
      workspaceId={workspaceId}
      place={teamspace}
      canManage={canManage}
      back={{ href: all, label: "Zurück zum Wissen" }}
      crumb={{ href: all, label: "Wissen" }}
      canAddPages={canEdit}
    />
  );
}

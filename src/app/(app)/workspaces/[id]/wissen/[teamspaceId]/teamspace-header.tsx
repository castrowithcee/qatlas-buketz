"use client";

import { PlaceHeader } from "@/app/_ui/place-header";
import {
  ARCHIVE,
  COPY,
  RENAME,
  teamspacePages,
} from "@/app/_ui/sidebar-actions";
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
  const pages = teamspacePages(workspaceId, teamspace.id);
  return (
    <PlaceHeader
      kind="teamspace"
      workspaceId={workspaceId}
      place={teamspace}
      items={[
        ...(canManage ? [RENAME] : []),
        ...pages,
        COPY,
        ...(canManage && !teamspace.archived ? [ARCHIVE] : []),
      ]}
      hrefs={Object.fromEntries(pages.map(({ id }) => [id, id]))}
      back={{ href: all, label: "Zurück zum Wissen" }}
      crumb={{ href: all, label: "Wissen" }}
      canAddPages={canEdit}
    />
  );
}

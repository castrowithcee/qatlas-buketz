import type { Metadata } from "next";
import { PlacePageVersions } from "@/app/_ui/page-versions";
import { requireTeamspace } from "../../../teamspace";

export const metadata: Metadata = { title: "Versionen – Buketz" };

export default async function PageVersionsInTeamspacePage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string; pageId: string }>;
}) {
  const { id, teamspaceId, pageId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <PlacePageVersions
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspace.id, name: teamspace.name }}
      pageId={pageId}
    />
  );
}

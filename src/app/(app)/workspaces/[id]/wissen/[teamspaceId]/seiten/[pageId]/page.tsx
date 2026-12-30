import type { Metadata } from "next";
import { PlacePage } from "@/app/_ui/place-pages";
import { requireTeamspace } from "../../teamspace";

export const metadata: Metadata = { title: "Seite – Qatlas One" };

export default async function PageInTeamspacePage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string; pageId: string }>;
}) {
  const { id, teamspaceId, pageId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <PlacePage
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspace.id, name: teamspace.name }}
      pageId={pageId}
    />
  );
}

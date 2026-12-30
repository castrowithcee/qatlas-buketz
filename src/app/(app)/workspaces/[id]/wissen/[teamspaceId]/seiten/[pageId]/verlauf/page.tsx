import type { Metadata } from "next";
import type { Query } from "@/app/_ui/history/items";
import { PlacePageHistory } from "@/app/_ui/page-history";
import { requireTeamspace } from "../../../teamspace";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

export default async function PageHistoryInTeamspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; teamspaceId: string; pageId: string }>;
  searchParams: Promise<Query>;
}) {
  const { id, teamspaceId, pageId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <PlacePageHistory
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspace.id }}
      pageId={pageId}
      query={await searchParams}
    />
  );
}

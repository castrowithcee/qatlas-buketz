import type { Metadata } from "next";
import { PlaceBoards } from "@/app/_ui/boards/place-boards";
import { requireTeamspace } from "../teamspace";

export const metadata: Metadata = { title: "Boards – Qatlas One" };

export default async function BoardsInTeamspacePage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor } = await requireTeamspace(id, teamspaceId);
  return (
    <PlaceBoards
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId }}
    />
  );
}

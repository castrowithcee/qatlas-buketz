import type { Metadata } from "next";
import { PlaceBoards } from "@/app/_ui/boards/place-boards";
import { requirePersonal } from "../personal";

export const metadata: Metadata = { title: "Boards – Qatlas One" };

export default async function BoardsInPersonalPage({
  params,
}: {
  params: Promise<{ id: string; personalId: string }>;
}) {
  const { id, personalId } = await params;
  const { actor } = await requirePersonal(id, personalId);
  return (
    <PlaceBoards
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personalId }}
    />
  );
}

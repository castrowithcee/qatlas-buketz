import type { Metadata } from "next";
import { ImportArea } from "@/app/_ui/page-import/import-area";
import { requireTeamspace } from "../../teamspace";

export const metadata: Metadata = { title: "Seiten importieren – Qatlas One" };

export default async function Page({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor } = await requireTeamspace(id, teamspaceId);
  return (
    <ImportArea
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId }}
    />
  );
}

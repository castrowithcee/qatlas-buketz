import type { Metadata } from "next";
import { FilePage } from "@/app/_ui/files/file-page";
import { requireTeamspace } from "../../teamspace";

export const metadata: Metadata = { title: "Datei – Qatlas One" };

export default async function FileInTeamspacePage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string; fileId: string }>;
}) {
  const { id, teamspaceId, fileId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <FilePage
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId, name: teamspace.name }}
      fileId={fileId}
    />
  );
}

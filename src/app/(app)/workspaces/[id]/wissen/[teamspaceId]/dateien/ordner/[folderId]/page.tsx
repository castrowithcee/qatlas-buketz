import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { FolderPage } from "@/app/_ui/files/views";
import { requireTeamspace } from "../../../teamspace";

export const metadata: Metadata = { title: "Ordner – Qatlas One" };

export default async function FolderInTeamspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; teamspaceId: string; folderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, teamspaceId, folderId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <FolderPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId, name: teamspace.name }}
      folderId={folderId}
      query={toSearchParams(await searchParams)}
    />
  );
}

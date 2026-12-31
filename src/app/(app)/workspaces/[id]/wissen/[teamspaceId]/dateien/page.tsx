import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { FilesPage } from "@/app/_ui/files/views";
import { requireTeamspace } from "../teamspace";

export const metadata: Metadata = { title: "Dateien – Qatlas One" };

export default async function FilesInTeamspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <FilesPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId, name: teamspace.name }}

      query={toSearchParams(await searchParams)}
    />
  );
}

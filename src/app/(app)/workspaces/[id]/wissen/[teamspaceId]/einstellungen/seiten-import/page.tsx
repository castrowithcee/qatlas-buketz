import type { Metadata } from "next";
import { ImportArea } from "@/app/_ui/page-import/import-area";
import { teamspacePath } from "@/lib/auth/routes";
import { requireTeamspace } from "../../teamspace";

export const metadata: Metadata = { title: "Seiten importieren – Buketz" };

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
      back={`${teamspacePath(id, teamspaceId)}/einstellungen`}
    />
  );
}

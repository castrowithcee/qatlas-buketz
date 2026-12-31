import type { Metadata } from "next";
import { PlaceExport } from "@/app/_ui/place-export";
import { requireTeamspace } from "../../teamspace";

export const metadata: Metadata = { title: "Export – Qatlas One" };

export default async function TeamspaceExportPage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  await requireTeamspace(id, teamspaceId);
  return <PlaceExport place={{ kind: "teamspace", id: teamspaceId }} />;
}

import type { Metadata } from "next";
import { PlaceAccess } from "@/app/_ui/place-access";
import { requireTeamspace } from "../../teamspace";

export const metadata: Metadata = { title: "Personen und Gruppen – Buketz" };

export default async function TeamspaceAccessPage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <PlaceAccess
      actor={actor}
      place={{ kind: "teamspace", id: teamspaceId }}
      version={teamspace.version}
      responsible={teamspace.responsibleGroup}
    />
  );
}

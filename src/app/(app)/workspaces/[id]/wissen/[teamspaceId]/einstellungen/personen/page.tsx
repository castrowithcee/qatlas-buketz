import type { Metadata } from "next";
import type { SearchParams } from "@/app/_ui/people-list";
import { PlaceAccess } from "@/app/_ui/place-access";
import { requireTeamspace } from "../../teamspace";

export const metadata: Metadata = {
  title: "Personen und Gruppen – Qatlas One",
};

export default async function TeamspaceAccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
  searchParams: SearchParams;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <PlaceAccess
      searchParams={searchParams}
      actor={actor}
      place={{ kind: "teamspace", id: teamspaceId }}
      version={teamspace.version}
      responsible={teamspace.responsibleGroup}
    />
  );
}

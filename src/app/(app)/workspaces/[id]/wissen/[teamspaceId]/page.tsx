import type { Metadata } from "next";
import { PlacePages } from "@/app/_ui/place-pages";
import { requireTeamspace } from "./teamspace";

export const metadata: Metadata = { title: "Teamspace – Qatlas One" };

export default async function TeamspaceOverviewPage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);

  return (
    <>
      {teamspace.description !== "" && (
        <p className="text-muted max-w-2xl py-2 text-sm wrap-anywhere whitespace-pre-wrap">
          {teamspace.description}
        </p>
      )}
      <PlacePages
        actor={actor}
        workspaceId={id}
        place={{ kind: "teamspace", id: teamspaceId, name: teamspace.name }}
        title="Seiten"
        empty={{
          title: "Noch keine Seiten",
          hint: "Ein Teamspace sammelt Wissen, das zu keinem Projekt gehört, etwa Standards, Handbücher oder Serverdokumentation.",
        }}
      />
    </>
  );
}

import type { Metadata } from "next";
import { requireTeamspace } from "./teamspace";

export const metadata: Metadata = { title: "Teamspace – Buketz" };

export default async function TeamspaceOverviewPage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { teamspace } = await requireTeamspace(id, teamspaceId);

  return (
    <>
      {teamspace.description !== "" && (
        <p className="text-sm wrap-anywhere whitespace-pre-wrap">
          {teamspace.description}
        </p>
      )}
      <section className="border-line rounded-box flex flex-col gap-2 border p-4">
        <h2 className="text-lg font-semibold">Noch keine Seiten</h2>
        <p className="text-muted text-sm">
          Ein Teamspace sammelt Wissen, das zu keinem Projekt gehört, etwa
          Standards, Handbücher oder Serverdokumentation. Seiten lassen sich
          hier noch nicht anlegen. Mitglieder und Rollen kannst du schon jetzt
          festlegen.
        </p>
      </section>
    </>
  );
}

import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { CleanupPage } from "@/app/_ui/files/cleanup-page";
import { requireTeamspace } from "../../teamspace";

export const metadata: Metadata = { title: "Aufräumen – Qatlas One" };

export default async function CleanupInTeamspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <CleanupPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId, name: teamspace.name }}
      query={toSearchParams(await searchParams)}
    />
  );
}

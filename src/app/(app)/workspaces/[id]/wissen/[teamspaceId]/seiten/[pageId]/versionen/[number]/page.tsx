import type { Metadata } from "next";
import { PlacePageVersion } from "@/app/_ui/page-versions";
import { requireTeamspace } from "../../../../teamspace";

export const metadata: Metadata = { title: "Version – Buketz" };

export default async function PageVersionInTeamspacePage({
  params,
  searchParams,
}: {
  params: Promise<{
    id: string;
    teamspaceId: string;
    pageId: string;
    number: string;
  }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, teamspaceId, pageId, number } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return (
    <PlacePageVersion
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspace.id, name: teamspace.name }}
      pageId={pageId}
      number={number}
      query={await searchParams}
    />
  );
}

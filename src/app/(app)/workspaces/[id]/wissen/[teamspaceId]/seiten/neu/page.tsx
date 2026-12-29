import { leaveNewPageAddress } from "@/app/_ui/place-pages";
import { requireTeamspace } from "../../teamspace";

export default async function NewPageInTeamspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
  searchParams: Promise<{ unter?: string | string[] }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  return leaveNewPageAddress({
    actor,
    workspaceId: id,
    place: { kind: "teamspace", id: teamspace.id, name: teamspace.name },
    parentId: (await searchParams).unter,
  });
}
